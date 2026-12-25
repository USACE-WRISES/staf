// What SFARI's Open leaves out of a file's entries, and what it says about them.
//
// SFARI's reader (session/sfari.ts load, as sfari/session.py) takes a file as it is. What it passes on
// without a word is settled here, between the reader and the worksheet:
//
// * a function score SFARI could not have written (not a whole number from 0 to 15) is left blank, so
//   the index is never worked out from it, and the saved value is named;
// * a rating SFARI could not have written (not one of its five, or Not Applicable) is left blank, and
//   the saved value is named: the worksheet counted such a metric as rated, and the report showed it as
//   Not Applicable;
// * an entry for a function or a metric SFARI does not have is left out, and named: the worksheet's count
//   of scored functions took in every entry that had a score, so such entries could make a partly scored
//   scenario read as complete. The two metrics SFARI had until 2026-09-09 are named as what they were,
//   with what the file holds for them, since a file saved before then is a file SFARI wrote;
// * a note that is no text, photos that are no list, an entry that is no record and a scenario whose
//   entries are no object are left out, and named: each stopped a function's page, or the report, when
//   the assessor reached it;
// * a function an older file marks Not Applicable shows its saved score, or is blank (the reader drops
//   the mark, since only metrics can be Not Applicable now), and that is said;
// * a photo that is not saved in the file as an image is kept as saved and never drawn
//   (shared/embedded.ts), and that is said; a photo with no id of its own gets one, so that its Remove
//   takes it and no other;
// * desktop evidence that is no record, or holds something else where SFARI writes text, is left out,
//   and so is a record for a metric SFARI does not have; a suggested rating that is none of the five
//   SFARI suggests is not offered. Each is said. Evidence that could not be read at all is pulled again,
//   and that is said too.
//
// With the scenarios the reader left out (opened.ts), these are the lines Open shows once: the file Save
// then writes holds none of what was left out, and opens with nothing more to say (a photo kept outside
// the file is the one thing said each time, since it stays in the file). A file SFARI wrote has none, and
// its entries and evidence reach the worksheet untouched. Only the scenarios the reader took are looked
// at: the worksheet never sees the others. Nothing here reads the page.
//
// The site is not put right: its numbers and names are shown, drawn and written as they are, and a site
// SFARI cannot read is refused (siteUnreadable), before Open changes the page.
import { parseJson, pyClone, pyCopy, pySet } from '../app/pyjson'
import { isEmbeddedImage } from '../shared/embedded'
import { FN_BY_ID, FUNCTION_SCORE_MAX, LIKERT_NA, LIKERT_ORDER, METRICS_BY_ID } from '../tools/sfari/method'
import { legacyTool, scenarioSet } from './file'
import { scenarioFacts, scenarioNotes } from './opened'
import type { Loaded } from './sfari'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const given = (v: unknown): boolean => v !== null && v !== undefined

/** A function score SFARI writes: a whole number from 0 to 15. */
export function validScore(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= FUNCTION_SCORE_MAX
}

/** A rating SFARI writes: one of its five, or Not Applicable. */
export function validRating(v: unknown): v is string {
  return typeof v === 'string' && (LIKERT_ORDER.includes(v) || v === LIKERT_NA)
}

const clip = (s: string, n = 40): string => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '…' : s)

/** What a saved value reads as, for one that cannot be used. */
export function savedText(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(clip(v))
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return isObj(v) ? 'an object' : Array.isArray(v) ? 'a list' : String(v)
}

/** The parts of a pulled evidence record SFARI writes as text (models.EvidenceResult): the worksheet,
 * the report and Get Forms show them, or read them, as text. */
const EVIDENCE_TEXT = ['value_text', 'field_value_text', 'confidence', 'source', 'source_url', 'status', 'note', 'origin', 'anchor_label', 'fallback_reason']

/** Whether a pulled evidence record can be read: an object whose text parts are text. */
export function readableEvidence(rec: unknown): rec is Obj {
  return isObj(rec) && EVIDENCE_TEXT.every((k) => !given(rec[k]) || typeof rec[k] === 'string')
}

