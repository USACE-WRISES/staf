// What DEEP's Open makes of a file before anything is scored, and what it says about it.
//
// DEEP scores a file's values against the assessment the file itself carries: its metrics and reference
// curves are inlined, so a file resumes on its own. The reader (session/deep.ts load, as deep/session.py)
// takes that assessment as it is, and Open took the file's word for which published version it was: a
// file whose curves had been changed opened under the published version's name and status, and was scored
// on the changed curves, with nothing said. Settled here, between the reader and the worksheet:
//
// * the assessment's content digest is worked out here, as the library works it out (the metrics with
//   their curves, and the region's code), and held against the digest the bundle states, against the
//   file's own record of it, and against what the library publishes under the version the file names. An
//   assessment that is not what it says it is, is not scored: Open stops and says why (``stop``);
// * the file's own record of the assessment its values were entered for is the only thing that ties the
//   values to an assessment. Every file of the shared format has one; a file of that format without it,
//   or whose record names another assessment, version or digest, is not opened. A file from before DEEP
//   kept the record opens, and Open says that it cannot tell;
// * an assessment the library publishes reads with the library's status as of today, and with the
//   published copy's statements (its coverage, the metrics it does not score) where the file's differ.
//   Preliminary and Final are the library's words: a version it lists under another word (Retired,
//   Revised, Under review) reads as a Draft;
// * an assessment the library does not publish is the file's own. It is scored on the file's curves and
//   shown as a Draft, whatever status the file gives it, and its statement of its coverage is held to
//   its metrics. So is one that could not be checked because the library is out of reach (a version
//   read on an earlier visit is kept by the page, and is checked as usual);
// * a value DEEP could not have written (not a number), a curve set its metric does not have, an entry
//   for a metric the assessment does not hold, a note that is no text and photos that are no records are
//   left out, and named.
//
// With the scenarios the reader left out (opened.ts), these are the lines Open shows once. A file DEEP
// wrote from a published assessment has none, and reaches the worksheet untouched. Nothing here reads the
// page or asks another computer for anything: what the library says comes in as ``library``.
import { LIFECYCLES, lifecycleStatus, statusLabel } from '../app/deepStatus'
import type { ListedVersion } from '../app/deepAssess'
import { pyFloat } from '../app/pyfmt'
import { isMarkedFloat, parseJson, pyClone, pyCopy, pyDumps, pySet } from '../app/pyjson'
import { sha256Hex } from '../files/bytes'
import { isEmbeddedImage } from '../shared/embedded'
import { curveStrata, FUNCTIONS, FUNCTIONS_BY_ID } from '../tools/deep/method'
import { contentDigest, type Loaded } from './deep'
import { scenarioSet } from './file'
import { scenarioFacts, scenarioNotes } from './opened'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
/** Python's truth of a value read from a file (an empty object, list or text is false). */
const truthy = (v: unknown): boolean => (isObj(v) ? Object.keys(v).length > 0 : Array.isArray(v) ? v.length > 0 : !!v)
const CANON = { sortKeys: true, separators: [',', ':'] as [string, string], ensureAscii: false }

/** A digest as two of them compare: lower case, without its ``sha256:``; null for none. */
export function normDigest(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim().toLowerCase()
  return text.startsWith('sha256:') ? text.slice(7) : text
}

/** The library's digest of a bundle's analytical content (StreamCurves' content_digest): ``sha256:`` over
 * the canonical JSON (sorted keys, compact, UTF-8) of its metrics with their inlined curves and the
 * region's code. The region's outline, the library block, the status and every other statement are left
 * out, so a change of status or an identical publish gives the same digest. */
export function analyticalDigest(bundle: Obj | null): string {
  const b = bundle ?? {}
  const lib = isObj(b.library) ? b.library : {}
  const region = truthy(b.region) ? b.region : truthy(lib.region) ? lib.region : {}
  let code = ''
  if (isObj(region) && region.code !== null && region.code !== undefined) {
    const c = region.code
    // str(code): True and False, an int, a float's repr, the text itself
    code = typeof c === 'boolean' ? (c ? 'True' : 'False')
      : typeof c === 'number' ? (isMarkedFloat(region, 'code') || !Number.isInteger(c) ? pyFloat(c) : String(c)) : String(c)
  }
  const content = { metricsByFunction: truthy(b.metricsByFunction) ? b.metricsByFunction : [], regionCode: code }
  return 'sha256:' + sha256Hex(pyDumps(content, CANON))
}

/** A whole number a file gives a version as (2, 2.0 or "2"), or null. */
function versionNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v
  if (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) return Number(v.trim())
  return null
}

