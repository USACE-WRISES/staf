// The read-only review of a saved SFARI assessment file: what the file holds, read with SFARI's own
// reader (session/sfari.ts), its scenario set (shared/scenarios.ts) and its scoring
// (tools/sfari/method.ts), none of them changed, and sorted for a reviewer:
//
// * a function's score: blank (nobody entered one), an entered zero, or a score;
// * a metric's rating: unrated, Not Applicable, or rated;
// * a metric's desktop evidence: a record the file holds (with a value, or without one and why), or no
//   record at all (a desktop source the method lists is what the tool could look up, not an observation);
// * the scenarios: Existing Conditions and the one the file was saved on, each with its own entries and
//   photos (the evidence and the cross-section belong to the reach, the same in every scenario).
//
// Whatever the reader takes without saying (a scenario it leaves out, a shown scenario it does not find,
// a function-level Not Applicable it drops) is said here, and an entry SFARI could not have written (a
// score that is not a whole number from 0 to 15) holds that scenario's index instead of being scored.
//
// Nothing here reads the page, the network or the browser's storage, and nothing writes.
import { parseJson } from '../app/pyjson'
import { fromBase64, sha256Hex } from '../files/bytes'
import { AssessmentFileError, readText, scenarioSet } from '../session/file'
import * as sfariSession from '../session/sfari'
import { BASELINE_ID, type Comparison } from '../shared/scenarios'
import { sfariComparison } from '../tools/sfari/compare'
import { evValueWs, type FunctionRecord } from '../tools/sfari/markup'
import {
  FN_LIST, FUNCTION_SCORE_MAX, functionScoreBandLabel, indexBandLabel, LIKERT_NA, LIKERT_NUMERIC, likertToScore, MAPPING, METRICS_BY_FN,
  METRICS_BY_ID, type Scored, scoreAssessment,
} from '../tools/sfari/method'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A larger file is refused before it is read. */
export const MAX_BYTES = 50 * 1024 * 1024
/** The day SFARI began to count an unscored function as zero (sfari/scoring.py rollup). */
export const RULE_CHANGE = '2026-09-08'
/** The source the cross-section tool writes on the records an assessor attaches (evidence.ts XS_MANNING_SOURCE). */
export const ATTACHED_SOURCE = 'Native cross-section hydraulics (Manning)'
const FUNCTION_IDS = new Set(FN_LIST.map((f) => f.id))
const LINKS = new Map(MAPPING)

export interface ReviewPhoto {
  id: string
  /** an embedded, complete JPEG or PNG: the only kind the page draws */
  ok: boolean
  uri: string | null
  bytes: number
  problem: string | null
}

export type EvidenceState = 'none' | 'ok' | 'unavailable' | 'pending' | 'unreadable'

export interface ReviewEvidence {
  state: EvidenceState
  /** the record's status as saved */
  status: string
  /** the value as the worksheet row shows it (an ok record) */
  shown: string
  /** the record as saved */
  valueText: string
  note: string
  source: string
  origin: string
  describes: string
  fallbackReason: string
  /** H, M or L of a record with a value; null where there is no value to be confident of */
  confidence: string | null
  suggested: string | null
  /** written by the cross-section tool when the assessor attached its result */
  attached: boolean
}

export type RatingState = 'blank' | 'na' | 'rated' | 'unknown'

export interface ReviewMetric {
  id: string
  name: string
  scale: string
  rating: { state: RatingState, value: string | null }
  note: string
  photos: ReviewPhoto[]
  evidence: ReviewEvidence
  /** the desktop source the method lists for the metric: what the tool could look up */
  capability: string | null
}

export type ScoreState = 'blank' | 'zero' | 'scored' | 'invalid'

export interface ReviewFunction {
  id: string
  name: string
  category: string
  position: number
  score: { state: ScoreState, value: number | null, saved: string }
  band: { short: string, label: string } | null
  note: string
  /** the mean of the metrics' Likert numbers, as the worksheet suggests it */
  suggestion: number | null
  rated: number
  metrics: ReviewMetric[]
  /** how the function is linked to each outcome: D, i or - */
  links: Record<string, string>
}

export interface ReviewScenario {
  id: string
  name: string
  description: string
  isExisting: boolean
  /** the scenario on screen when the file was saved */
  isShownInFile: boolean
  functions: ReviewFunction[]
  scoredCount: number
  blank: string[]
  zero: string[]
  invalid: string[]
  /** null while the index is held, or before any function is scored */
  scored: Scored | null
  held: string | null
  photoCount: number
  unknownFunctions: string[]
  unknownMetrics: string[]
}