/** The metrics SFARI had until 2026-09-09 (82 then, 80 since), by the names they had: a file saved before
 * then may hold a rating, a note and photos for them. */
export const RETIRED_METRICS: Record<string, string> = {
  'high-flow-dynamics-high-flow-velocity-shear-observed': 'High-flow velocity/shear (observed)',
  'water-soil-quality-bank-and-floodplain-soil-condition': 'Bank and floodplain soil condition',
}

export interface NaMarks {
  /** the scenario's name */
  scenario: string
  /** its place, from 0, in the file's scenario list; null for the entries an older file keeps at the top */
  entry: number | null
  /** the ids of the functions it marks */
  functions: string[]
}

/** The functions an older file marks Not Applicable, by scenario: ``raw`` is the file as parsed,
 * ``legacy`` true for a file from before the shared format (Existing Conditions' entries at the top). */
export function functionNaMarks(raw: Obj, legacy: boolean): NaMarks[] {
  const out: NaMarks[] = []
  const scan = (scenario: string, entry: number | null, state: unknown) => {
    const fs = isObj(state) ? state.function_scores : null
    if (!isObj(fs)) return
    const functions = Object.keys(fs).filter((k) => isObj(fs[k]) && fs[k].na === true)
    if (functions.length) out.push({ scenario, entry, functions })
  }
  if (legacy) scan('Existing Conditions', null, raw)
  const items: unknown[] = isObj(raw.scenarios) && Array.isArray(raw.scenarios.items) ? raw.scenarios.items : []
  items.forEach((item, i) => {
    if (isObj(item)) scan(typeof item.name === 'string' && item.name ? item.name : typeof item.id === 'string' && item.id ? item.id : 'a scenario', i, item.state)
  })
  return out
}

/** At most this many entries are named one by one. */
const NAMED = 4
const functionName = (id: string) => FN_BY_ID.get(id)?.name ?? id
const metricName = (id: string) => METRICS_BY_ID.get(id)?.name ?? id
/** An id the file gives that SFARI does not know, as the line names it. */
const idText = (id: string) => JSON.stringify(clip(id))
const RATING_WORDS = `${LIKERT_ORDER.join(', ')} and ${LIKERT_NA}`

function listed(parts: string[]): string {
  if (parts.length > NAMED) return `${parts.slice(0, NAMED).join(', ')} and ${parts.length - NAMED} more`
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join('')
}

/** The line for the Not Applicable marks of the scenarios the reader took, on functions SFARI has. */
function naNote(marks: NaMarks[]): string | null {
  const total = marks.reduce((n, m) => n + m.functions.length, 0)
  if (!total) return null
  const where = marks.map((m) => `${listed(m.functions.map(functionName))} in ${m.scenario}`)
  return `The file marks ${total === 1 ? 'a function' : `${total} functions`} Not Applicable (${where.join(', ')}). `
    + `SFARI no longer has that choice for a function. ${total === 1 ? 'It shows' : 'Each shows'} its saved score, or is blank and counts as zero in the index.`
}

/** What a retired metric's record holds, in a few words (nothing for a record that holds nothing). */
function heldText(rec: unknown): string {
  if (!isObj(rec)) return ''
  const parts: string[] = []
  // (a rating and a note in their own words, on one line, as a person wrote them: no code escapes)
  const words = (v: string) => v.replace(/\s+/g, ' ').trim()
  if (typeof rec.likert === 'string' && words(rec.likert) !== '') parts.push(`rated ${clip(words(rec.likert), 30)}`)
  else if (given(rec.likert) && rec.likert !== '') parts.push('a rating')
  if (typeof rec.note === 'string' && words(rec.note) !== '') parts.push(`a note ("${clip(words(rec.note), 80)}")`)
  else if (given(rec.note) && typeof rec.note !== 'string') parts.push('a note')
  const n = Array.isArray(rec.photos) ? rec.photos.length : 0
  if (n) parts.push(n === 1 ? 'a photo' : `${n} photos`)
  return parts.length ? `: ${listed(parts)}` : ''
}

