import { SKIP_TEXT, wordCount } from './codebook'

export type Env = {
  DB: any
  KOBO_TOKEN: string
  KOBO_HOST?: string
  KOBO_FORMS?: string   // main study: "uid:all" (one combined form) or "uid:kii,uid2:fgd"
  KOBO_PILOT_FORMS?: string   // earlier separate pilot forms, kept aside and used as an addition
  INGEST_TOKEN?: string
}

export const host = (env: Env) => (env.KOBO_HOST || 'https://kf.kobotoolbox.org').replace(/\/$/, '')
export const koboHeaders = (env: Env) => ({ Authorization: 'Token ' + env.KOBO_TOKEN })
const parseForms = (v?: string) => (v || '').split(',').map(s => s.trim()).filter(Boolean).map(s => {
  const [uid, kind] = s.split(':'); return { uid, kind: kind || 'kii' }
})
export const forms = (env: Env): { uid: string; kind: string }[] => parseForms(env.KOBO_FORMS)
export const pilotForms = (env: Env): { uid: string; kind: string }[] => parseForms(env.KOBO_PILOT_FORMS)
export const baseUid = (uid: string) => String(uid || '').split('#')[0]
export const cohortOf = (env: Env, uid: string): 'main' | 'pilot' => pilotForms(env).some(f => f.uid === baseUid(uid)) ? 'pilot' : 'main'

// The combined "All Tools" form holds seven tools as groups mod_<tool>; every question inside is prefixed <tool>_.
// Each tool is exposed as a virtual form "<asset>#<code>" so coverage, quality checks, coding and the report work per tool as before.
export const MODULES: Record<string, { code: string; group: string; kind: string; title: string }> = {
  la: { code: 'A1', group: 'lg_official', kind: 'kii', title: 'Local Authorities KII' },
  tc: { code: 'A2', group: 'lg_political_enforcement', kind: 'kii', title: 'KII - Town Clerk, Mayor and Police Commandant' },
  sv: { code: 'A3', group: 'street_vendor_not_relocated', kind: 'kii', title: 'KII - Street Vendors Not Relocated' },
  nat: { code: 'A4', group: 'national', kind: 'kii', title: 'KII - National-Level Stakeholders' },
  ma: { code: 'A5', group: 'market_administrator', kind: 'kii', title: 'KII - Market Administrators' },
  fgd1: { code: 'B1', group: 'fgd_informal_traders', kind: 'fgd', title: 'FGD 1 - Traders in the Market Created as a Result of the Trade Order' },
  fgd2: { code: 'B2', group: 'fgd_formal_traders', kind: 'fgd', title: 'FGD 2 - Traders in the Main Market' },
}
// Which tool a raw submission belongs to (respondent_type is "<tool>__<role>")
export function moduleOf(raw: any): string | null {
  const t = String(raw['g_select/tool'] || String(raw['g_select/respondent_type'] || raw['respondent_type'] || '').split('__')[0] || '')
  return MODULES[t] ? t : null
}
const stripMod = (k: string, mod?: string) => mod && k.startsWith(mod + '_') ? k.slice(mod.length + 1) : k

const label = (l: any) => Array.isArray(l) ? (l[0] ?? '') : (l ?? '')