export interface Notice { kind: string, text: string }

export interface ReviewModel {
  ok: true
  file: { name: string, bytes: number, savedAt: string | null, beforeSharedFormat: boolean }
  reach: { name: string, lengthFt: unknown, drainageAreaSqkm: unknown, streamOrder: unknown, hasCrossSection: boolean }
  scenarios: ReviewScenario[]
  /** the scenario the reader shows: the file's, or Existing Conditions when the file's is not there */
  shownId: string
  comparison: Comparison | null
  notices: Notice[]
  evidenceCount: number
}

export interface Refusal { ok: false, refusal: string, said: string }
export type ReviewResult = ReviewModel | Refusal

function refuse(message: string): Refusal {
  return { ok: false, refusal: message, said: `Could not load assessment: ${message}` }
}

// ---------------------------------------------------------------- photos

const DATA_URI = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]*={0,2})$/
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const PNG_TAIL = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]

/** A photo as the page may draw it: embedded in the file, a JPEG or a PNG, and whole (its first and
 * last bytes are the format's). Anything else is named and not drawn. */
export function reviewPhoto(p: unknown, index: number): ReviewPhoto {
  const id = isObj(p) && (typeof p.id === 'string' || typeof p.id === 'number') ? String(p.id) : `photo ${index + 1}`
  const bad = (problem: string, bytes = 0): ReviewPhoto => ({ id, ok: false, uri: null, bytes, problem })
  if (!isObj(p)) return bad('It is not a photo record.')
  const uri = p.uri
  if (typeof uri !== 'string' || !uri) return bad('It holds no image.')
  const m = DATA_URI.exec(uri)
  if (!m) {
    return bad(uri.startsWith('data:') ? 'It is not an embedded JPEG or PNG.' : 'It is not embedded in the file. It points outside the file and is not opened.')
  }
  const b64 = m[2]
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  const bytes = Math.max(0, Math.floor(b64.length * 3 / 4) - pad)
  if (b64.length < 24 || b64.length % 4 !== 0) return bad('Its image data is cut short.', bytes)
  const head = fromBase64(b64.slice(0, 16))
  const tail = fromBase64(b64.slice(-16))
  const whole = m[1] === 'jpeg'
    ? head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff && tail[tail.length - 2] === 0xff && tail[tail.length - 1] === 0xd9
    : PNG_HEAD.every((b, i) => head[i] === b) && PNG_TAIL.every((b, i) => tail[tail.length - 8 + i] === b)
  if (!whole) return bad('Its image data is cut short.', bytes)
  return { id, ok: true, uri, bytes, problem: null }
}

// ---------------------------------------------------------------- evidence

const text = (v: unknown): string => (typeof v === 'string' ? v : '')

/** A metric's desktop evidence as the file holds it. */
export function reviewEvidence(e: unknown): ReviewEvidence {
  const none: ReviewEvidence = {
    state: 'none', status: '', shown: '', valueText: '', note: '', source: '', origin: '', describes: '', fallbackReason: '', confidence: null,
    suggested: null, attached: false,
  }
  if (e === null || e === undefined) return none
  if (!isObj(e)) return { ...none, state: 'unreadable' }
  const status = text(e.status)
  const state: EvidenceState = status === 'ok' ? 'ok' : status === 'unavailable' ? 'unavailable' : status === 'pending' ? 'pending' : 'unreadable'
  const ok = state === 'ok'
  return {
    state, status,
    shown: ok ? evValueWs(text(e.value_text)) : '',
    valueText: text(e.value_text), note: text(e.note), source: text(e.source), origin: text(e.origin), describes: text(e.anchor_label),
    fallbackReason: text(e.fallback_reason),
    // a record with no value has nothing to be confident of: the adapters' default "M" is not shown
    confidence: ok && text(e.confidence) ? text(e.confidence) : null,
    suggested: ok && text(e.suggested_likert) ? text(e.suggested_likert) : null,
    attached: text(e.source) === ATTACHED_SOURCE,
  }
}

// ---------------------------------------------------------------- scores

/** A function score SFARI writes: a whole number from 0 to 15. */
function validScore(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= FUNCTION_SCORE_MAX
}

/** What a saved value reads as, for a score that cannot be used. */
function savedText(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return isObj(v) ? 'an object' : Array.isArray(v) ? 'a list' : String(v)
}

