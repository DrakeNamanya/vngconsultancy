#!/usr/bin/env python3
"""
Audio transcription worker for the Trade Order dashboard (v2).

  pip install faster-whisper requests numpy av        (no ffmpeg needed)
  export DASH_URL=https://<your-dashboard>   ADMIN_KEY=<INGEST_TOKEN>
  python worker.py                 # transcribe everything waiting, then stop
  python worker.py --loop          # keep polling (leave running during fieldwork)
  python worker.py --ids 922717678,922731281   # only these submissions (also re-does finished ones)

What it does
  1. asks the dashboard which recordings are waiting (interviews with the least typed text first)
  2. claims one, downloads it through the dashboard's audio proxy (no Kobo token needed here)
  3. decodes in chunks (long recordings do not need much RAM) and transcribes locally with faster-whisper.
     Damaged AAC packets, common in phone recordings, are replaced by silence so timestamps stay correct
  4. runs quality gates. Unreliable transcripts go to 'review' and are NOT coded until a person accepts them
  5. posts transcript + confidence + flags, and a heartbeat every ~20 s so the dashboard can show progress

Engines
  local (default)  faster-whisper on this machine. A CUDA GPU is used automatically (large-v3-turbo, float16); otherwise CPU (small, int8).
  cloudflare       Whisper large-v3-turbo on Cloudflare Workers AI (about $0.0005 per audio minute). Needs only a small machine:
                     export CF_ACCOUNT_ID=...  CF_API_TOKEN=...      (token permission: Workers AI Read)
                     python worker.py --engine cloudflare --check     # test credentials, costs a fraction of a cent
                     python worker.py --engine cloudflare --loop      # transcribe, 4 pieces in parallel
                   The recording is cut into 5-minute pieces at quiet moments and sent to Cloudflare; the audio leaves this machine.
Flags raised: repetition, low_confidence, little_speech, uncertain_language, very_short_audio, damaged_audio
"""
import argparse, base64, collections, io, math, os, platform, re, socket, sys, tempfile, threading, time, types, zlib
from concurrent.futures import ThreadPoolExecutor
import numpy as np
import requests

SR = 16000
VERSION = "3.1"
CF_MODEL = "@cf/openai/whisper-large-v3-turbo"
CF_PRICE_PER_MIN = 0.000513      # USD per audio minute (Cloudflare Workers AI price list)


# ---------------------------------------------------------------- network helpers
def call(method, url, tries=3, **kw):
    kw.setdefault("timeout", 60)
    for i in range(tries):
        try:
            r = requests.request(method, url, **kw)
            if r.status_code >= 500 and i < tries - 1:
                time.sleep(2 * (i + 1))
                continue
            return r
        except requests.RequestException:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))