export interface Opened {
  /** the file's scenarios as the worksheet takes them: the reader's own when nothing was left out */
  scenarios: Obj | null
  /** the pulled desktop evidence as the worksheet takes it: the reader's own when nothing was left out */
  evidence: Obj
  /** the lines Open shows (none for a file read whole) */
  notes: string[]
}

/** The pulled evidence without what cannot be read, and the lines that say so. ``unreadBlock``: the
 * file's evidence was no set of records at all, and the reader handed on none. */
function openedEvidence(saved: Obj, notes: string[], unreadBlock: boolean): { evidence: Obj, said: boolean } {
  const before = notes.length
  const unread: string[] = []
  const unknown: string[] = []
  const suggestions: string[] = []
  let out: Obj | null = null
  const copy = (): Obj => (out ??= pyCopy(saved))
  for (const [mid, rec] of Object.entries(saved)) {
    if (!METRICS_BY_ID.has(mid)) {
      unknown.push(idText(mid))
      delete copy()[mid]
    } else if (!readableEvidence(rec)) {
      // (nothing at all where a record goes is not a record that cannot be read: it goes without a word)
      if (given(rec)) unread.push(metricName(mid))
      delete copy()[mid]
    } else {
      const s = rec.suggested_likert
      if (given(s) && s !== '' && !(typeof s === 'string' && LIKERT_ORDER.includes(s))) {
        suggestions.push(`${savedText(s)} for ${metricName(mid)}`)
        const one = pyCopy(rec)
        pySet(one, 'suggested_likert', null)
        pySet(copy(), mid, one)
      }
    }
  }
  const evidence = out ?? saved
  // with no record left, the worksheet pulls the site's evidence again, as for a file that holds none
  const none = Object.keys(evidence).length === 0
  if (unreadBlock || (unread.length && none)) {
    notes.push("Open could not read the file's desktop evidence, and left it out. Where the file holds the site's StreamCat reach, SFARI pulls it again.")
  } else if (unread.length) {
    notes.push(`Open left out desktop evidence that cannot be read (${listed(unread)}). `
      + `${unread.length === 1 ? 'That metric shows' : 'Those metrics show'} no desktop evidence.`)
  }
  if (unknown.length) {
    notes.push(`Open left out desktop evidence for ${unknown.length === 1 ? 'a metric' : `${unknown.length} metrics`} SFARI does not have (${listed(unknown)}).`)
  }
  if (suggestions.length) {
    notes.push(`Open left out ${suggestions.length === 1 ? 'a suggested rating that is' : `${suggestions.length} suggested ratings that are`} `
      + `none of the five SFARI suggests (${listed(suggestions)}).`)
  }
  return { evidence, said: notes.length > before }
}

/** A photo's id as SFARI writes one: text of its own. */
const photoId = (p: Obj): string | null => (typeof p.id === 'string' && p.id !== '' ? p.id : null)

/** Each photo of a metric with an id of its own: one that has none, or has an earlier photo's, gets one
 * (the page's Remove names a photo by its id). True when an id was given. */
function ownPhotoIds(photos: Obj[]): boolean {
  const used = new Set<string>()
  for (const p of photos) {
    const id = photoId(p)
    if (id !== null) used.add(id)
  }
  const seen = new Set<string>()
  let n = 0
  let gave = false
  for (const p of photos) {
    const id = photoId(p)
    if (id !== null && !seen.has(id)) {
      seen.add(id)
      continue
    }
    let fresh: string
    do {
      n += 1
      fresh = `p-opened-${n}`
    } while (used.has(fresh))
    used.add(fresh)
    seen.add(fresh)
    pySet(p, 'id', fresh)
    gave = true
  }
  return gave
}

/** A file SFARI's reader took, ready for the worksheet: ``text`` is the file's text, ``loaded`` what
 * ``load`` handed back. */