const clip = (s: unknown, n = 90): string => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return [...t].length > n ? [...t].slice(0, n - 1).join('') + '…' : t
}

/** What a saved value reads as, for one that cannot be used. */
export function savedText(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(clip(v, 40))
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return isObj(v) ? 'an object' : Array.isArray(v) ? 'a list' : String(v)
}

/** What a bundle calls itself. */
export interface Named {
  /** its assessment id ("" when it gives none) */
  id: string
  /** the version it names: its library block's, else its stamp; null when it names none */
  version: number | null
  /** the name a person reads */
  name: string
  /** the publisher's digest it states (normalized), or null */
  stated: string | null
  /** where it names itself in two ways that do not agree */
  clashes: string[]
}

export function namedOf(bundle: Obj | null): Named {
  const b = bundle ?? {}
  const lib = isObj(b.library) ? b.library : {}
  const id = typeof b.assessmentId === 'string' ? b.assessmentId : ''
  const clashes: string[] = []
  const inLib = lib.version === null || lib.version === undefined ? null : versionNumber(lib.version)
  const stamp = b.version === null || b.version === undefined ? null : versionNumber(b.version)
  if (inLib !== null && stamp !== null && inLib !== stamp) clashes.push(`version ${inLib} and version ${stamp}`)
  // its ref ("id@vN") names it a third time, and is all that names a version where the other two do not
  const ref = typeof b.assessmentRef === 'string' && b.assessmentRef ? b.assessmentRef : null
  const inRef = ref === null ? null : /^(.*)@v(\d+)$/.exec(ref)
  const refVersion = inRef && inRef[1] === id ? Number(inRef[2]) : null
  const version = inLib ?? stamp ?? refVersion
  if (ref !== null && (refVersion === null || refVersion !== version)) {
    clashes.push(`${clip(id, 60) || 'no id'}${version !== null ? `, version ${version}` : ''} and ${clip(ref, 60)}`)
  }
  if (lib.libraryId && lib.libraryId !== id) clashes.push(`${clip(id, 60) || 'no id'} and ${typeof lib.libraryId === 'string' ? clip(lib.libraryId, 60) : savedText(lib.libraryId)}`)
  // session.bundle_digest's places: the bundle, then its library block
  const digests = [b, lib].flatMap((src) => ['contentDigest', 'digest', 'fingerprint'].map((k) => normDigest(src[k]))).filter((d): d is string => d !== null)
  if (new Set(digests).size > 1) clashes.push('two digests')
  return { id, version, name: clip(b.assessmentName || id || 'the assessment'), stated: digests[0] ?? null, clashes }
}

/** The status a bundle itself states (one DEEP runs), or null when it states none. */
export function statedStatus(bundle: Obj | null): string | null {
  const b = bundle ?? {}
  const lib = isObj(b.library) ? b.library : {}
  for (const src of [b, lib]) {
    for (const key of ['lifecycle', 'status']) {
      const v = src[key]
      if (v) {
        const s = String(v).trim().toLowerCase()
        if (LIFECYCLES.includes(s)) return s
      }
    }
  }
  return null
}

/** At most this many problems, entries or names are given one by one. */
const NAMED = 4