function reviewScenario(s: { id: string, name: string, description: string, state: unknown }, shownId: string, evidence: Obj): ReviewScenario {
  const state = isObj(s.state) ? s.state : {}
  const ms: Obj = isObj(state.metric_scores) ? state.metric_scores : {}
  const fs: Obj = isObj(state.function_scores) ? state.function_scores : {}
  let photoCount = 0
  const functions: ReviewFunction[] = FN_LIST.map((f, i) => {
    const rec = fs[f.id]
    const saved = isObj(rec) ? rec.score : rec
    const score: ReviewFunction['score'] = saved === null || saved === undefined
      ? { state: 'blank', value: null, saved: '' }
      : isObj(rec) && validScore(saved)
        ? { state: saved === 0 ? 'zero' : 'scored', value: saved, saved: String(saved) }
        : { state: 'invalid', value: null, saved: savedText(saved) }
    const metrics: ReviewMetric[] = (METRICS_BY_FN.get(f.id) ?? []).map((m) => {
      const rc = isObj(ms[m.metricId]) ? ms[m.metricId] : {}
      const likert = rc.likert
      const rating: ReviewMetric['rating'] = !likert
        ? { state: 'blank', value: null }
        : likert === LIKERT_NA
          ? { state: 'na', value: LIKERT_NA }
          : typeof likert === 'string' && likert in LIKERT_NUMERIC
            ? { state: 'rated', value: likert }
            : { state: 'unknown', value: savedText(likert) }
      const photos = (Array.isArray(rc.photos) ? rc.photos : []).map(reviewPhoto)
      photoCount += photos.length
      return {
        id: m.metricId, name: m.name, scale: m.scale ?? 'R', rating, note: text(rc.note), photos, evidence: reviewEvidence(evidence[m.metricId]),
        capability: m.desktopSource ? text(m.desktopSource.label) || 'a desktop source' : null,
      }
    })
    // the worksheet's suggestion and its count of rated metrics (app.py fn_suggest, fn_panel)
    const likerts = metrics.map((m) => (m.rating.state === 'blank' ? null : m.rating.value))
    return {
      id: f.id, name: f.name, category: f.category, position: i + 1, score,
      band: score.value === null ? null : { short: functionScoreBandLabel(score.value), label: indexBandLabel(score.value / FUNCTION_SCORE_MAX) },
      note: isObj(rec) ? text(rec.note) : '',
      suggestion: likertToScore(likerts.filter(Boolean)),
      rated: metrics.filter((m) => m.rating.state !== 'blank').length,
      metrics, links: LINKS.get(f.id) ?? {},
    }
  })
  const ids = (st: ScoreState) => functions.filter((f) => f.score.state === st).map((f) => f.id)
  const invalid = ids('invalid')
  const scoredCount = functions.filter((f) => f.score.value !== null).length
  // the rollup as the worksheet's rail asks for it: every function of the method, a blank one as zero
  const scores: Record<string, number | null> = Object.fromEntries(functions.map((f) => [f.id, f.score.value]))
  const held = invalid.length
    ? `${invalid.length === 1 ? 'One score is' : `${invalid.length} scores are`} not a whole number from 0 to ${FUNCTION_SCORE_MAX}. SFARI could not have saved ${invalid.length === 1 ? 'it' : 'them'}, so no index is worked out for this scenario.`
    : null
  return {
    id: s.id, name: s.name, description: s.description, isExisting: s.id === BASELINE_ID, isShownInFile: s.id === shownId, functions,
    scoredCount, blank: ids('blank'), zero: ids('zero'), invalid,
    scored: held || scoredCount === 0 ? null : scoreAssessment(scores),
    held, photoCount,
    unknownFunctions: Object.keys(fs).filter((k) => !FUNCTION_IDS.has(k)),
    unknownMetrics: Object.keys(ms).filter((k) => !METRICS_BY_ID.has(k)),
  }
}

// ---------------------------------------------------------------- what the reader takes without saying

const strip = (s: string) => s.replace(/^\s+|\s+$/g, '')
const quoted = (names: string[]) => names.map((n) => `"${n}"`).join(', ')
const functionName = (id: string) => FN_LIST.find((f) => f.id === id)?.name ?? id