# ---------------------------------------------------------------- audio decoding
class Audio:
    """Streams a recording as 16 kHz mono float32 chunks.
    A damaged packet is replaced by the same amount of silence (so the timeline stays true) and counted."""

    def __init__(self, path, chunk_s):
        import av
        self.av = av
        self.c = av.open(path)
        self.st = self.c.streams.audio[0]
        self.declared = float(self.c.duration) / 1e6 if self.c.duration else None
        self.chunk = int(chunk_s * SR)
        self.bad = 0
        self.bad_s = 0.0

    def chunks(self, smart=False):
        """smart=True cuts each piece at the quietest moment in the last 6 s, so words are not split between pieces."""
        av = self.av
        buf, n = [], 0
        rate = self.st.codec_context.sample_rate or 32000
        rss = {}                                   # one resampler per channel layout: KoboCollect files sometimes switch mono <-> stereo mid-file

        def frame_parts(fr):
            nch = len(fr.layout.channels)
            if nch > 2:
                raise ValueError(f"damaged frame ({nch} channels)")           # corrupt AAC sometimes decodes to 20-60 channels of noise
            a = fr.to_ndarray()
            if a.dtype.kind == "f" and (not np.isfinite(a).all() or np.abs(a).max() > 4.0):
                raise ValueError("damaged frame (out-of-range samples)")      # garbage far outside the -1..1 range
            key = (fr.layout.name, fr.format.name, fr.sample_rate)
            if key not in rss:
                rss[key] = av.AudioResampler(format="s16", layout="mono", rate=SR)
            return [o.to_ndarray().reshape(-1) for o in rss[key].resample(fr)]

        for pkt in self.c.demux(self.st):
            if pkt.size == 0:
                continue
            try:
                frames = pkt.decode()
                parts = [x for fr in frames for x in frame_parts(fr)]
            except (av.error.FFmpegError, ValueError):
                self.bad += 1
                secs = float(pkt.duration * pkt.time_base) if pkt.duration and pkt.time_base else 1024.0 / rate
                self.bad_s += secs
                parts = [np.zeros(int(secs * SR), dtype=np.int16)]
            for a in parts:
                buf.append(a)
                n += len(a)
            while n >= self.chunk + (6 * SR if smart else 0):
                arr = np.concatenate(buf)
                cut = self.chunk
                if smart:
                    lo, w = self.chunk - 6 * SR, int(0.4 * SR)
                    cs = np.cumsum(np.insert(np.abs(arr[lo:self.chunk].astype(np.float32)), 0, 0.0))
                    cut = lo + int(np.argmin(cs[w:] - cs[:-w])) + w // 2
                out, rest = arr[:cut], arr[cut:]
                buf, n = [rest], len(rest)
                yield out.astype(np.float32) / 32768.0
        for r_ in rss.values():
            try:
                for o in r_.resample(None):
                    a = o.to_ndarray().reshape(-1)
                    buf.append(a)
                    n += len(a)
            except (av.error.FFmpegError, ValueError):
                pass
        if n > SR:
            yield np.concatenate(buf).astype(np.float32) / 32768.0
        self.c.close()


# ---------------------------------------------------------------- quality gates (tuned on real recordings: keep in step with src/api.ts transcriptProblems)
def quality(segs, duration, lang_prob, wanted_lang):
    flags = []
    texts = [s["text"].strip().lower() for s in segs if s["text"].strip()]
    words = sum(len(t.split()) for t in texts)
    if duration < 20:
        flags.append("very_short_audio")
    if len(texts) >= 6:
        counts = collections.Counter(texts)
        top, n = counts.most_common(1)[0]
        if n >= 4 and n / len(texts) >= 0.25:
            flags.append("repetition")
        elif len(counts) / len(texts) < 0.5:
            flags.append("repetition")
    # same phrase back to back (one-word fillers such as "Okay." are normal speech: they need a much longer run to count)
    run = best = 1
    best_text = texts[0] if texts else ""
    for a, b in zip(texts, texts[1:]):
        run = run + 1 if a == b else 1
        if run > best:
            best, best_text = run, a
    short = len(best_text.split()) < 3
    if ((best >= 3 and not short) or best >= 8) and "repetition" not in flags:
        flags.append("repetition")
    # looping INSIDE segments: compression ratio on 600-character windows (a whole transcript of ordinary speech compresses ~2.4x)
    full = " ".join(texts)
    toks = re.findall(r"[a-z']+", full)
    if len(toks) >= 30:
        ratio = len(full.encode()) / max(1, len(zlib.compress(full.encode()))) if len(full) < 700 else 0.0
        for i in range(0, max(1, len(full) - 600), 300):
            b = full[i:i + 600].encode()
            ratio = max(ratio, len(b) / max(1, len(zlib.compress(b))))
        grams = collections.Counter(tuple(toks[i:i + 3]) for i in range(len(toks) - 2))
        top_share = grams.most_common(1)[0][1] / max(1, len(toks) - 2)
        distinct = len(set(toks)) / len(toks)
        if ratio > 3.0 or top_share > 0.2 or distinct < 0.12:
            if "repetition" not in flags:
                flags.append("repetition")
    conf = float(np.mean([s["conf"] for s in segs])) if segs else 0.0
    if segs and conf < 0.55:
        flags.append("low_confidence")
    wpm = words / (duration / 60) if duration else 0
    if duration >= 60 and wpm < 25:
        flags.append("little_speech")
    if wanted_lang is None and lang_prob < 0.6:
        flags.append("uncertain_language")
    return flags, conf, wpm