export function sfariOpened(text: string, loaded: Loaded): Opened {
  const notes = scenarioNotes(text, loaded.scenarios)
  const sset = scenarioSet(loaded.scenarios)
  let raw: unknown = null
  try {
    raw = parseJson(text)
  } catch {
    // the reader took the file, so it parses
  }
  let unreadEvidence = false
  if (isObj(raw)) {
    // the marks of the entries the reader took (an older file's own entries are always taken)
    const legacy = !('format' in raw)
    const read = new Set(scenarioFacts(raw.scenarios, sset.items, sset.active).read)
    const marks = functionNaMarks(raw, legacy)
      .filter((m) => m.entry === null || read.has(m.entry))
      .map((m) => ({ ...m, functions: m.functions.filter((id) => FN_BY_ID.has(id)) }))
      .filter((m) => m.functions.length > 0)
    const na = naNote(marks)
    if (na) notes.push(na)
    // evidence that is no set of records: the reader hands on none (an empty one is a file with none)
    const saved = legacy ? raw.evidence : isObj(raw.toolData) ? raw.toolData.evidence : null
    unreadEvidence = given(saved) && !isObj(saved) && !(legacy && !saved)
  }

  const block = pyClone(loaded.scenarios) as Obj | null
  const names = new Map(sset.items.map((s) => [s.id, s.name]))
  const items: unknown[] = isObj(block) && Array.isArray(block.items) ? block.items : []
  const scores: string[] = []
  const ratings: string[] = []
  const notFunctions: string[] = []
  const notMetrics: string[] = []
  const notText: string[] = []
  const notLists: string[] = []
  const noFunction: string[] = []
  const noMetric: string[] = []
  const retired: string[] = []
  const retiredIds = new Set<string>()
  const noEntries: string[] = []
  const noPart: string[] = []
  const photos: string[] = []
  let photoCount = 0
  const notPhotos: string[] = []
  let notPhotoCount = 0
  let changed = false
  // (a photo given an id of its own is not something left out: it is not said, and Save writes the id)
  let said = false
  // only the entries the reader took: the worksheet never sees the others
  for (const i of scenarioFacts(block, sset.items, sset.active).read) {
    const item = items[i] as Obj
    const scenario = names.get(String(item.id || '')) ?? 'a scenario'
    const state = item.state
    if (!isObj(state)) {
      // (no entries at all is a scenario with nothing entered; anything else is entries that cannot be read)
      if (given(state)) {
        noEntries.push(`"${scenario}"`)
        pySet(item, 'state', { metric_scores: {}, function_scores: {} })
        changed = said = true
      }
      continue
    }
    for (const [key, label] of [['function_scores', 'function scores'], ['metric_scores', 'metric entries']] as const) {
      if (given(state[key]) && !isObj(state[key])) {
        noPart.push(`the ${label} of ${scenario}`)
        pySet(state, key, {})
        changed = said = true
      }
    }
    const fs = state.function_scores
    if (isObj(fs)) {
      for (const [fid, rec] of Object.entries(fs)) {
        const where = `${functionName(fid)} in ${scenario}`
        if (!FN_BY_ID.has(fid)) {
          noFunction.push(`${idText(fid)} in ${scenario}`)
          delete fs[fid]
          changed = said = true
        } else if (!isObj(rec)) {
          // nothing SFARI wrote: a record is an object with a score and a note (nothing at all goes
          // without a word: the function reads as not scored, which is what the file says)
          if (given(rec)) {
            notFunctions.push(where)
            said = true
          }
          delete fs[fid]
          changed = true
        } else {
          if (given(rec.score) && !validScore(rec.score)) {
            scores.push(`${savedText(rec.score)} for ${where}`)
            delete rec.score
            changed = said = true
          }
          if (given(rec.note) && typeof rec.note !== 'string') {
            notText.push(where)
            delete rec.note
            changed = said = true
          }
        }
      }
    }
    const ms = state.metric_scores
    if (isObj(ms)) {
      for (const [mid, rec] of Object.entries(ms)) {
        const where = `${metricName(mid)} in ${scenario}`
        if (!METRICS_BY_ID.has(mid)) {
          if (Object.prototype.hasOwnProperty.call(RETIRED_METRICS, mid)) {
            retired.push(`${RETIRED_METRICS[mid]} in ${scenario}${heldText(rec)}`)
            retiredIds.add(mid)
          } else noMetric.push(`${idText(mid)} in ${scenario}`)
          delete ms[mid]
          changed = said = true
          continue
        }
        if (!isObj(rec)) {
          // nothing SFARI wrote: a record is an object with a rating, a note and photos
          if (given(rec)) {
            notMetrics.push(where)
            said = true
          }
          delete ms[mid]
          changed = true
          continue
        }
        if (given(rec.likert) && rec.likert !== '' && !validRating(rec.likert)) {
          ratings.push(`${savedText(rec.likert)} for ${where}`)
          delete rec.likert
          changed = said = true
        }
        if (given(rec.note) && typeof rec.note !== 'string') {
          notText.push(where)
          delete rec.note
          changed = said = true
        }
        if (given(rec.photos) && !Array.isArray(rec.photos)) {
          notLists.push(where)
          delete rec.photos
          changed = said = true
        }
        if (!Array.isArray(rec.photos)) continue
        const saved: unknown[] = rec.photos
        // an entry that is no record at all cannot be drawn or removed: it goes
        const records = saved.filter(isObj)
        const outside = records.filter((p) => !isEmbeddedImage(p.uri)).length
        if (records.length !== saved.length) {
          rec.photos = records
          notPhotos.push(where)
          notPhotoCount += saved.length - records.length
          changed = said = true
        }
        if (ownPhotoIds(records)) changed = true
        if (outside) photos.push(where)
        photoCount += outside
      }
    }
  }
  const unreadable = (what: string, places: string[]): string => (places.length === 1
    ? `Open could not read what the file holds for ${places[0]}, and left it out.`
    : `Open could not read what the file holds for ${places.length} ${what}, and left it out (${listed(places)}).`)
  if (noEntries.length) {
    notes.push(`The entries of ${listed(noEntries)} could not be read, so ${noEntries.length === 1 ? 'it is' : 'they are'} shown with nothing entered.`)
  }
  if (noPart.length) {
    notes.push(`Open could not read ${listed(noPart)}, so ${noPart.length === 1 ? 'that part is' : 'those parts are'} shown with nothing entered.`)
  }
  if (scores.length) {
    notes.push(`Open left ${scores.length === 1 ? 'a score' : `${scores.length} scores`} blank. `
      + `SFARI scores are whole numbers from 0 to ${FUNCTION_SCORE_MAX}, and the file holds ${listed(scores)}.`)
  }
  if (ratings.length) {
    notes.push(`Open left ${ratings.length === 1 ? 'a rating' : `${ratings.length} ratings`} blank. `
      + `SFARI's ratings are ${RATING_WORDS}, and the file holds ${listed(ratings)}.`)
  }
  if (notFunctions.length) notes.push(unreadable('functions', notFunctions))
  if (notMetrics.length) notes.push(unreadable('metrics', notMetrics))
  if (notText.length) {
    notes.push(`Open left out ${notText.length === 1 ? 'a note that is' : `${notText.length} notes that are`} not text (${listed(notText)}).`)
  }
  if (notLists.length) {
    notes.push(notLists.length === 1
      ? `Open could not read the photos of ${notLists[0]}, and left them out.`
      : `Open could not read the photos of ${notLists.length} metrics, and left them out (${listed(notLists)}).`)
  }
  if (notPhotos.length) {
    notes.push(`Open left out ${notPhotoCount === 1 ? 'an entry that is' : `${notPhotoCount} entries that are`} no photo, among the photos of ${listed(notPhotos)}.`)
  }
  if (noFunction.length) {
    notes.push(`Open left out ${noFunction.length === 1 ? 'an entry for a function' : `${noFunction.length} entries for functions`} SFARI does not have (${listed(noFunction)}).`)
  }
  if (retired.length) {
    // (each says what it holds, so they are set apart by semicolons)
    const named = retired.slice(0, NAMED).join('; ') + (retired.length > NAMED ? `; and ${retired.length - NAMED} more` : '')
    notes.push(`The file was saved by an earlier SFARI and holds ${retired.length === 1 ? 'an entry' : `${retired.length} entries`} for `
      + `${retiredIds.size === 1 ? 'a metric' : `${retiredIds.size} metrics`} SFARI no longer has (${named}). `
      + `Open left ${retired.length === 1 ? 'it' : 'them'} out.`)
  }
  if (noMetric.length) {
    notes.push(`Open left out ${noMetric.length === 1 ? 'an entry for a metric' : `${noMetric.length} entries for metrics`} SFARI does not have (${listed(noMetric)}).`)
  }
  if (photos.length) {
    notes.push(`${photoCount === 1 ? 'A photo is' : `${photoCount} photos are`} not shown, because ${photoCount === 1 ? 'it is' : 'they are'} `
      + `not saved in the file as ${photoCount === 1 ? 'an image' : 'images'} (${listed(photos)}).`)
  }
  const ev = openedEvidence(loaded.evidence, notes, unreadEvidence)
  // (what the scenario lines of opened.ts leave out, they say themselves)
  if (said || ev.said) notes.push('Saving writes the file without what Open left out or left blank.')
  return { scenarios: changed ? block : loaded.scenarios, evidence: ev.evidence, notes }
}