/** The functions an older file marks Not Applicable, by scenario (the reader drops the mark). */
function functionNa(raw: Obj, legacy: boolean): Notice[] {
  const out: Notice[] = []
  const scan = (label: string, state: unknown) => {
    const fs = isObj(state) ? state.function_scores : null
    if (!isObj(fs)) return
    const marked = Object.keys(fs).filter((k) => isObj(fs[k]) && fs[k].na === true)
    if (!marked.length) return
    out.push({
      kind: 'function-na',
      text: `In ${label} the file marks ${marked.length === 1 ? 'a function' : `${marked.length} functions`} Not Applicable (${marked.map(functionName).join(', ')}). `
        + `SFARI no longer has that mark and the reader drops it, so ${marked.length === 1 ? 'it' : 'each'} now reads as its score, or as blank.`,
    })
  }
  if (legacy) scan('Existing Conditions', raw)
  const items = isObj(raw.scenarios) && Array.isArray(raw.scenarios.items) ? raw.scenarios.items : []
  for (const item of items) if (isObj(item)) scan(String(item.name || item.id || 'a scenario'), item.state)
  return out
}

function scenarioNotices(raw: Obj, legacy: boolean, accepted: { id: string, name: string }[], shownId: string): Notice[] {
  const out: Notice[] = []
  const block = raw.scenarios
  if (block === null || block === undefined) {
    if (!legacy) out.push({ kind: 'no-scenarios', text: 'The file holds no scenarios. Existing Conditions is shown with nothing entered.' })
    return out
  }
  const items: unknown[] | null = isObj(block) && Array.isArray(block.items) ? block.items : null
  if (!items) {
    out.push({ kind: 'scenarios-unreadable', text: 'The scenarios in the file are not in a form the reader takes. Existing Conditions alone is shown.' })
    return out
  }
  const byId = new Map(accepted.map((s) => [s.id, s.name]))
  const taken = new Set<string>()
  const dropped: string[] = []
  let existing = 0
  items.forEach((item, i) => {
    const where = `entry ${i + 1}`
    if (!isObj(item)) {
      dropped.push(`${where} (not a scenario)`)
      return
    }
    const id = String(item.id || '')
    const name = strip(String(item.name || ''))
    if (id === BASELINE_ID) {
      existing += 1
      return
    }
    if (!id) dropped.push(`${where} (no id)`)
    else if (taken.has(id)) dropped.push(`${where}, "${name}" (its id "${id}" is used by an earlier scenario)`)
    else if (byId.get(id) !== name) dropped.push(`${where}, "${name}" (a name the reader cannot use, or more than 10 scenarios)`)
    else taken.add(id)
  })
  if (dropped.length) {
    out.push({ kind: 'scenario-dropped', text: `The reader did not take every scenario the file lists. It left out ${dropped.join(', ')}.` })
  }
  if (!legacy && existing === 0) {
    out.push({ kind: 'no-existing', text: 'The file has no entry for Existing Conditions. It is shown with nothing entered.' })
  }
  if (existing > 1) out.push({ kind: 'existing-repeated', text: 'The file lists Existing Conditions more than once. Its entries are read from the first.' })
  const named = isObj(block) ? block.active : null
  if ((typeof named === 'string' || typeof named === 'number') && String(named) && String(named) !== shownId) {
    out.push({ kind: 'shown-not-found', text: `The file names "${String(named)}" as the scenario it was saved on. No such scenario was read, so Existing Conditions is shown.` })
  }
  return out
}

// ---------------------------------------------------------------- the review

export interface ReviewOptions { maxBytes?: number }

/** The file's bytes digest, taken apart from the review so a large file is on screen first. */
export const fileDigest = (bytes: Uint8Array): string => sha256Hex(bytes)