function listed(parts: string[]): string {
  if (parts.length > NAMED) return `${parts.slice(0, NAMED).join(', ')} and ${parts.length - NAMED} more`
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join('')
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Why DEEP cannot score a bundle (assessments.validate_bundle's checks, and the kinds scoring reads),
 * each completing "The assessment in this file cannot be scored: it ...". None for one it can. */
export function bundleProblems(bundle: Obj | null): string[] {
  const b = bundle ?? {}
  const out: string[] = []
  if (typeof b.assessmentId !== 'string' || !b.assessmentId) out.push('names no assessment')
  // a version is a whole number, and a digest text, where one is given
  const lib = isObj(b.library) ? b.library : {}
  if ([b, lib].some((src) => ['contentDigest', 'digest', 'fingerprint'].some((k) => src[k] && typeof src[k] !== 'string'))) out.push('states a digest that is no digest')
  for (const v of [lib.version, b.version]) {
    if (v !== null && v !== undefined && versionNumber(v) === null && !out.includes('names a version that is not a whole number')) {
      out.push('names a version that is not a whole number')
    }
  }
  const mbf = b.metricsByFunction
  if (!Array.isArray(mbf) || !mbf.length) {
    out.push('holds no metrics')
    return out
  }
  const add = (p: string) => { if (!out.includes(p)) out.push(p) }
  const seen = new Set<string>()
  for (const fn of mbf) {
    if (!isObj(fn)) {
      add('lists a function that is not one')
      continue
    }
    if (typeof fn.functionId !== 'string' || !FUNCTIONS_BY_ID.has(fn.functionId)) add(`scores a function DEEP does not have (${savedText(fn.functionId)})`)
    else if (seen.has(fn.functionId)) add(`lists a function twice (${FUNCTIONS_BY_ID.get(fn.functionId)?.name ?? fn.functionId})`)
    else seen.add(fn.functionId)
    if (fn.metrics === null || fn.metrics === undefined) continue
    if (!Array.isArray(fn.metrics)) {
      add('lists metrics that are not a list')
      continue
    }
    for (const m of fn.metrics) {
      if (!isObj(m) || typeof m.metricId !== 'string' || !m.metricId) {
        add('holds a metric with no id')
        continue
      }
      const name = clip(m.metricName || m.metricId, 60)
      const sets: unknown[] = []
      if (m.curve !== null && m.curve !== undefined && !isObj(m.curve)) add(`holds a curve of ${name} that is not one`)
      else if (truthy((m.curve ?? {}).points)) sets.push(m.curve.points)
      if (m.curveLayers !== null && m.curveLayers !== undefined && !Array.isArray(m.curveLayers)) add(`holds curve sets of ${name} that are not a list`)
      for (const layer of Array.isArray(m.curveLayers) ? m.curveLayers : []) {
        // (a metric with curve sets is scored on one of them: each has to be a curve)
        if (!isObj(layer)) add(`holds a curve set of ${name} that is not one`)
        else if (truthy(layer.points)) sets.push(layer.points)
        else add(`gives ${name} a curve set with no curve`)
      }
      if (!sets.length) {
        add(`gives ${name} no reference curve`)
        continue
      }
      for (const pts of sets) {
        const ok = Array.isArray(pts) && pts.every((p) => isObj(p)
          && (p.x === null || p.x === undefined || isNumber(p.x))
          && isNumber(p.y) && p.y >= 0.0 && p.y <= 1.0)
        if (!ok) add(`gives ${name} a curve whose points are not numbers, or whose index leaves 0 to 1`)
        // (a point with no place on the curve's axis is no point of it: scoring passes it over)
        else if (!(pts as Obj[]).some((p) => isNumber(p.x))) add(`gives ${name} a curve with no point on its axis`)
      }
    }
  }
  return out
}

/** What the library says about the assessment a file names (app/deepAssess.ts listedVersions, loadRef). */
export interface LibraryFacts {
  /** the catalog was read; false while the library cannot be reached */
  read: boolean
  /** every version it lists for the assessment the file names, offered in DEEP or not */
  versions: ListedVersion[]
  /** the published bundle of the version the file's content is (``contentVersion``), else of the version
   * it names (``copyVersion``), as DEEP loads it, when DEEP offers that version and its bundle could be
   * read; else null */
  published: Obj | null
}

/** A value with its keys in one order and its numbers by their value (1 and 1.0 the same), as text: what
 * two copies of a bundle are when a program has rewritten one of them without changing anything. */
function byValue(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm)
    if (isObj(x)) return Object.fromEntries(Object.keys(x).sort().map((k) => [k, norm(x[k])]))
    return x
  }
  return JSON.stringify(norm(v))
}

/** The version whose published copy Open asks for: the one the file's content is, else the one it names
 * where the library offers it (a file a program rewrote is held to that copy by its values). */
export function copyVersion(bundle: Obj | null, versions: ListedVersion[]): ListedVersion | null {
  const own = contentVersion(bundle, versions)
  if (own) return own.offered ? own : null
  const named = namedOf(bundle)
  const listed = named.version !== null ? versions.find((v) => v.version === named.version) ?? null : null
  return listed && listed.offered ? listed : null
}

/** The listed version whose content a bundle holds: the one it names when that one's digest is its
 * content's; for a bundle that names no version, the newest one DEEP offers with that content, else the
 * newest listed. Null when the version it names holds other content, or none listed holds this content. */
export function contentVersion(bundle: Obj | null, versions: ListedVersion[]): ListedVersion | null {
  const named = namedOf(bundle)
  const computed = normDigest(analyticalDigest(bundle))
  const same = versions.filter((v) => v.digest !== null && v.digest === computed)
  if (named.version !== null) return same.find((v) => v.version === named.version) ?? null
  const newest = (vs: ListedVersion[]) => (vs.length ? vs.reduce((a, b) => (b.version > a.version ? b : a)) : null)
  return newest(same.filter((v) => v.offered)) ?? newest(same)
}

/** How the file's assessment stands with the library. */
export type Standing =
  /** the file carries no assessment */
  | 'none'
  /** its content is a version DEEP offers */
  | 'published'
  /** its content is a version the library lists and DEEP no longer offers */
  | 'withdrawn'
  /** the library publishes no such assessment or version: the file's own */
  | 'own'
  /** the library could not be reached */
  | 'unchecked'