/** Whether any scenario of an opened file holds an entry (a file of entries and no site has nowhere to
 * show them). */
export function hasEntries(scenarios: Obj | null): boolean {
  const items: unknown[] = isObj(scenarios) && Array.isArray(scenarios.items) ? scenarios.items : []
  return items.some((item) => {
    const state = isObj(item) ? item.state : null
    return isObj(state) && [state.metric_scores, state.function_scores].some((part) => isObj(part) && Object.keys(part).length > 0)
  })
}

// ---------------------------------------------------------------- the site

const numberOrNone = (v: unknown): boolean => !given(v) || (typeof v === 'number' && Number.isFinite(v))
const textOrNone = (v: unknown): boolean => !given(v) || typeof v === 'string'
/** an id or a code: a number, or text */
const idOrNone = (v: unknown): boolean => !given(v) || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))

/** The names every object has from its kind: a file that gives one as a key of its own makes an object
 * that cannot be written as text or read as a number. */
const OWN_NAMES = new Set(['toString', 'valueOf', 'toLocaleString', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'constructor', '__proto__'])
/** The site's outlines: the map's check draws them (app/basin.ts drawable). */
const OUTLINES = new Set(['watershed_geojson', 'reach_geojson'])

/** What in a saved site cannot be read at all, anywhere outside its outlines: a key that is one of an
 * object's own names. (A number that is no number is not one of these: the reader takes NaN and Infinity,
 * as Python's does, since a tool may write one where a value could not be worked out. It refuses a file
 * only where SFARI reads a number: the fields siteUnreadable names.) */