// Trimmed schema: question name -> {t:type, l:label, list, sec}, choices (only lists in use), order, meta {code, group}
export function buildSchema(asset: any) {
  const q: Record<string, any> = {}, ch: Record<string, Record<string, string>> = {}, order: string[] = []
  const stack: string[] = []
  const meta: any = { code: '', group: '' }
  const used = new Set<string>()
  for (const r of asset.content?.survey || []) {
    const n = r.name || r.$autoname
    if (r.type === 'begin_group' || r.type === 'begin_repeat') { stack.push(label(r.label) || n); continue }
    if (r.type === 'end_group' || r.type === 'end_repeat') { stack.pop(); continue }
    if (!n) continue
    if (n === 'form_code') meta.code = String(r.calculation || '').replace(/['"]/g, '')
    if (n === 'respondent_group' || n === 'resp_group') meta.group = String(r.calculation || '').replace(/['"]/g, '')
    const type = String(r.type).split(' ')[0]
    const list = r.select_from_list_name || (String(r.type).split(' ')[1] || undefined)
    q[n] = { t: type, l: label(r.label), list, sec: [...stack].reverse().find(x => /^(Section|Module)\b/.test(x)) || stack[0] || '' }
    if (list) used.add(list)
    order.push(n)
  }
  for (const c of asset.content?.choices || []) if (used.has(c.list_name)) (ch[c.list_name] ||= {})[c.name] = label(c.label)
  return { q, ch, order, meta }
}

// Schema of ONE tool of the combined form: its own group plus the shared top-level rows (selector, GPS, audio); names lose the <tool>_ prefix
export function buildModuleSchema(asset: any, mod: string) {
  const q: Record<string, any> = {}, ch: Record<string, Record<string, string>> = {}, order: string[] = []
  const stack: string[] = [], used = new Set<string>()
  const m = MODULES[mod]
  let depth = 0, top = ''
  for (const r of asset.content?.survey || []) {
    const n = r.name || r.$autoname || ''
    if (r.type === 'begin_group' || r.type === 'begin_repeat') { depth++; if (depth === 1) top = n; else stack.push(label(r.label) || n); continue }
    if (r.type === 'end_group' || r.type === 'end_repeat') { if (depth > 1) stack.pop(); depth--; if (depth === 0) top = ''; continue }
    if (!n) continue
    if (top && top !== 'mod_' + mod && top !== 'g_select') continue
    const key = stripMod(n, mod)
    const type = String(r.type).split(' ')[0]
    const list = r.select_from_list_name || (String(r.type).split(' ')[1] || undefined)
    q[key] = { t: type, l: label(r.label), list, sec: [...stack].reverse().find(x => /^(Section|Module)\b/.test(x)) || stack[0] || '' }
    if (list) used.add(list)
    order.push(key)
  }
  for (const c of asset.content?.choices || []) if (used.has(c.list_name)) (ch[c.list_name] ||= {})[c.name] = label(c.label)
  return { q, ch, order, meta: { code: m.code, group: m.group } }
}

export async function fetchAsset(env: Env, uid: string) {
  const r = await fetch(`${host(env)}/api/v2/assets/${uid}/?format=json`, { headers: koboHeaders(env) })
  if (!r.ok) throw new Error(`Kobo asset ${uid}: HTTP ${r.status}`)
  return r.json() as Promise<any>
}

export async function fetchAllData(env: Env, uid: string) {
  const out: any[] = []
  let url: string | null = `${host(env)}/api/v2/assets/${uid}/data/?format=json&limit=300`
  let guard = 0
  while (url && guard++ < 50) {
    const r: Response = await fetch(url, { headers: koboHeaders(env) })
    if (!r.ok) throw new Error(`Kobo data ${uid}: HTTP ${r.status}`)
    const j: any = await r.json()
    out.push(...(j.results || []))
    url = j.next || null
  }
  return out
}

export const GROUP_ALIAS: Record<string, string> = { official: 'lg_official', trader: 'trader_association', fgd_trade_order_market: 'fgd_informal_traders', fgd_main_market: 'fgd_formal_traders' }
function affiliation(flat: any, schema: any): string | null {
  for (const k of ['respondent_affiliation', 'institution', 'interviewee_role', 'activity_type', 'fgd_group_type']) {
    const v = flat[k]; if (!v) continue
    const list = schema.q[k]?.list
    return (list && schema.ch[list]?.[v]) || String(v)
  }
  return null
}
// Combined form: the respondent's office/role comes from the selector (street vendors keep the type of trade)
function roleLabel(form: { mod?: string }, flat: any, schema: any): string | null {
  if (!form.mod || form.mod === 'sv' || !flat.respondent_type) return null
  return schema.ch?.[schema.q?.respondent_type?.list]?.[flat.respondent_type] || null
}
const last = (k: string) => k.split('/').pop() as string
const num = (v: any) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null }

// Raw Kobo submission -> flat normalised record used everywhere else
export function normalise(form: { uid: string; kind: string; mod?: string }, raw: any, schema: any) {
  const flat: Record<string, any> = {}
  let photos = 0
  const captions: string[] = []
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('_') || k.startsWith('meta/') || k.startsWith('formhub/')) continue
    if (Array.isArray(v)) {                                   // repeat groups (photo evidence)
      for (const it of v as any[]) {
        photos++
        for (const [k2, v2] of Object.entries(it)) if (/caption/i.test(k2) && v2) captions.push(String(v2))
      }
      continue
    }
    flat[stripMod(last(k), form.mod)] = v
  }
  const texts: Record<string, string> = {}, answers: Record<string, any> = {}
  const META = new Set(['start', 'end', 'today', 'deviceid', 'username', 'phonenumber', 'subscriberid', 'simserial'])
  for (const [k, v] of Object.entries(flat)) {
    if (META.has(k)) continue
    const t = schema.q[k]?.t
    if (t === 'text' && !SKIP_TEXT.has(k)) { const s = String(v).trim(); if (s) texts[k] = s }
    else if (t === 'audio' || t === 'background-audio' || t === 'image' || t === 'file') continue
    else if (SKIP_TEXT.has(k)) answers[k] = v
    else answers[k] = (t === 'integer' || t === 'decimal') ? num(v) : v
  }
  if (captions.length) texts['photo_caption'] = captions.join(' | ')
  const atts = (raw._attachments || []).filter((a: any) => !a.is_deleted)
  const att = atts.find((a: any) => /(interview_audio|fgd_audio)/.test(a.question_xpath || '') && String(a.mimetype || '').startsWith('audio'))
    || atts.find((a: any) => String(a.mimetype || '').startsWith('audio'))
  const geo = Array.isArray(raw._geolocation) ? raw._geolocation : []
  const consent = flat.consent_interview ?? flat.consent_fgd ?? null
  const caud = flat.consent_audio ?? null
  const started = raw.start || null, ended = raw.end || null
  const dur = started && ended ? Math.max(0, Math.round((Date.parse(ended) - Date.parse(started)) / 1000)) : null
  let audio_status = 'none'
  if (consent === 'no' || caud === 'no') audio_status = 'declined'
  else if (att) audio_status = 'pending'
  else if (caud === 'yes') audio_status = 'missing'
  return {
    id: raw._id, form_uid: form.uid, uuid: raw._uuid || raw['meta/instanceID'] || null, kind: form.kind,
    submitted_at: raw._submission_time || null, started_at: started, ended_at: ended, duration_sec: dur,
    interview_date: flat.interview_date || flat.fgd_date || (flat.all_interview_date ? String(flat.all_interview_date).slice(0, 10) : null) || raw.today || null,
    region: flat.region || flat.all_region || null, lg: flat.lg_name || flat.all_lg_name || null, lg_category: flat.lg_category || flat.all_lg_category || null,
    affiliation: roleLabel(form, flat, schema) || affiliation(flat, schema), grp: GROUP_ALIAS[flat.respondent_group || flat.resp_group] || flat.respondent_group || flat.resp_group || schema.meta?.group || null,
    enumerator_id: (flat.enumerator_id || flat.all_enumerator_id) ? String(flat.enumerator_id || flat.all_enumerator_id).trim() : null,
    consent_interview: consent, consent_audio: caud,
    lat: num(geo[0]), lon: num(geo[1]),
    answers, texts, text_words: Object.values(texts).reduce((a, s) => a + wordCount(s), 0), photo_count: photos,
    audio_url: att?.download_url || null, audio_name: att?.media_file_basename || null, audio_status,
    validation: raw._validation_status?.uid || null,
  }
}
export type NSub = ReturnType<typeof normalise>