export interface DeepOpened {
  /** why Open does not open the file, as lines for its dialog; null for a file it opens */
  stop: string[] | null
  standing: Standing
  /** the assessment as Open hands it on: the file's own object when nothing of it was put right */
  assessment: Obj
  /** the "id@vN" it is, for Basin's Change; null without an assessment */
  ref: string | null
  /** the file's scenarios as the worksheet takes them: the reader's own when nothing was left out */
  scenarios: Obj | null
  /** the lines Open shows (none for a file read whole) */
  notes: string[]
}

/** The statements of a bundle outside its curves, as a person would call them. */
const PARTS: Record<string, string> = {
  assessmentName: 'its name', functionCoverage: 'its statement of its coverage', insufficientReferenceSupport: 'the metrics it does not score',
  referenceTier: 'its reference tier', referenceMethod: 'its reference method', predictorSource: 'its predictor source',
  scoringContract: 'its scoring contract', sourceCitation: 'its source', applicability: 'where it applies', region: 'its region',
  library: 'its library record', stateCode: 'its state', stateName: 'its state', contentDigest: 'its digest',
}
/** What the library stamps on a bundle as DEEP loads it: not statements of the bundle's own. */
const STAMPS = ['version', 'lifecycle', 'assessmentRef']

/** Where two copies of a bundle differ outside their stamps (none when they are the same). */
function differingParts(mine: Obj, published: Obj): string[] {
  const keys = [...new Set([...Object.keys(mine), ...Object.keys(published)])].filter((k) => !STAMPS.includes(k))
  const out: string[] = []
  for (const k of keys) {
    if (pyDumps(mine[k] ?? null, CANON) === pyDumps(published[k] ?? null, CANON)) continue
    const words = k === 'metricsByFunction' ? 'its metrics' : PARTS[k] ?? 'other entries'
    if (!out.includes(words)) out.push(words)
  }
  return out
}

/** Why a bundle's own statement of its coverage does not match its metrics, or null (also for none):
 * the functions it covers and their count, and an exclusion documented for each function it says it
 * documents, each of them a function it leaves out. */
export function coverageClash(bundle: Obj): string | null {
  const d = bundle.functionCoverage
  if (!isObj(d) || !d.total) return null                 // not declared, as coverageOf reads it
  const scored = new Set((bundle.metricsByFunction as Obj[]).filter((fn) => isObj(fn) && Array.isArray(fn.metrics) && fn.metrics.length).map((fn) => fn.functionId))
  const actual = scored.size
  const total = Math.trunc(Number(d.total))
  const covered = Math.trunc(Number(d.covered || actual))
  if (total !== FUNCTIONS.length || covered !== actual) {
    return `it states ${Number.isNaN(covered) ? savedText(d.covered) : covered} of ${Number.isNaN(total) ? savedText(d.total) : total}, `
      + `and its metrics cover ${actual} of ${FUNCTIONS.length}`
  }
  const excluded = Math.trunc(Number(d.excluded || 0))
  const listed = Array.isArray(d.exclusions) ? d.exclusions : []
  const documented = new Set(listed.filter((e: unknown) => isObj(e) && typeof e.functionId === 'string' && FUNCTIONS_BY_ID.has(e.functionId) && !scored.has(e.functionId))
    .map((e: Obj) => e.functionId))
  if (excluded !== documented.size || listed.length !== documented.size) {
    return `it states ${Number.isNaN(excluded) ? savedText(d.excluded) : excluded} documented exclusion${excluded === 1 ? '' : 's'}, and documents `
      + `${documented.size} of the ${total - covered} function${total - covered === 1 ? '' : 's'} it leaves out`
  }
  return null
}

/** A value as text that is a number and nothing else ("12.5", " 3e2 "). */
const NUMBER_TEXT = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/

interface Settled { block: Obj | null, changed: boolean, lines: string[] }