function unreadableValue(v: unknown, depth = 0): string | null {
  if (v === null || typeof v !== 'object' || depth > 40) return null
  if (Array.isArray(v)) {
    for (const x of v) {
      const bad = unreadableValue(x, depth + 1)
      if (bad) return bad
    }
    return null
  }
  for (const k of Object.keys(v)) {
    if (OWN_NAMES.has(k)) return 'it holds a name no tool writes'
    if (depth === 0 && OUTLINES.has(k)) continue
    const bad = unreadableValue((v as Obj)[k], depth + 1)
    if (bad) return bad
  }
  return null
}

/** A point's two numbers: both, or neither. */
function pointUnreadable(lat: unknown, lon: unknown): boolean {
  return !numberOrNone(lat) || !numberOrNone(lon) || given(lat) !== given(lon)
}

/** A point that is two numbers and no place: a latitude past the poles, a longitude past the date line
 * (the map would be asked to draw a place it has no tiles for). */
function offTheMap(lat: unknown, lon: unknown): boolean {
  return typeof lat === 'number' && typeof lon === 'number' && (Math.abs(lat) > 90 || Math.abs(lon) > 180)
}

/** Whether a file's text is no SFARI assessment at all: an object that names no format, does not say it
 * is SFARI's and holds no entries of SFARI's (session/file.ts legacyTool: every SFARI before the shared
 * format wrote its name and both sets of entries). The reader takes such a file as an older one with
 * nothing in it, as the Shiny reader does, and Open would put it on the page in place of the assessment
 * that was open, saying "Assessment loaded". A report's GeoJSON, a library's bundle (which carries a
 * schema version, as older SFARI files do), its EASI project file (which holds "evidence"), a DEEP test
 * record with a site in it, or any other JSON is such a file. */