/** The review of a file's bytes, or why the reader refuses it (in the tool's own words). */
export function reviewFile(bytes: Uint8Array, name: string, options: ReviewOptions = {}): ReviewResult {
  const max = options.maxBytes ?? MAX_BYTES
  if (bytes.length > max) return refuse(`the file is larger than ${Math.round(max / (1024 * 1024))} MB.`)
  let fileText: string
  let loaded: sfariSession.Loaded
  try {
    fileText = readText(bytes)
    loaded = sfariSession.load(fileText)
  } catch (err) {
    if (err instanceof AssessmentFileError || err instanceof Error) return refuse(err.message)
    return refuse('the file could not be read.')
  }
  // the reader's own parse, once more, for what it does not hand back
  const raw = parseJson(fileText) as Obj
  const legacy = !('format' in raw)
  const sset = scenarioSet(loaded.scenarios)
  const shownId = sset.active
  const evidence: Obj = isObj(loaded.evidence) ? loaded.evidence : {}
  const scenarios = sset.items.map((s) => reviewScenario(s, shownId, evidence))
  const notices: Notice[] = []

  if (legacy) {
    notices.push({ kind: 'before-shared-format', text: 'This file is in the form SFARI wrote before 5 October 2026. It records no save date.' })
  }
  notices.push(...functionNa(raw, legacy))
  notices.push(...scenarioNotices(raw, legacy, sset.items, shownId))

  const partial = scenarios.some((s) => s.scoredCount > 0 && s.scoredCount < FN_LIST.length)
  const savedAt = typeof raw.savedAt === 'string' ? raw.savedAt : null
  if (partial && savedAt !== null && savedAt.slice(0, 10) < RULE_CHANGE) {
    notices.push({
      kind: 'saved-before-rule',
      text: 'The file was saved before 8 September 2026. SFARI then left unscored functions out of the index. The numbers on this page count them as zero, as SFARI does now, so they can differ from what the assessor saw.',
    })
  } else if (partial && legacy) {
    notices.push({
      kind: 'rule-may-differ',
      text: 'Until 8 September 2026 SFARI left unscored functions out of the index. The numbers on this page count them as zero, as SFARI does now. If the file is older, they differ from what the assessor saw.',
    })
  }
  for (const s of scenarios) {
    if (s.unknownFunctions.length) {
      notices.push({ kind: 'unknown-function', text: `${s.name} holds entries for functions SFARI does not have (${quoted(s.unknownFunctions)}). They are left out of every number.` })
    }
    if (s.unknownMetrics.length) {
      notices.push({ kind: 'unknown-metric', text: `${s.name} holds entries for metrics SFARI does not have (${quoted(s.unknownMetrics)}). They are not shown.` })
    }
    const photos = s.functions.flatMap((f) => f.metrics.flatMap((m) => m.photos.filter((p) => !p.ok).map((p) => `${p.id} of ${m.name}`)))
    if (photos.length) {
      notices.push({ kind: 'photo', text: `${s.name} holds ${photos.length === 1 ? 'a photo' : `${photos.length} photos`} this page does not draw (${photos.join(', ')}). The reason is given on the metric.` })
    }
  }
  const unknownEvidence = Object.keys(evidence).filter((k) => !METRICS_BY_ID.has(k))
  if (unknownEvidence.length) {
    notices.push({ kind: 'unknown-evidence', text: `The file holds evidence records for metrics SFARI does not have (${quoted(unknownEvidence)}). They are not shown.` })
  }
  const evidenceCount = Object.keys(evidence).length - unknownEvidence.length
  if (Object.keys(evidence).length === 0) {
    notices.push({ kind: 'no-evidence', text: 'The file holds no desktop evidence records. The web tool would look them up again when it opens this file. This page looks nothing up.' })
  }
  const delineation: Obj = isObj(loaded.delineation) ? loaded.delineation : {}
  if (Object.keys(delineation).length === 0) {
    notices.push({ kind: 'no-delineation', text: 'The file holds no delineated reach. The web tool does not show the worksheet of such a file.' })
  }
  const dl: Obj = isObj(delineation.delineation) ? delineation.delineation : {}
  const held = scenarios.some((s) => s.held)
  const sets = sset.items.map((s) => {
    const fs = isObj(s.state) && isObj(s.state.function_scores) ? s.state.function_scores : {}
    // the functions SFARI has, as the worksheet's comparison reads them
    return Object.fromEntries(Object.entries(fs).filter(([k, v]) => FUNCTION_IDS.has(k) && isObj(v))) as Record<string, FunctionRecord>
  })
  return {
    ok: true,
    file: { name, bytes: bytes.length, savedAt, beforeSharedFormat: legacy },
    reach: {
      name: text(dl.gnis_name) || '(unnamed reach)', lengthFt: dl.reach_length_ft ?? null, drainageAreaSqkm: dl.drainage_area_sqkm ?? null,
      streamOrder: dl.stream_order ?? null, hasCrossSection: loaded.cross_section !== null && loaded.cross_section !== undefined,
    },
    scenarios, shownId,
    comparison: scenarios.length > 1 && !held ? sfariComparison(sset.items.map((s) => s.name), sets) : null,
    notices, evidenceCount,
  }
}
