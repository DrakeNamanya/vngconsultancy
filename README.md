# Trade Order Study: Field Tracking, Transcription & Evidence Dashboard

Dashboard for the SDLG / VNG International *Comparative Analysis of Trade Order Implementation* study (Uganda, 20 local governments).

It does five jobs:
1. **Tracks field collection** against the study targets, by form, local government (LG), region and day.
2. **Tracks each enumerator ID**: what they submit, where, when, how long, how clean.
3. **Processes submissions into text**: typed answers are coded; audio is transcribed (faster-whisper) and coded.
4. **Detects errors** in data, audio, enumerator IDs and GPS, with a review queue (valid / re-check / test).
5. **Reports**: themes, evidence & quotes, LG comparison, triangulation, map, and a generated findings report.

```
KoboCollect -> KoboToolbox -> POST /api/sync -> Hono API on Cloudflare (D1) -> Dashboard
                                   ^                       |
                    pipeline/run.py (faster-whisper) <-----+  audio proxy / transcript upload
                    (runs on a separate machine, NOT on Cloudflare)
```

## Collection targets (385 forms)

| Code | Form | Target |
|---|---|---|
| A1 | Local Authorities KII | 11 per LG x 20 = 220 |
| A2 | KII: Town Clerk, Mayor, Police Commandant | 3 per LG x 20 = 60 |
| A3 | KII: Street vendors not relocated | 2 per LG x 20 = 40 |
| A5 | KII: Market administrators | 1 per LG x 20 = 20 |
| B1 | FGD 1: informal vendors & relocated traders | 1 per LG x 20 = 20 |
| B2 | FGD 2: formal & licensed traders | 1 per LG x 20 = 20 |
| A4 | KII: National-level stakeholders | at least 5 in total |

Targets, minimum plausible session lengths and all error thresholds are in **`src/field.ts`**. Declined interviews and records marked *test* do not count. Counts are capped at the per-LG target so a surplus in one LG cannot hide a gap in another.