export function notAssessment(text: string): boolean {
  // (a file in the shared format, as every tool writes it now: its first name is the format)
  if (/^\s*\{\s*"format"\s*:/.test(text)) return false
  let raw: unknown
  try {
    raw = parseJson(text)
  } catch {
    return false                                  // the reader's to refuse
  }
  if (!isObj(raw) || 'format' in raw) return false
  return legacyTool(raw) !== 'SFARI'
}

/** Why a saved site cannot be read (null: it can). SFARI shows, draws and writes the site's numbers,
 * names and ids as the file holds them: the Basin card, the map's point and route, the report, Get
 * Forms, the cross-section tool, the CSV, the workbook and the PDFs. A value of another kind stops one
 * of them part way, or is written into a file as what is no value. So such a site is refused before
 * Open changes the page, with what it is: the reason reads after "its site cannot be read: ". */
export function siteUnreadable(d: unknown): string | null {
  if (!isObj(d)) return null
  const generic = unreadableValue(d)
  if (generic) return generic
  const dl = isObj(d.delineation) ? d.delineation : {}
  if (pointUnreadable(dl.snapped_lat, dl.snapped_lon)) return 'its point is not two numbers'
  if (offTheMap(dl.snapped_lat, dl.snapped_lon)) return 'its point is not a place on the map'
  for (const [key, what] of [['drainage_area_sqkm', 'drainage area'], ['watershed_area_sqkm', 'watershed area'], ['reach_length_ft', 'reach length'],
    ['slope', 'slope'], ['stream_order', 'stream order']] as const) {
    if (!numberOrNone(dl[key])) return `its ${what} is not a number`
  }
  if (!textOrNone(dl.gnis_name)) return "its stream's name is not text"
  for (const [key, what] of [['huc8', 'HUC8 code'], ['nhdplus_id', 'NHDPlus id'], ['comid', 'COMID']] as const) {
    if (!idOrNone(dl[key])) return `its ${what} is not a number or text`
  }
  const se = isObj(d.siteEngine) ? d.siteEngine : {}
  for (const key of ['engineVersion', 'status', 'reason']) if (!textOrNone(se[key])) return "the site engine's record of it is not text where text goes"
  const eco = isObj(se.site) && isObj(se.site.ecoregionL3) ? se.site.ecoregionL3 : {}
  if (!idOrNone(eco.code) || !textOrNone(eco.name)) return 'its ecoregion is not a code and a name'
  const ci = isObj(d.ctx_inputs) ? d.ctx_inputs : {}
  for (const anchor of [d.siteAnchor, ci.siteAnchor]) {
    if (!isObj(anchor)) continue
    if (!textOrNone(anchor.anchorKind)) return 'the kind of its StreamCat reach is not text'
    for (const key of ['scoredReach', 'clickedStream']) {
      const reach = isObj(anchor[key]) ? anchor[key] : {}
      if (pointUnreadable(reach.snapLat, reach.snapLon)) return 'a point of its StreamCat reach is not two numbers'
      if (offTheMap(reach.snapLat, reach.snapLon)) return 'a point of its StreamCat reach is not a place on the map'
      if (!textOrNone(reach.gnisName)) return "the name of its StreamCat reach is not text"
      if (!idOrNone(reach.comid) || !idOrNone(reach.nhdplusId)) return 'an id of its StreamCat reach is not a number or text'
      for (const n of ['snapDistFt', 'drainageAreaSqkm']) if (!numberOrNone(reach[n])) return 'a number of its StreamCat reach is not a number'
    }
    const routing = isObj(anchor.routing) ? anchor.routing : {}
    for (const n of ['routedDistanceFt', 'daRatio']) if (!numberOrNone(routing[n])) return 'the route to its StreamCat reach is not in numbers'
  }
  return null
}
