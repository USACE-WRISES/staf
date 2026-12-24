// What SFARI's Open leaves out of a file's entries, and what it says about them.
//
// SFARI's reader (session/sfari.ts load, as sfari/session.py) takes a file as it is. Three things it
// passes on without a word are settled here, between the reader and the worksheet:
//
// * a function score SFARI could not have written (not a whole number from 0 to 15) is left blank, so
//   the index is never worked out from it, and the saved value is named;
// * a function an older file marks Not Applicable shows its saved score, or is blank (the reader drops
//   the mark, since only metrics can be Not Applicable now), and that is said;
// * a photo that is not saved in the file as an image is kept as saved and never drawn
//   (shared/embedded.ts), and that is said.
//
// With the scenarios the reader left out (opened.ts), these are the lines Open shows once. A file SFARI
// wrote has none, and its entries reach the worksheet untouched. Only the scenarios the reader took and
// the functions SFARI has are looked at: nothing else reaches the worksheet's numbers. Nothing here
// reads the page.
import { parseJson, pyClone } from '../app/pyjson'
import { isEmbeddedImage } from '../shared/embedded'
import { FN_BY_ID, FUNCTION_SCORE_MAX, METRICS_BY_ID } from '../tools/sfari/method'
import { scenarioSet } from './file'
import { scenarioFacts, scenarioNotes } from './opened'
import type { Loaded } from './sfari'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A function score SFARI writes: a whole number from 0 to 15. */
export function validScore(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= FUNCTION_SCORE_MAX
}

/** What a saved value reads as, for one that cannot be used. */
export function savedText(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return isObj(v) ? 'an object' : Array.isArray(v) ? 'a list' : String(v)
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

export interface Opened {
  /** the file's scenarios as the worksheet takes them: the reader's own when nothing was left out */
  scenarios: Obj | null
  /** the lines Open shows (none for a file read whole) */
  notes: string[]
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
  if (isObj(raw)) {
    // the marks of the entries the reader took (an older file's own entries are always taken)
    const read = new Set(scenarioFacts(raw.scenarios, sset.items, sset.active).read)
    const marks = functionNaMarks(raw, !('format' in raw))
      .filter((m) => m.entry === null || read.has(m.entry))
      .map((m) => ({ ...m, functions: m.functions.filter((id) => FN_BY_ID.has(id)) }))
      .filter((m) => m.functions.length > 0)
    const na = naNote(marks)
    if (na) notes.push(na)
  }

  const block = pyClone(loaded.scenarios) as Obj | null
  const names = new Map(sset.items.map((s) => [s.id, s.name]))
  const items: unknown[] = isObj(block) && Array.isArray(block.items) ? block.items : []
  const scores: string[] = []
  const notRecords: string[] = []
  const photos: string[] = []
  let photoCount = 0
  let changed = false
  // only the entries the reader took: the worksheet never sees the others
  for (const i of scenarioFacts(block, sset.items, sset.active).read) {
    const item = items[i] as Obj
    const state = item.state
    if (!isObj(state)) continue
    const scenario = names.get(String(item.id || '')) ?? 'a scenario'
    const fs = state.function_scores
    if (isObj(fs)) {
      for (const [fid, rec] of Object.entries(fs)) {
        const known = FN_BY_ID.has(fid)
        const where = `${functionName(fid)} in ${scenario}`
        if (!isObj(rec)) {
          // nothing SFARI wrote: a record is an object with a score and a note
          if (known && rec !== null && rec !== undefined) notRecords.push(where)
          delete fs[fid]
          changed = true
        } else if (known && rec.score !== null && rec.score !== undefined && !validScore(rec.score)) {
          scores.push(`${savedText(rec.score)} for ${where}`)
          delete rec.score
          changed = true
        }
      }
    }
    const ms = state.metric_scores
    if (isObj(ms)) {
      for (const [mid, rec] of Object.entries(ms)) {
        if (!isObj(rec) || !Array.isArray(rec.photos)) continue
        const saved: unknown[] = rec.photos
        // an entry that is no record at all cannot be drawn or removed: it goes
        const records = saved.filter(isObj)
        const outside = saved.length - records.length + records.filter((p) => !isEmbeddedImage(p.uri)).length
        if (records.length !== saved.length) {
          rec.photos = records
          changed = true
        }
        if (outside) photos.push(`${metricName(mid)} in ${scenario}`)
        photoCount += outside
      }
    }
  }
  if (scores.length) {
    notes.push(`Open left ${scores.length === 1 ? 'a score' : `${scores.length} scores`} blank. `
      + `SFARI scores are whole numbers from 0 to ${FUNCTION_SCORE_MAX}, and the file holds ${listed(scores)}.`)
  }
  if (notRecords.length) {
    notes.push(`Open left out ${notRecords.length === 1 ? 'an entry that is not a score record' : `${notRecords.length} entries that are not score records`} (${listed(notRecords)}).`)
  }
  if (photos.length) {
    notes.push(`${photoCount === 1 ? 'A photo is' : `${photoCount} photos are`} not shown, because ${photoCount === 1 ? 'it is' : 'they are'} `
      + `not saved in the file as ${photoCount === 1 ? 'an image' : 'images'} (${listed(photos)}).`)
  }
  return { scenarios: changed ? block : loaded.scenarios, notes }
}