## Dashboard tabs
| Tab | Purpose |
|---|---|
| Field overview | Progress vs 385, per-form progress, submissions per day, processing table (received, audio, transcribed, review, coded, errors), open problems, progress by region |
| Coverage vs target | Matrix LG x form (n/target), colour-coded, last data date, declined count |
| Enumerators | One row per normalised ID: forms, LGs, active days, median session, words, audio, GPS, errors; click for their submissions |
| Errors & review | Queue of flagged records with plain-language hints; filter by type (data / audio / enumerator / location); mark Valid / Re-check / Test (admin key); CSV export |
| Submissions & audio | All records with filters; drawer with audio player, clickable transcript, answers, checks, field status |
| Transcription | Worker online/offline with live progress, setup commands (Windows, Mac/Linux, Colab), priority queue (thinnest typed notes first), typed vs spoken words per interview, accept/reject/re-run transcripts, search across typed and spoken text |
| Map | GPS of every interview (Leaflet + OpenStreetMap), coloured by form group |
| Themes, LG comparison, Evidence & quotes, Closed questions, Triangulation | Qualitative analysis views |
| Report | Findings report (print/PDF, Word, Markdown) |
| PDF export | **Export PDF** button on Coverage vs target, Enumerators and Errors & review. The PDF (landscape A4) carries a box stating which filters were active (region, LG, respondent group, study round, plus the tab's own filters), KPI cards, a summary table and the full table, with the filters repeated on every page header. File names include the filters and date. Errors PDF has a blank "Follow-up action" column for the field team. Built in the browser with jsPDF (vendored in `public/static/vendor/`, loaded only when you click), so nothing is sent to a server |
| Pipeline | Sync, re-code, form connection status, audio worker instructions, exports |

## Error checks (`src/api.ts` `qualityFlags`, `src/field.ts` `crossFlags`)
- **Data:** session shorter than the form minimum, form open > 4 h, very little typed text, test-like input, same text pasted across answers, long answer identical to another interview, duplicate A2 role in the same LG, LG missing, category/region mismatch, future date, interview date differs from form start date, identical before/after figures.
- **Audio:** consent given but no recording, recording much shorter than the session, transcript failed quality gate (silence, loops, low confidence) and awaits review.
- **Enumerator ID:** not a usable code (name, long number, keyboard mash), same ID in LGs > 100 km apart on the same day. IDs are normalised (`2`, `002`, `TAB 2` group sensibly).
- **Location:** no GPS, GPS outside Uganda, GPS > 50 km from the declared LG, identical GPS point in two records.

Marking a record **Valid** keeps its flags but they stop counting as problems. **Test** removes it (and its codes) from every count and analysis; it can be restored. Flags are computed on the fly, so changing a threshold takes effect immediately.

## Connected forms: one combined form (main study) + pilot forms
**Main study** = the single combined KoboToolbox form "Trade Order Study - All Tools" (asset `af7CcAFYdq8ZpGSSvJHpaB`), configured as `KOBO_FORMS: "af7CcAFYdq8ZpGSSvJHpaB:all"`. At sync each submission is routed by its tool selector (`g_select/tool`) into a virtual form `asset#CODE`, so all per-form logic (targets, codebook, flags) keeps working:

| Tool | Code | Group (`respondent_group`) |
|---|---|---|
| la | A1 | `lg_official` |
| tc | A2 | `lg_political_enforcement` |
| sv | A3 | `street_vendor_not_relocated` |
| nat | A4 | `national` |
| ma | A5 | `market_administrator` |
| fgd1 | B1 | `fgd_informal_traders` |
| fgd2 | B2 | `fgd_formal_traders` |

Question names in the combined form are the old names with a `<tool>_` prefix; the prefix is stripped on import. Shared fields (`interview_audio`, `interview_gps`, `all_*`) are used as fallbacks.

**Pilot data** = the seven earlier separate forms (`KOBO_PILOT_FORMS`). They are kept, never deleted, and used as an addition:
- Field tracking (overview, coverage vs the 385 targets, enumerators, errors, map) defaults to the **main study only**.
- Analysis (themes, evidence, LG comparison, closed questions, triangulation, report, exports) defaults to **main + pilot**; pilot rows carry a `pilot` pill and a `study_round` CSV column.
- Override with `?cohort=main|pilot|all` or the "Study round" filter in the header.
- Pilot forms are only re-synced when "include pilot forms" is ticked on the Pipeline tab (`POST /api/sync?pilot=1`).

## Coding, quotes and comparison (report quality)
- **Codebook**: 29 themes in the 7 dimensions of the Inception Report (Table 2). Added this round: Staff capacity & training, Market infrastructure & amenities, Digital revenue & records systems. Over-broad cues were tightened (`pay`, `should`, `act`, `building`, `receipts`) and field-level mappings for digital/infrastructure questions were corrected.
- **Tone**: rule-based, now negation-aware ("not informed" reads negative, "no corruption" reads positive). It is a screening aid, not a verdict.
- **Quotes** (`pickQuotes` in `src/api.ts`): each candidate is scored for completeness, theme relevance, reasoning words and length; a theme never uses two passages from one interview; different LGs are preferred; trader-side voice and both positive and critical tones are included when they exist. List numbering is stripped; names and phone numbers are masked.
- **Within-theme comparison** (`/api/themes` -> `compare`, shown in the report under each theme): share of interviews raising the theme by respondent group (A1-B2), LG type and region, with a tone bar. Groups under 3 interviews are flagged.
- **Method section** of the report follows the APA JARS-Qual guidance (Levitt, 2020): design, analytic approach, quote selection, trustworthiness measures in place, and what the analyst still has to do (human check of a sample of codes, second coder, reflexive notes, negative-case review, respondent validation).
- Coding is rule-based, not a trained model. After changing the codebook run `Pipeline -> Re-run coding` (or `POST /api/recode`).

## Deploy to Cloudflare (Workers, connected to GitHub)

`wrangler.jsonc` is set up for a **Workers** project (`main: dist/_worker.js`, static files from `public/` via the `ASSETS` binding). Cloudflare's default deploy command `npx wrangler deploy` works as is.

1. **Connect the repo** (Workers & Pages -> Create -> Import a repository -> this repo, branch `main`):
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy` (the default)
   - Root directory: `/`
2. **D1 database.** The config names the database `vngconsultancy-db` without an id, so Wrangler creates and binds a new, empty one on the first deploy. Do not point `DB` at a database used by another app: if it already has a different `submissions` table the dashboard shows an explicit message instead of loading. To use an existing empty database, add its id: `{ "binding": "DB", "database_name": "vngconsultancy-db", "database_id": "<id>" }`.
3. **Database tables.** Created automatically on the first API request (`src/schema.ts`, built from `migrations/*.sql`). You can also apply them by hand with `npx wrangler d1 migrations apply vngconsultancy-db --remote`; the two ways are safe to combine. If the page says it cannot reach its database, the D1 binding named `DB` is missing (Worker -> Settings -> Bindings).
4. **Secrets** (Worker -> Settings -> Variables and Secrets, type *Secret*):
   - `KOBO_TOKEN`: KoboToolbox API token for the account that owns the forms
   - `INGEST_TOKEN`: admin key you choose (long, random). Needed for sync, re-check/test marking, audio playback, transcript upload.
5. Open the site, go to **Pipeline**, enter the admin key when asked, press **Sync now**.
6. **Protect the site.** Read endpoints are open and the data includes interview content and GPS. Put Cloudflare Access (Zero Trust) in front of the whole site, or at least `/api/*` and `/`.
7. Rotate any Kobo token or password that has been shared in chat or email.

Notes: no KV and no cron triggers are used. The audio worker cannot run on Cloudflare. If you prefer a **Pages** project instead, replace `main`/`assets` in `wrangler.jsonc` with `"pages_build_output_dir": "./dist"` and deploy with `npx wrangler pages deploy dist`.

## Audio transcription worker (separate machine)
Interviewers type only short notes for open-ended questions, so the recordings hold most of the content. The worker turns them into text; accepted transcripts feed themes, quotes and the report. Progress, queue and setup commands are on the dashboard's **Transcription** tab.

Needs Python 3.9+ and **about 4 GB free RAM** (or a CUDA GPU, detected automatically: large-v3-turbo, 10 to 20 times faster). ffmpeg is **not** needed.
```bash
pip install -r pipeline/requirements.txt          # faster-whisper numpy requests av
curl -O https://<your-site>/worker.py             # the dashboard serves the script (copied from pipeline/run.py at build)
export DASH_URL=https://<your-site>               # or http://localhost:3000
export ADMIN_KEY=<INGEST_TOKEN>
python worker.py --loop                           # --model medium for accuracy, --ids 123,456 to redo specific interviews
```
### Cloud engine (Cloudflare Workers AI)
For hundreds of recordings, or a computer without a GPU, the worker can send audio to Cloudflare Workers AI (`@cf/openai/whisper-large-v3-turbo`, about US$0.0005 per audio minute, roughly US$0.03 per 60-minute interview; the audio is billed to the Cloudflare account that owns the token).
```bash
pip install numpy requests av                      # faster-whisper is not needed for this engine
export CF_ACCOUNT_ID=<32-character account id>
export CF_API_TOKEN=<token with Account > Workers AI permission>   # create it in Cloudflare; never paste it in chat or commit it
python worker.py --engine cloudflare --check        # 2 s silence test, costs a fraction of a cent
python worker.py --engine cloudflare --loop         # --parallel 4 pieces at once, --cf-chunk 300 seconds per piece
```
- Each recording is cut into ~5 minute pieces at quiet moments, sent as mono 32 kbps MP3 (~1.2 MB), transcribed in parallel and stitched back by time offset. The first piece alone decides the language when it is on auto.
- The same quality checks, claim and heartbeat logic apply. The dashboard shows the engine as device `cloudflare`.
- Data protection: the audio leaves the machine. Confirm this fits the consent form and the client's data terms before using it. Workers AI states zero data retention for this model.
- Not yet verified against the live service: maximum piece size and rate limit for Whisper, and accuracy on Ugandan-accented English compared with the local model. Run a 3-interview trial (`--ids a,b,c`) first.

- Fresh recordings are always offered before ones that failed earlier, and a worker never asks again for a file it already tried in the current run, so a few unreadable recordings cannot hide the rest of the queue (v3.1). Corrupt AAC that decodes into 20-60 channel noise, or switches between mono and stereo, is replaced by silence and flagged `damaged_audio` instead of failing the file. Empty results go to **Needs review** (`no_speech`).
- Queue order: interviews with the thinnest typed notes first. Each recording is claimed atomically, so two workers never do the same file. A claim not refreshed for 30 min returns to the queue.
- Recordings from KoboCollect often contain damaged AAC packets. The worker decodes packet by packet, replaces damaged parts with silence, and flags `damaged_audio` when 5% or more is lost.
- Audio is streamed through the dashboard proxy (the Kobo token never leaves the server) and deleted after processing.
- Transcripts that look unreliable (loops, low confidence, little speech) go to **Needs review** and are excluded from coding until a person accepts them.
- The worker sends a heartbeat every ~20 s (`POST /api/pipeline/heartbeat`), shown as Online/Offline with current file and speed.

## Run locally
```bash
npm install && npm run build
npx wrangler d1 migrations apply webapp-production --local
pm2 start ecosystem.config.cjs            # http://localhost:3000
# secrets in .dev.vars (git-ignored): KOBO_TOKEN, INGEST_TOKEN
```

## Main endpoints
`GET /api/field` (overview), `/api/coverage` (LG x form vs target), `/api/enumerators`, `/api/quality` (error queue), `/api/interviews`, `/api/interview/:id`, `/api/map`, `/api/report`, `/api/themes`, `/api/forms`, `/api/config`.
Admin (`x-admin-key`): `POST /api/sync`, `/api/recode`, `/api/submission/:id/status` `{status: auto|valid|recheck|test, note}`, `/api/transcript/:id/accept|reject|requeue`, `GET /api/audio/:id`, worker: `GET /api/pipeline/pending[?ids=]`, `POST /api/pipeline/claim|heartbeat|transcript|status`.
Public reads: `GET /api/transcription` (worker, queue, typed vs spoken words), `GET /api/search?q=` (typed + spoken text).

## Data model (D1)
`forms` (schema per form), `submissions` (normalised record, `field_status`, `field_note`), `transcripts` (text, segments, status, flags), `codes` (coded evidence segments), `meta`.

## Limitations
- Coding is keyword-based (no LLM); Whisper accuracy on Ugandan-accented English and local languages is unvalidated.
- LG coordinates in `src/lgs.json` are approximate town centres.
- Error thresholds are working assumptions; adjust in `src/field.ts` with the field team.
- Read endpoints are open until you add Cloudflare Access.