# ---------------------------------------------------------------- transcription
def transcribe(model, path, a, lang, prog):
    audio = Audio(path, a.chunk)
    prog.update(declared=audio.declared, done_s=0.0)
    segs, offset, info = [], 0.0, None
    for chunk in audio.chunks():
        kw = dict(beam_size=a.beam, language=lang, vad_filter=True, condition_on_previous_text=False, temperature=[0.0, 0.2, 0.4],
                  compression_ratio_threshold=2.2, no_speech_threshold=0.6)
        if a.hotwords:
            kw["hotwords"] = a.hotwords
        it, ci = model.transcribe(chunk, **kw)
        if info is None:
            info = ci
            if lang is None:
                lang = ci.language          # decide the language once, on the first chunk
        for s in it:
            t = s.text.strip()
            if t:
                segs.append({"start": round(s.start + offset, 2), "end": round(s.end + offset, 2), "text": t,
                             "conf": math.exp(s.avg_logprob) if s.avg_logprob is not None else 0.0})
        offset += len(chunk) / SR
        prog["done_s"] = offset
    return segs, info, offset, audio


# ---------------------------------------------------------------- Cloudflare Workers AI engine
def encode_mp3(chunk):
    """float32 16 kHz mono -> small mono MP3 (about 1.2 MB per 5 minutes)."""
    import av
    pcm = (np.clip(chunk, -1.0, 1.0) * 32767).astype(np.int16)
    bio = io.BytesIO()
    out = av.open(bio, "w", format="mp3")
    st = out.add_stream("libmp3lame", rate=SR)
    st.bit_rate = 32000
    step = SR * 2
    for i in range(0, len(pcm), step):
        fr = av.AudioFrame.from_ndarray(pcm[i:i + step].reshape(1, -1), format="s16", layout="mono")
        fr.sample_rate = SR
        out.mux(st.encode(fr))
    out.mux(st.encode(None))
    out.close()
    return bio.getvalue()


def cf_run(a, mp3, lang):
    """One Whisper call on Cloudflare. Retries rate limits and server errors; never prints the token."""
    url = f"{a.cf_base}/accounts/{a.cf_account}/ai/run/{CF_MODEL}"
    body = {"audio": base64.b64encode(mp3).decode(), "task": "transcribe", "vad_filter": True,
            "condition_on_previous_text": False, "beam_size": 5}
    if lang:
        body["language"] = lang
    if a.hotwords:
        body["initial_prompt"] = a.hotwords
    last = ""
    for i in range(6):
        try:
            r = requests.post(url, json=body, headers={"Authorization": f"Bearer {a.cf_token}"}, timeout=300)
        except requests.RequestException as e:
            last = f"network error: {type(e).__name__}"
            time.sleep(3 * (i + 1))
            continue
        if r.status_code in (401, 403):
            raise SystemExit(f"Cloudflare rejected the credentials (HTTP {r.status_code}). The API token needs the permission 'Workers AI: Read' "
                             f"(Account > Workers AI) and the Account ID must belong to the same account. Details: {r.text[:300]}")
        if r.status_code == 429 or r.status_code >= 500:
            last = f"HTTP {r.status_code}"
            time.sleep(min(60, 4 * (i + 1) ** 2 / 2))
            continue
        try:
            j = r.json()
        except ValueError:
            raise RuntimeError(f"Cloudflare returned a non-JSON answer (HTTP {r.status_code})")
        if r.status_code == 200 and j.get("success", True) and j.get("result") is not None:
            return j["result"]
        raise RuntimeError(f"Cloudflare error (HTTP {r.status_code}): {str(j.get('errors') or j)[:300]}")
    raise RuntimeError(f"Cloudflare kept failing after retries ({last})")