/** The values of the scenarios the reader took, held to what DEEP writes for the assessment's metrics. */
function settleValues(scenarios: Obj | null, assessment: Obj): Settled {
  const sset = scenarioSet(scenarios)
  const block = pyClone(scenarios) as Obj | null
  const names = new Map(sset.items.map((s) => [s.id, s.name]))
  const items: unknown[] = isObj(block) && Array.isArray(block.items) ? block.items : []
  const metrics = new Map<string, Obj>()
  for (const fn of assessment.metricsByFunction ?? []) for (const m of fn?.metrics ?? []) if (!metrics.has(m.metricId)) metrics.set(m.metricId, m)
  const noNumber: string[] = []
  let again = 0
  const asText: string[] = []
  const sets: string[] = []
  const foreign: string[] = []
  const notRecords: string[] = []
  const notes: string[] = []
  const photosUnread: string[] = []
  const photosOutside: string[] = []
  const unread: string[] = []
  const marks: string[] = []
  let outside = 0
  let changed = false
  // only the entries the reader took: the worksheet never sees the others
  for (const i of scenarioFacts(block, sset.items, sset.active).read) {
    const item = items[i] as Obj
    const state = item.state
    const scenario = names.get(String(item.id || '')) ?? 'a scenario'
    // DEEP writes each scenario's values as an object keyed by metric, in its state: anything else in
    // their place is no values at all, and the worksheet would show the scenario empty with nothing said
    if (!isObj(state) || (state.measured_values !== undefined && !isObj(state.measured_values))) {
      unread.push(scenario)
      item.state = { measured_values: {} }
      changed = true
      continue
    }
    const mv = state.measured_values
    if (mv === undefined) continue
    for (const [mid, rec] of Object.entries(mv)) {
      const m = metrics.get(mid)
      if (!m) {
        foreign.push(`${clip(mid, 50)} in ${scenario}`)
        delete mv[mid]
        changed = true
        continue
      }
      const where = `${clip(m.metricName || mid, 60)} in ${scenario}`
      if (!isObj(rec)) {
        if (rec !== null && rec !== undefined) notRecords.push(where)
        delete mv[mid]
        changed = true
        continue
      }
      const v = rec.value
      if (v !== null && v !== undefined && v !== '' && !isNumber(v)) {
        if (typeof v === 'string' && NUMBER_TEXT.test(v) && Number.isFinite(Number(v))) {
          asText.push(`${savedText(v)} for ${where}`)
          pySet(rec, 'value', Number(v), true)
        } else {
          noNumber.push(`${savedText(v)} for ${where}`)
          pySet(rec, 'value', null)
          // (a desktop value with nothing in it is computed again once the file is open)
          if (rec.origin === 'desktop' && !rec.na) again += 1
        }
        changed = true
      }
      if (rec.na !== null && rec.na !== undefined && typeof rec.na !== 'boolean') {
        // DEEP writes true or false. Anything else read as a mark by whether it is empty ("false" as not applicable)
        marks.push(`${savedText(rec.na)} for ${where}`)
        delete rec.na
        changed = true
      }
      const st = rec.stratum
      if (st !== null && st !== undefined && st !== '') {
        const have = curveStrata(m)
        if (have.length > 1 && !have.includes(String(st))) {
          sets.push(`${savedText(st)} for ${where}`)
          delete rec.stratum
          delete rec.stratumAuto
          changed = true
        }
      }
      if (rec.note !== null && rec.note !== undefined && typeof rec.note !== 'string') {
        notes.push(where)
        delete rec.note
        changed = true
      }
      if (rec.photos !== null && rec.photos !== undefined) {
        if (!Array.isArray(rec.photos)) {
          photosUnread.push(where)
          delete rec.photos
          changed = true
        } else {
          const saved: unknown[] = rec.photos
          // an entry that is no record cannot be drawn or removed: it goes
          const records = saved.filter(isObj)
          const n = saved.length - records.length + records.filter((p) => !isEmbeddedImage(p.uri)).length
          if (records.length !== saved.length) {
            rec.photos = records
            changed = true
          }
          if (n) photosOutside.push(where)
          outside += n
        }
      }
    }
  }
  const lines: string[] = []
  if (unread.length) {
    const n = unread.length
    lines.push(`The values of ${listed(unread)} could not be read, so ${n === 1 ? 'it is' : 'they are'} shown with nothing entered. `
      + `Saving writes ${n === 1 ? 'it' : 'them'} so.`)
  }
  if (noNumber.length) {
    const n = noNumber.length
    const redo = !again ? '' : again === n ? ` ${n === 1 ? 'It was a desktop value, and is' : 'They were desktop values, and are'} computed again.`
      : ` ${again === 1 ? 'The desktop value among them is' : `The ${again} desktop values among them are`} computed again.`
    lines.push(`Open left ${n === 1 ? 'a value' : `${n} values`} blank. DEEP scores a number, and the file holds ${listed(noNumber)}.${redo}`)
  }
  if (asText.length) {
    const n = asText.length
    lines.push(`${n === 1 ? 'A value was' : `${n} values were`} written as text and ${n === 1 ? 'is' : 'are'} read as `
      + `${n === 1 ? 'a number' : 'numbers'} (${listed(asText)}). Saving writes ${n === 1 ? 'it as one' : 'them as numbers'}.`)
  }
  if (marks.length) {
    const n = marks.length
    lines.push(`${n === 1 ? 'A metric is' : `${n} metrics are`} marked not applicable by something that is neither true nor false (${listed(marks)}). `
      + `DEEP takes ${n === 1 ? 'it' : 'each'} as applicable.`)
  }
  if (sets.length) {
    const n = sets.length
    lines.push(`${n === 1 ? 'A metric names' : `${n} metrics name`} a curve set ${n === 1 ? 'it does' : 'they do'} not have (${listed(sets)}). `
      + `${n === 1 ? 'It is' : 'Each is'} scored on the curve set DEEP chooses for the reach.`)
  }
  if (foreign.length) {
    const n = foreign.length
    lines.push(`Open left out ${n === 1 ? 'an entry for a metric' : `${n} entries for metrics`} this assessment does not have (${listed(foreign)}).`)
  }
  if (notRecords.length) {
    const n = notRecords.length
    lines.push(`Open left out ${n === 1 ? 'an entry that is not a value record' : `${n} entries that are not value records`} (${listed(notRecords)}).`)
  }
  if (notes.length) {
    const n = notes.length
    lines.push(`${n === 1 ? 'A note is' : `${n} notes are`} not text, and ${n === 1 ? 'is' : 'are'} left out (${listed(notes)}).`)
  }
  if (photosUnread.length) {
    const n = photosUnread.length
    lines.push(`The photos of ${n === 1 ? 'a metric' : `${n} metrics`} could not be read, and are left out (${listed(photosUnread)}).`)
  }
  if (photosOutside.length) {
    lines.push(`${outside === 1 ? 'A photo is' : `${outside} photos are`} not shown, because ${outside === 1 ? 'it is' : 'they are'} `
      + `not saved in the file as ${outside === 1 ? 'an image' : 'images'} (${listed(photosOutside)}).`)
  }
  return { block, changed, lines }
}