def transcribe_cf(a, path, lang, prog):
    """Cuts the recording into pieces, sends several to Cloudflare at once, stitches the text back in order."""
    audio = Audio(path, a.cf_chunk)
    prog.update(declared=audio.declared, done_s=0.0)
    segs, info = [], types.SimpleNamespace(language=lang, language_probability=1.0)
    state = {"offset": 0.0, "done_s": 0.0, "first": True}
    results = []

    def work(piece, off):
        res = cf_run(a, encode_mp3(piece), lang_box[0])
        return off, len(piece) / SR, res

    lang_box = [lang]
    with ThreadPoolExecutor(max_workers=max(1, a.parallel)) as ex:
        pending = []
        def drain(keep):
            while len(pending) > keep:
                off, dur, res = pending.pop(0).result()
                results.append((off, res))
                state["done_s"] += dur
                prog["done_s"] = state["done_s"]
        for piece in audio.chunks(smart=True):
            off = state["offset"]
            state["offset"] += len(piece) / SR
            if state["first"]:
                # the first piece alone decides the language when it is set to auto
                state["first"] = False
                o, dur, res = work(piece, off)
                ti = res.get("transcription_info") or {}
                if lang_box[0] is None and ti.get("language"):
                    lang_box[0] = ti["language"]
                info = types.SimpleNamespace(language=ti.get("language") or lang_box[0], language_probability=float(ti.get("language_probability") or 1.0))
                results.append((o, res)); state["done_s"] += dur; prog["done_s"] = state["done_s"]
                continue
            pending.append(ex.submit(work, piece, off))
            drain(a.parallel * 2 - 1)
        drain(0)
    for off, res in sorted(results, key=lambda x: x[0]):
        for s_ in res.get("segments") or []:
            t = (s_.get("text") or "").strip()
            if not t:
                continue
            lp = s_.get("avg_logprob")
            segs.append({"start": round(float(s_.get("start", 0)) + off, 2), "end": round(float(s_.get("end", 0)) + off, 2), "text": t,
                         "conf": math.exp(lp) if lp is not None else 0.0})
        if not (res.get("segments")) and (res.get("text") or "").strip():
            segs.append({"start": round(off, 2), "end": round(off, 2), "text": res["text"].strip(), "conf": 0.0})
    return segs, info, state["offset"], audio


def cf_check(a):
    """Cheap credential test: 2 seconds of silence (a fraction of a cent)."""
    mp3 = encode_mp3(np.zeros(SR * 2, dtype=np.float32))
    res = cf_run(a, mp3, "en")
    print(f"Cloudflare Workers AI OK: model {CF_MODEL} answered (account {a.cf_account[:6]}...). Speech found in the test clip: {bool((res.get('text') or '').strip())}")


class Beat(threading.Thread):
    """Tells the dashboard every ~20 s that the worker is alive and how far the current recording has got."""

    def __init__(self, a, state):
        super().__init__(daemon=True)
        self.a, self.state, self.stop = a, state, threading.Event()

    def send(self):
        s = self.state
        cur = None
        if s.get("current"):
            p = s["prog"]
            dec = p.get("declared") or 0
            cur = {"id": s["current"], "pct": min(1.0, p.get("done_s", 0) / dec) if dec else 0.0, "audio_min": round(dec / 60, 1)}
        body = {"host": socket.gethostname(), "model": s["model"], "device": s["device"], "version": VERSION, "rtf": s.get("rtf"),
                "current": cur, "done": s["done"], "failed": s["failed"], "started": s["started"]}
        try:
            call("POST", f"{self.a.url}/api/pipeline/heartbeat", json=body, headers=self.a.H, timeout=20, tries=1)
        except Exception:
            pass

    def run(self):
        while not self.stop.wait(20):
            self.send()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=os.environ.get("DASH_URL", "http://localhost:3000"))
    ap.add_argument("--key", default=os.environ.get("ADMIN_KEY", ""))
    ap.add_argument("--model", default=os.environ.get("WHISPER_MODEL", "auto"), help="auto | tiny | base | small | medium | large-v3 | large-v3-turbo")
    ap.add_argument("--device", default="auto", help="auto | cpu | cuda")
    ap.add_argument("--language", default=os.environ.get("WHISPER_LANG", "en"), help="ISO code, or 'auto' to detect")
    ap.add_argument("--beam", type=int, default=int(os.environ.get("WHISPER_BEAM", "0")), help="beam size (default 5 on GPU, 1 on CPU)")
    ap.add_argument("--chunk", type=int, default=600, help="seconds of audio held in memory at once")
    ap.add_argument("--hotwords", default=os.environ.get("WHISPER_HOTWORDS", ""), help="optional, e.g. 'SDLG, KCCA, Nansana, trade order' (not validated: check the results)")
    ap.add_argument("--engine", default=os.environ.get("WHISPER_ENGINE", "local"), choices=["local", "cloudflare"],
                    help="local = faster-whisper on this machine; cloudflare = Whisper large-v3-turbo on Cloudflare Workers AI (needs CF_ACCOUNT_ID and CF_API_TOKEN)")
    ap.add_argument("--parallel", type=int, default=int(os.environ.get("CF_PARALLEL", "4")), help="cloudflare engine: pieces sent at the same time")
    ap.add_argument("--cf-chunk", type=int, default=int(os.environ.get("CF_CHUNK", "300")), help="cloudflare engine: seconds of audio per request")
    ap.add_argument("--check", action="store_true", help="cloudflare engine: test the credentials with a 2-second clip and stop")
    ap.add_argument("--limit", type=int, default=10, help="recordings fetched per request")
    ap.add_argument("--ids", default="", help="comma-separated submission ids to (re)transcribe")
    ap.add_argument("--loop", action="store_true", help="keep polling every --every seconds instead of stopping when the queue is empty")
    ap.add_argument("--every", type=int, default=120)
    ap.add_argument("--workdir", default=os.path.join(tempfile.gettempdir(), "tradeorder_audio"))
    a = ap.parse_args()
    if not a.key:
        sys.exit("Set ADMIN_KEY (the dashboard INGEST_TOKEN) or pass --key")
    a.url = a.url.rstrip("/")
    a.H = {"x-admin-key": a.key}
    lang = None if a.language == "auto" else a.language
    os.makedirs(a.workdir, exist_ok=True)

    cloud = a.engine == "cloudflare"
    if cloud:
        a.cf_account = os.environ.get("CF_ACCOUNT_ID", "").strip()
        a.cf_token = os.environ.get("CF_API_TOKEN", "").strip()
        a.cf_base = os.environ.get("CF_API_BASE", "https://api.cloudflare.com/client/v4").rstrip("/")
        if not a.cf_account or not a.cf_token:
            sys.exit("Cloudflare engine: set CF_ACCOUNT_ID and CF_API_TOKEN (environment variables, never in a file you share).")
        if a.check:
            cf_check(a)
            return
        device, model_name, model = "cloudflare", "large-v3-turbo", None
        print(f"worker v{VERSION} on {platform.node()} | engine: Cloudflare Workers AI (whisper-large-v3-turbo), {a.parallel} pieces of {a.cf_chunk}s in parallel. "
              f"Audio leaves this machine for Cloudflare.", flush=True)
    else:
        try:
            import ctranslate2
            gpu = ctranslate2.get_cuda_device_count() > 0
        except Exception:
            gpu = False
        device = ("cuda" if gpu else "cpu") if a.device == "auto" else a.device
        model_name = ("large-v3-turbo" if device == "cuda" else "small") if a.model == "auto" else a.model
        ctype = "float16" if device == "cuda" else "int8"
        a.beam = a.beam or (5 if device == "cuda" else 1)

        from faster_whisper import WhisperModel
        print(f"worker v{VERSION} on {platform.node()} | loading faster-whisper '{model_name}' ({ctype}, {device}), beam {a.beam} ...", flush=True)
        model = WhisperModel(model_name, device=device, compute_type=ctype)
    spent = [0.0]

    state = {"model": model_name, "device": device, "done": 0, "failed": 0, "current": None, "prog": {}, "rtf": None,
             "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    beat = Beat(a, state)
    beat.start()
    beat.send()
    ids_mode = bool(a.ids.strip())
    seen = set()

    try:
        while True:
            params = {"limit": min(100, a.limit + len(seen))}     # skipped/failed files must never fill the whole page
            if ids_mode:
                params["ids"] = a.ids
            elif seen:
                params["exclude"] = ",".join(str(i) for i in list(seen)[-300:])   # skipped ones must not hide the rest of the queue
            r = call("GET", f"{a.url}/api/pipeline/pending", params=params, headers=a.H)
            if r.status_code == 401:
                sys.exit("The dashboard rejected the admin key (401). Check ADMIN_KEY.")
            r.raise_for_status()
            items = [i for i in r.json()["items"] if i["id"] not in seen]
            print(f"{len(items)} recording(s) waiting", flush=True)
            for it in items:
                sid = it["id"]
                seen.add(sid)
                path = os.path.join(a.workdir, f"{sid}.m4a")
                try:
                    c = call("POST", f"{a.url}/api/pipeline/claim", json={"id": sid, "force": ids_mode}, headers=a.H).json()
                    if not c.get("claimed"):
                        print(f"  #{sid}: taken by another worker, skipped", flush=True)
                        continue
                    state["current"], state["prog"] = sid, {}
                    t0 = time.time()
                    with requests.get(f"{a.url}/api/audio/{sid}", headers=a.H, stream=True, timeout=300) as d:
                        d.raise_for_status()
                        with open(path, "wb") as f:
                            for ch in d.iter_content(1 << 16):
                                f.write(ch)
                    segs, info, duration, audio = (transcribe_cf(a, path, lang, state["prog"]) if cloud else transcribe(model, path, a, lang, state["prog"]))
                    spent[0] += duration / 60 * CF_PRICE_PER_MIN if cloud else 0
                    if duration < 0.5:
                        raise RuntimeError("no audio could be decoded from this file")
                    flags, conf, wpm = quality(segs, duration, info.language_probability if info else 1.0, lang)
                    if not segs:
                        flags.append("no_speech")           # nothing recognised: a person decides, it must not count as transcribed
                    lost = (audio.bad_s / duration) if duration else 0
                    if lost >= 0.05:
                        flags.append("damaged_audio")
                    bad = {"repetition", "low_confidence", "little_speech"} & set(flags)
                    if not segs:
                        bad = bad | {"no_speech"}
                    payload = {
                        "submission_id": sid, "text": " ".join(s["text"] for s in segs),
                        "segments": [{k: s[k] for k in ("start", "end", "text")} for s in segs],
                        "language": info.language if info else lang, "engine": "cloudflare-workers-ai" if cloud else "faster-whisper", "model": model_name,
                        "confidence": round(conf, 3), "duration": round(duration, 1),
                        "flags": flags, "status": "review" if bad else "done",
                    }
                    call("POST", f"{a.url}/api/pipeline/transcript", json=payload, headers=a.H, timeout=120).raise_for_status()
                    el = time.time() - t0
                    if duration > 30:
                        r_ = el / duration
                        state["rtf"] = round(r_ if state["rtf"] is None else 0.7 * state["rtf"] + 0.3 * r_, 3)
                    state["done"] += 1
                    note = f", {audio.bad} damaged packets ({lost:.0%} of the audio replaced by silence)" if audio.bad else ""
                    print(f"  #{sid}: {duration/60:.1f} min audio in {el/60:.1f} min, {len(segs)} segs, {sum(len(s['text'].split()) for s in segs)} words, "
                          f"conf {conf:.2f}, {wpm:.0f} wpm{note} -> {'REVIEW ' + ','.join(flags) if bad else 'ok ' + ','.join(flags)}", flush=True)
                except Exception as e:
                    state["failed"] += 1
                    print(f"  #{sid}: FAILED {e}", flush=True)
                    try:
                        call("POST", f"{a.url}/api/pipeline/status", json={"id": sid, "status": "failed", "error": str(e)[:300]}, headers=a.H, timeout=30)
                    except Exception:
                        pass
                finally:
                    state["current"] = None
                    beat.send()
                    if os.path.exists(path):
                        os.remove(path)     # never keep interview audio on the worker machine
            if ids_mode or (not items and not a.loop):
                break
            if not items:
                time.sleep(a.every)
        print(f"finished: {state['done']} transcribed, {state['failed']} failed" + (f" | Cloudflare usage this run about ${spent[0]:.2f}" if cloud else ""), flush=True)
    finally:
        beat.stop.set()
        state["current"] = None
        beat.send()


if __name__ == "__main__":
    main()