/** A file DEEP's reader took, ready for the worksheet, or the reason it is not opened: ``text`` is the
 * file's text, ``loaded`` what ``load`` handed back, ``library`` what the library says of the assessment
 * the file names. */
export function deepOpened(text: string, loaded: Loaded, library: LibraryFacts): DeepOpened {
  const bundle = loaded.assessment
  const scenarioLines = (() => {
    try {
      return scenarioNotes(text, loaded.scenarios)
    } catch {
      return []
    }
  })()
  if (!Object.keys(bundle).length) {
    // values with no assessment to score them against. The page would show none of them, and Basin, taking
    // the assessment that covers the site, starts its scenarios and values empty: they go here, and that is said
    const sset = scenarioSet(loaded.scenarios)
    const entered = sset.items.some((s) => {
      const mv = isObj(s.state) ? s.state.measured_values : s.state
      return isObj(mv) ? Object.keys(mv).length > 0 : mv !== null && mv !== undefined
    })
    if (!entered && sset.items.length < 2 && !sset.items[0].description) {
      return { stop: null, standing: 'none', assessment: bundle, ref: null, scenarios: loaded.scenarios, notes: scenarioLines }
    }
    return { stop: null, standing: 'none', assessment: bundle, ref: null, scenarios: null,
      notes: ['The file holds no assessment to score its values against, so its scenarios and their values are left out. Saving writes the file without them.'] }
  }
  const stopped = (...lines: string[]): DeepOpened => ({ stop: lines, standing: 'own', assessment: bundle, ref: null, scenarios: loaded.scenarios, notes: [] })

  const problems = bundleProblems(bundle)
  if (problems.length) {
    const more = problems.length > NAMED ? `, and ${problems.length - NAMED} more of the kind` : ''
    return stopped(`The assessment in this file cannot be scored: it ${problems.slice(0, NAMED).join('; it ')}${more}.`)
  }
  const named = namedOf(bundle)
  const label = named.version !== null ? `${named.name}, version ${named.version}` : named.name
  if (named.clashes.length) {
    return stopped(`The file names its assessment in more than one way (${named.clashes.join('; ')}), so DEEP cannot tell which one it holds.`)
  }
  let computed = normDigest(analyticalDigest(bundle))!
  // A file another program wrote out again can hold every value unchanged and write its numbers another
  // way (1.0 as 1), which changes the digest's text and nothing else. Where the published copy of the
  // version it names is at hand, and the file's metrics, curves and region code are that copy's value
  // for value, the file holds the published assessment: the copy stands in for the file's, and that is said
  let rewritten = false
  const copy = library.read ? library.published : null
  if (copy && named.version !== null && versionNumber(copy.version) === named.version && copy.assessmentId === named.id) {
    const copyDigest = normDigest(analyticalDigest(copy))
    if (copyDigest !== computed && byValue(copy.metricsByFunction) === byValue(bundle.metricsByFunction)
      && byValue((copy.region ?? {}).code ?? null) === byValue(((isObj(bundle.region) ? bundle.region : {}) as Obj).code ?? null)) {
      rewritten = true
      computed = copyDigest!
    }
  }
  if (!rewritten && named.stated !== null && named.stated !== computed) {
    return stopped(`The assessment in this file (${label}) is not the one its digest names: its metrics or reference curves were changed after `
      + 'the digest was written.', 'DEEP scores only an assessment whose content it can account for.')
  }
  // the file's own record of the assessment its values were entered for: all that ties the values to an
  // assessment. A file of the shared format always has one (the tools write it on every Save); a file
  // from before the record was kept has none, and the reader makes one for it that states nothing
  const notes: string[] = []
  let shared = true
  try {
    const raw = parseJson(text)
    shared = isObj(raw) && 'format' in raw
  } catch {
    // the reader took the file, so it parses
  }
  const prov = loaded.provenance
  const recorded = Object.keys(prov).length > 0 && (shared || prov.migratedFrom === undefined)
  if (shared && !(recorded && typeof prov.assessmentId === 'string' && prov.assessmentId)) {
    return stopped(`The file holds no record of the assessment its values were entered for (the assessment it holds is ${label}). `
      + 'DEEP writes that record into every file it saves, so it cannot tell whether this is that assessment.',
    'DEEP scores a file only against the assessment its values were entered for.')
  }
  if (!recorded) {
    notes.push('This file is from before DEEP kept a record of the assessment its values were entered for, so DEEP cannot tell whether the '
      + `assessment it holds (${label}) is that one. Saving writes the record from now on.`)
  }
  if (recorded) {
    const hasVersion = prov.version !== null && prov.version !== undefined
    const recVersion = hasVersion ? versionNumber(prov.version) : null
    if ((prov.assessmentId && typeof prov.assessmentId !== 'string') || (hasVersion && recVersion === null)
      || (prov.contentDigest && typeof prov.contentDigest !== 'string')) {
      return stopped("The file's record of its assessment cannot be read, so DEEP cannot tell which assessment its values were entered for.",
        'DEEP scores a file only against the assessment its values were entered for.')
    }
    const recId: string = prov.assessmentId || ''
    if ((recId && recId !== named.id) || (hasVersion && recVersion !== named.version)) {
      const rec = `${clip(recId || named.id, 60)}${hasVersion ? `, version ${recVersion}` : ''}`
      return stopped(`The file's record says its values were scored against ${rec}, and the assessment it holds is `
        + `${clip(named.id, 60)}${named.version !== null ? `, version ${named.version}` : ''}.`,
      'DEEP scores a file only against the assessment its values were entered for.')
    }
    const recDigest = normDigest(prov.contentDigest)
    // a bundle that states no digest is recorded by the digest of the whole of it (session.bundle_digest)
    const expected = named.stated ?? normDigest(contentDigest(bundle))
    if (recDigest !== null && recDigest !== expected) {
      return stopped(`The file's record of its assessment (${label}) gives another digest than the assessment the file holds, so one of the two `
        + 'was changed after the file was saved.', 'DEEP scores a file only against the assessment its values were entered for.')
    }
  }

  let assessment: Obj = bundle
  let standing: Standing
  let ref: string | null = named.version !== null ? `${named.id}@v${named.version}` : named.id || null
  /** The file's bundle reading with the status ``status`` (a copy only where it reads with another). */
  const withStatus = (b: Obj, status: string): Obj => {
    if (lifecycleStatus(b) === status) return b
    const out = pyCopy(b)
    out.lifecycle = status
    return out
  }
  /** What the file itself calls its assessment, where that is more than a Draft. */
  const called = (): string => {
    const claimed = statedStatus(bundle)
    return claimed && claimed !== 'draft' ? ` (the file calls it ${statusLabel(claimed)})` : ''
  }
  if (!library.read) {
    // Preliminary and Final are the library's words: with nothing to check the file against, it is a Draft
    standing = 'unchecked'
    assessment = withStatus(bundle, 'draft')
    notes.push(`The library could not be reached, so the assessment in this file (${label}) was not checked against the published one. `
      + `It is scored on the reference curves the file holds, and shown as a Draft until it can be checked${called()}.`)
  } else {
    const same = library.versions.filter((v) => v.digest !== null && v.digest === computed)
    const listedNamed = named.version !== null ? library.versions.find((v) => v.version === named.version) ?? null : null
    if (listedNamed && listedNamed.digest !== null && listedNamed.digest !== computed) {
      const other = same.length ? ` They are those of version ${same[same.length - 1].version}.` : ''
      return stopped(`The file names ${label}, and its metrics or reference curves are not the ones the library published as that version.${other}`,
        'DEEP scores only an assessment whose content it can account for.')
    }
    if (named.version !== null && !listedNamed && same.length) {
      return stopped(`The file names version ${named.version} of ${named.name}, which the library does not list, and its metrics and reference `
        + `curves are those of the published version ${same[same.length - 1].version}.`, 'DEEP scores only an assessment whose content it can account for.')
    }
    // (a file a program rewrote is the version it names, by its values)
    const version = rewritten ? listedNamed : contentVersion(bundle, library.versions)
    if (listedNamed && listedNamed.digest === null) {
      // listed, with nothing to hold the file's copy against: like a copy that could not be checked
      standing = listedNamed.offered ? 'published' : 'withdrawn'
      assessment = withStatus(bundle, 'draft')
      notes.push(`The library lists ${label} without a digest, so the file's copy of it could not be checked. `
        + `It is scored on the reference curves the file holds, and shown as a Draft until it can be checked${called()}.`)
    } else if (version) {
      ref = `${named.id}@v${version.version}`
      standing = version.offered ? 'published' : 'withdrawn'
      const adopted = named.version === null
      // the library's status as of today. Under a word DEEP does not run (Retired, Revised, Under review) the
      // version is neither Preliminary nor Final today, whatever it was and whatever the file says: a Draft
      const runs = LIFECYCLES.includes(version.status)
      const status = runs ? version.status : 'draft'
      // (the name the library gives it, where its copy is at hand: the file's own may be what differs)
      const name = library.published ? clip(library.published.assessmentName || named.name) : named.name
      if (rewritten) {
        assessment = library.published!
        notes.push(`Another program wrote this file out again: its numbers are written another way, and its metrics and reference curves are `
          + `still those of ${name}, version ${version.version}, value for value. The published copy is shown, and saving writes it.`)
      } else if (library.published) {
        const parts = differingParts(bundle, library.published)
        const stamped = STAMPS.filter((k) => k !== 'lifecycle').every((k) => pyDumps(bundle[k] ?? null, CANON) === pyDumps(library.published![k] ?? null, CANON))
        if (parts.length || !stamped) assessment = library.published
        else assessment = withStatus(bundle, status)
        if (parts.length && !adopted) {
          notes.push(`The file's copy of ${name}, version ${version.version}, differs from the published one outside its reference curves `
            + `(${listed(parts)}). The published copy is shown, and saving writes it.`)
        }
      } else {
        assessment = withStatus(bundle, status)
      }
      if (adopted) {
        notes.push(`The file does not say which version of ${name} it holds. Its metrics and reference curves are those of the published `
          + `version ${version.version}, so it is shown as that version, and saving writes it as that.`)
      }
      // with no published copy at hand, only the curves were held to the library (by their digest): the
      // rest of what the file states of the assessment, its name and its statements, is the file's word
      const rest = library.published ? '' : ' What else the file states of the assessment is the file\'s own, and was not checked.'
      if (!version.offered) {
        const word = runs ? '' : ` (it lists it as ${statusLabel(version.status)})`
        const shown = runs ? '' : ` It is shown as a Draft${called()}.`
        notes.push(`The library no longer offers version ${version.version} of ${name} in DEEP${word}. The file's metrics and reference curves `
          + `are the published ones.${shown}${rest}`)
      } else if (!library.published) {
        notes.push(`The published copy of ${name}, version ${version.version}, could not be read, so only the file's metrics and reference curves `
          + `were checked against it.${rest}`)
      }
    } else {
      standing = 'own'
      assessment = withStatus(bundle, 'draft')
      notes.push(`The assessment in this file (${label}) is not one the library publishes, so its reference curves could not be checked. `
        + `It is scored on the curves the file holds and shown as a Draft${called()}, and saving writes it as one.`)
    }
  }
  // a copy the library did not vouch for whole: its own statement of its coverage is held to its metrics
  if (assessment !== library.published) {
    const clash = coverageClash(assessment)
    if (clash) {
      if (assessment === bundle) assessment = pyCopy(bundle)
      delete assessment.functionCoverage
      notes.push(`The assessment's own statement of its coverage does not match its metrics (${clash}). The count from its metrics is shown.`)
    }
  }

  const settled = settleValues(loaded.scenarios, assessment)
  notes.push(...settled.lines, ...scenarioLines)
  return { stop: null, standing, assessment, ref, scenarios: settled.changed ? settled.block : loaded.scenarios, notes }
}
