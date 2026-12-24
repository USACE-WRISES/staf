// What EASI's Open says of a file, and what it leaves out of a file's entries.
//
// EASI's reader (session/easi.ts load, as easi/session.py) shows a saved screening as it was saved: each
// scenario is scored again from the stored report (tools/easi/state.ts scoredFor), with no new screening.
// What it would pass on without a word is settled here, between the reader and the worksheet:
//
// * the scoring method the file names for its screening is held against this EASI's. Another method, no
//   method, or the same method version with another package is said, with what is the file's (the
//   screening's ratings and the score each gives) and what this EASI works out from them (the index and
//   its sub-indices);
// * the numbers the file was saved with are held against the ones this EASI works out from the file's
//   own ratings, and a difference is said. Under this EASI's method every total the file holds for its
//   screening is held so, and the report handed on then carries what the ratings give, so Save writes a
//   file that opens with nothing more to say;
// * the screening's rows are held to what EASI writes: one row a metric, a rating that is Good, Fair or
//   Poor, the score that rating gives, text where EASI writes text. A row of one of this EASI's metrics
//   is named as this EASI names it and filed under this EASI's function, whatever method the screening
//   ran under: the worksheet lists the functions so, and the coverage is counted by them. What is not is
//   put right or left out, and named;
// * every metric is counted. One the screening has no row for is given a row with no rating, as a
//   screening writes for a metric it could not rate, and a row marked as left out of the count (which no
//   screening on this page writes) is counted with the rest: the count and the coverage never read as
//   more complete than the ratings are, under any method;
// * what cannot be held to anything stays the file's: a rating, an evidence text, a row's criteria text
//   or a cross-section record changed consistently in the file is taken as the file has it. Open shows a
//   saved screening, it does not screen the site again;
// * each scenario's entries are held the same way, one at a time: a rating changed by hand, an
//   observation, a metric's cross-section record (which needs a cross-section in the screening to have
//   come from). One entry that cannot be used is left out and named, and the rest of the scenario stays.
//
// With the scenarios the reader left out (opened.ts), these are the lines Open shows once. A file EASI
// wrote under this method has none, and its entries reach the worksheet untouched. Only the scenarios the
// reader took are looked at. The scoring itself is passed in, since EASI's method is read from the
// library when the tool starts: nothing here reads the page or needs the method loaded.
import { parseJson, pyClone } from '../app/pyjson'
import { fileMethodText } from '../tools/easi/identity'
import type { Loaded } from './easi'
import { scenarioSet } from './file'
import { scenarioFacts, scenarioNotes } from './opened'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const has = (v: unknown): boolean => v !== null && v !== undefined
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Whether two saved values are the same: nothing and nothing, a list item for item, an object key for
 * key in any order, anything else itself. */
function alike(a: unknown, b: unknown): boolean {
  if (a === b || (!has(a) && !has(b))) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => alike(x, b[i]))
  }
  if (!isObj(a) || !isObj(b)) return false
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) if (!alike(a[key], b[key])) return false
  return true
}

/** The ratings EASI writes. */
export const RATINGS = ['Good', 'Fair', 'Poor']
const isRating = (v: unknown): v is string => typeof v === 'string' && RATINGS.includes(v)

/** A metric of this EASI's method, with the function it is filed under. */
export interface EasiMetric { metricId: string, name: string, functionId: string, functionName: string }

/** What the scoring is asked for (the tool's own, session/easi.ts easiScoring, or a stand-in in a test). */
export interface EasiScoring {
  /** this EASI's scoring method (tools/easi/identity.ts scoringMethod) */
  current: Obj
  /** a method in words (identity.ts scoringMethodText) */
  methodText: (method: Obj) => string
  /** one scenario's scored report (tools/easi/state.ts scoredFor); throws on entries it cannot score */
  scoredFor: (report: Obj, state: unknown) => Obj
  /** the index and the function score a rating gives a metric (tools/easi/assess.ts ratingScore); null
   * for a metric this EASI's method does not have */
  ratingScore: (metricId: string, rating: string) => { index: number, functionScore: number } | null
  /** what the method alone says of a metric in a row, whatever the site (assess.ts methodRow): its names
   * and the function it is filed under; null for a metric it does not have */
  methodRow: (metricId: string) => Obj | null
  /** whether a screening's report holds the cross-section a scenario shows (``sel``: the section's
   * number, null for the screening's own; tools/easi/state.ts xsCandidate) */
  hasSection: (report: Obj, sel: number | null) => boolean
  /** this EASI's metrics, in the method's order */
  metrics: EasiMetric[]
  /** the row a screening writes for a metric it has nothing to rate from (assess.ts buildRow) */
  blankRow: (metricId: string) => Obj
  /** the metrics the cross-section card rates (tools/easi/assess.ts rateMetricsFromStages) */
  xsMetrics: string[]
}

/** How the method a file names for its screening stands to this EASI's. */
export type Standing = 'same' | 'another' | 'unnamed' | 'another-package' | 'unknown'

/** ``saved`` is the file's ``toolData.method``, ``current`` this EASI's. ``unknown``: this EASI has no
 * method to hold it against. */
export function methodStanding(saved: Obj | null | undefined, current: Obj | null | undefined): Standing {
  const now = (current ?? {}).method_version
  if (!now) return 'unknown'
  const old = (saved ?? {}).method_version
  if (!old) return 'unnamed'
  if (old !== now) return 'another'
  // the same version: every other part both name must agree
  const a = saved as Obj
  const b = current as Obj
  const pairs: [unknown, unknown][] = [[a.alternative_id, b.alternative_id], [a.criteria_set, b.criteria_set]]
  if (isObj(a.package) && isObj(b.package)) {
    for (const key of ['method_id', 'version', 'package_digest']) pairs.push([a.package[key], b.package[key]])
  }
  return pairs.some(([x, y]) => has(x) && has(y) && x !== y) ? 'another-package' : 'same'
}

// ---------------------------------------------------------------- words

/** A file's own words kept short: they are the file's, and a dialog is no place for a page of them. */
const clip = (s: string, most = 60): string => (s.length > most ? `${s.slice(0, most)}...` : s)

/** What a saved value reads as, for one that cannot be used. */
function savedText(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(clip(v))
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return isObj(v) ? 'an object' : Array.isArray(v) ? 'a list' : 'nothing'
}

/** At most this many entries are named one by one. */
const NAMED = 4
function listed(parts: string[]): string {
  if (parts.length > NAMED) return `${parts.slice(0, NAMED).join(', ')} and ${parts.length - NAMED} more`
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join('')
}
/** A line is said once. */
const add = (list: string[], line: string): void => {
  if (!list.includes(line)) list.push(line)
}
const one = (n: number, single: string, many: string): string => (n === 1 ? single : many)
const them = (n: number): string => one(n, 'it', 'them')

/** A saved number beside this EASI's, each as the worksheet shows it (two places), or in full when the
 * two would then read the same. ``what`` names the number: "index", "physical sub-index". */
function beside(what: string, saved: unknown, mine: unknown): string {
  const a = /^[aeiou]/i.test(what) ? 'an' : 'a'
  let [x, y] = [isNum(saved) ? saved.toFixed(2) : null, isNum(mine) ? mine.toFixed(2) : null]
  if (x !== null && x === y) [x, y] = [String(saved), String(mine)]
  const left = x !== null ? `${a} ${what} of ${x}` : has(saved) ? `${savedText(saved)} for the ${what}` : `no ${what}`
  const right = y === null ? `no ${what}` : x !== null ? y : `${a} ${what} of ${y}`
  return `${left} where this EASI gives ${right}`
}

/** The first number a screening was saved with that is not the one this EASI works out from the same
 * ratings, in words; null when they agree. The numbers are the ones the worksheet and the report show.
 * ``fnName`` names a function by its id. */
export function savedNumbersDiffer(report: Obj, rescored: Obj, fnName: (id: string) => string = (id) => JSON.stringify(id)): string | null {
  const a = report.ecosystemConditionIndex ?? null
  const b = rescored.ecosystemConditionIndex ?? null
  if (a !== b) return beside('index', a, b)
  const sa: Obj = isObj(report.subIndices) ? report.subIndices : {}
  const sb: Obj = isObj(rescored.subIndices) ? rescored.subIndices : {}
  for (const key of Object.keys(sb)) {
    if ((sa[key] ?? null) !== (sb[key] ?? null)) return beside(`${key} sub-index`, sa[key], sb[key])
  }
  const fa: Obj = isObj(report.functionScores) ? report.functionScores : {}
  const fb: Obj = isObj(rescored.functionScores) ? rescored.functionScores : {}
  for (const key of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    if ((fa[key] ?? null) !== (fb[key] ?? null)) {
      const say = (v: unknown) => (isNum(v) ? `a score of ${v}` : has(v) ? `${savedText(v)} as the score` : 'no score')
      return `${say(fa[key])} for ${fnName(key)} where this EASI gives ${say(fb[key])}`
    }
  }
  return null
}

// ---------------------------------------------------------------- what EASI writes

/** A screening row's entries that are text (tools/easi/assess.ts buildRow, annotateAnchors), and what the
 * ones the worksheet shows are called. */
const ROW_TEXT = ['name', 'discipline', 'methodTitle', 'functionId', 'functionName', 'scale', 'confidence', 'generatedValueText', 'valueText',
  'criteria', 'methodKey', 'methodKind', 'basisClass', 'sourceTier', 'evidenceFamily', 'completeness', 'source', 'status', 'note', 'anchor',
  'anchorLabel', 'anchorNote', 'engine', 'engineLabel']
const ROW_TEXT_NAMES: Record<string, string> = { valueText: 'the evidence', generatedValueText: 'the desktop evidence', source: 'the source', note: 'the note' }

/** What a row says of itself that is this EASI's whatever method its screening ran under: how the metric
 * is named and filed. (The method's title and the scale belong to how the rating was reached: under
 * another method they stay the file's.) */
const NAMED_HERE = ['name', 'discipline', 'functionId', 'functionName']

/** What only a scenario makes of a row (assess.ts rescore, applyObservedEvidence, state.ts scoredFor). */
const SCENARIO_MARKS = ['override', 'observed', 'xs-derived']

/** Whether a scoring record (tools/easi/evaluator.ts finish's trace) is one the worksheet and the report
 * can read: its text is text, its rating a rating, its inputs a list of named values. */
function usableTrace(t: unknown): boolean {
  if (!isObj(t)) return false
  for (const key of ['methodKey', 'completeness', 'confidence', 'sourceTier', 'evidenceFamily', 'statement', 'equation']) {
    if (has(t[key]) && typeof t[key] !== 'string') return false
  }
  if (has(t.generatedRating) && !isRating(t.generatedRating)) return false
  if (has(t.context) && !isObj(t.context)) return false
  return !has(t.inputs) || (Array.isArray(t.inputs) && t.inputs.every((x: unknown) => isObj(x) && typeof x.key === 'string'))
}

/** What a scenario's state holds (tools/easi/state.ts ScoreState). */
const STATE_KEYS = ['overrides', 'observed', 'geomOwned', 'geomText', 'geomScoring', 'geomReason', 'xsSel', 'xsHeights']
/** The parts that are objects or lists, as state.ts normalized takes them. */
const KINDS: Record<string, ['object' | 'array', string]> = {
  overrides: ['object', 'ratings changed by hand'], observed: ['object', 'observations'],
  geomOwned: ['array', 'cross-section record'], geomText: ['object', 'cross-section record'], geomScoring: ['object', 'cross-section record'],
}
const ofKind = (v: unknown, kind: string): boolean => (kind === 'object' ? isObj(v) : Array.isArray(v))
/** Everything of a scenario that comes of its cross-section. */
const GEOM = ['geomOwned', 'geomText', 'geomScoring', 'geomReason', 'xsSel', 'xsHeights']

/** The two metrics that take an observation (tools/easi/adapters.ts BANK_EROSION_ID, CHANNEL_EVOL_ID) and
 * the entries each takes (tools/easi/markup.ts OBSERVED_INPUTS), in words. */
export const BANK_EROSION_ID = 'channel-and-floodplain-dynamics-bank-erosion-and-armoring-condition'
export const CHANNEL_EVOL_ID = 'channel-evolution-channel-evolution-stage-and-trends'
const OBSERVED: Record<string, Record<string, string>> = {
  [BANK_EROSION_ID]: { erodingBankPct: 'the eroding bank percentage', armoredBankPct: 'the armored bank percentage' },
  [CHANNEL_EVOL_ID]: { stageClass: 'the observed channel class', indicators: 'the observed indicators' },
}
/** An observed entry as the worksheet takes one (markup.ts observedValue): a percentage from 0 to 100, a
 * class that is a rating, indicators in words. */
function usableObservation(key: string, v: unknown): boolean {
  if (key === 'stageClass') return isRating(v)
  if (key === 'indicators') return typeof v === 'string' && v.trim() !== ''
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100
}

/** The report's parts that are not its roll-up: the rows, and what the screening gathered. */
const NOT_ROLLUP = new Set(['metricRows', 'crossSection', 'basin', 'strata'])

export interface Opened {
  /** the file's scenarios as the worksheet takes them: the reader's own when nothing was left out */
  scenarios: Obj | null
  /** the screening's report as the worksheet takes it: the file's own unless something in it was put
   * right (null with no screening) */
  report: Obj | null
  /** the lines Open shows (none for a file read whole, under this EASI's method) */
  notes: string[]
  /** how the method the file names for its screening stands to this EASI's (``same`` with no screening) */
  standing: Standing
}

/** A file EASI's reader took, ready for the worksheet: ``text`` is the file's text, ``loaded`` what
 * ``load`` handed back. */
export function easiOpened(text: string, loaded: Loaded, scoring: EasiScoring): Opened {
  const notes = scenarioNotes(text, loaded.scenarios)
  const report: Obj | null = isObj(loaded.screening) && isObj(loaded.screening.report) ? loaded.screening.report : null
  if (!report) return { scenarios: loaded.scenarios, report: null, notes, standing: 'same' }

  const standing = methodStanding(loaded.method, scoring.current)
  // (with no method of its own to hold the file's against, this EASI takes the file as its own)
  const sameMethod = standing === 'same' || standing === 'unknown'
  const metricOf = new Map(scoring.metrics.map((m) => [m.metricId, m]))
  const fnNames = new Map(scoring.metrics.map((m) => [m.functionId, m.functionName || m.functionId]))
  /** a metric as the worksheet's list names it (its function), or the file's own id for one EASI does not have */
  const where = (mid: unknown): string => {
    const m = typeof mid === 'string' ? metricOf.get(mid) : undefined
    return m ? (m.functionName || m.name || savedText(mid)) : savedText(mid)
  }
  const tryScore = (rep: Obj, state: unknown): Obj | null => {
    try {
      return scoring.scoredFor(rep, state)
    } catch {
      return null
    }
  }

  // ---- the screening's own rows. A row is put right in a copy of the report, which the worksheet then
  // takes in place of the file's.
  const made: { report: Obj | null } = { report: null }
  const edit = (): Obj => (made.report ??= pyClone(report) as Obj)
  const rowAt = (k: number): Obj => (edit().metricRows as Obj[])[k]
  const rowsIn: unknown[] = Array.isArray(report.metricRows) ? report.metricRows : []
  const dropped = new Set<number>()
  const seen = new Set<string>()
  let strays = 0
  const repeats: string[] = []
  const foreign: string[] = []
  const leftOut: string[] = []
  const marked: string[] = []
  const renamed: string[] = []
  const blank: string[] = []
  const unrated: string[] = []
  const notGiven: string[] = []
  const scores: string[] = []
  const notNumbers: string[] = []
  const traces: string[] = []
  const disagree: string[] = []
  rowsIn.forEach((r, k) => {
    if (!isObj(r) || typeof r.metricId !== 'string' || !r.metricId) {
      strays += 1
      dropped.add(k)
      return
    }
    const mid = r.metricId
    if (seen.has(mid)) {
      // the worksheet shows a metric's first row, and the index would take its last
      add(repeats, where(mid))
      dropped.add(k)
      return
    }
    const known = metricOf.get(mid)
    if (sameMethod && scoring.metrics.length && !known) {
      // a metric this EASI's method does not have (one with a rating the reader has refused already)
      add(foreign, savedText(mid))
      dropped.add(k)
      return
    }
    seen.add(mid)
    const gen = r.generatedRating
    const given = isRating(gen) ? gen : null
    // the row's scoring record, which the Scoring panel and the report read: one that can be read, and
    // that gives the rating the screening gave (a screening writes the two together; a row whose own
    // rating cannot be used is named for that, below, and keeps its record)
    const noRating = has(gen) && given === null
    if (has(r.scoring) && !usableTrace(r.scoring)) {
      add(traces, where(mid))
      rowAt(k).scoring = null
    } else if (has(r.scoring) && !noRating && (r.scoring.generatedRating ?? null) !== given) {
      add(disagree, `${where(mid)} (${r.scoring.generatedRating ?? 'no rating'} in the record, ${given ?? 'no rating'} in the row)`)
      rowAt(k).scoring = null
    }
    // a screening's own row is rated or it is not: none is left out of the count, and none is marked as
    // only a scenario marks one (rated by hand, from an observation, from the cross-section card)
    if (r.status === 'excluded' || SCENARIO_MARKS.includes(r.status)) {
      add(r.status === 'excluded' ? leftOut : marked, where(mid))
      rowAt(k).status = given ? 'ok' : 'unavailable'
    }
    // a row of one of this EASI's metrics is named and filed as this EASI names and files it (the report
    // and its files name a rating by them, and the coverage is counted by the function), under any
    // method; under this EASI's own, the rest of what the method alone says of the metric too
    if (known) {
      for (const [key, value] of Object.entries(scoring.methodRow(mid) ?? {})) {
        if ((!sameMethod && !NAMED_HERE.includes(key)) || alike(r[key], value)) continue
        add(renamed, where(mid))
        rowAt(k)[key] = pyClone(value)
      }
    }
    for (const key of ROW_TEXT) {
      const v = (made.report ? rowAt(k) : r)[key]
      if (!has(v) || typeof v === 'string') continue
      add(blank, `${ROW_TEXT_NAMES[key] ?? 'an entry'} of ${where(mid)}`)
      rowAt(k)[key] = ''
    }
    // the rating: what the screening gave (the reader shows each metric's generatedRating)
    if (has(gen) && given === null) {
      // counted by nothing: no rating, and no score left on the function's card. Its scoring record
      // keeps what was measured and, like the row, gives no rating
      unrated.push(`${savedText(gen)} for ${where(mid)}`)
      Object.assign(rowAt(k), { rating: null, generatedRating: null, index: null, functionScore: null })
      const record = rowAt(k).scoring
      if (isObj(record)) Object.assign(record, { generatedRating: null, generatedIndex: null })
    } else if (has(r.rating) && r.rating !== given) {
      notGiven.push(`${savedText(r.rating)} for ${where(mid)}, where the screening gave ${given ?? 'no rating'}`)
      rowAt(k).rating = given
    }
    // the row's own numbers: none without a rating; under this EASI's method the ones the rating gives
    // (a screening that ran under another method keeps its rows' numbers, which must still be numbers)
    if (given === null) {
      if (!has(gen) && (has(r.functionScore) || has(r.index))) {
        scores.push(`${has(r.functionScore) ? `a function score of ${savedText(r.functionScore)}` : `an index of ${savedText(r.index)}`} `
          + `for ${where(mid)}, where the screening gave no rating`)
        Object.assign(rowAt(k), { index: null, functionScore: null })
      }
    } else if (sameMethod) {
      const want = scoring.ratingScore(mid, given)
      if (want && (r.functionScore ?? null) !== want.functionScore) {
        scores.push(`${has(r.functionScore) ? `a function score of ${savedText(r.functionScore)}` : 'no function score'} for ${where(mid)}, `
          + `where the rating gives ${want.functionScore}`)
        Object.assign(rowAt(k), { index: want.index, functionScore: want.functionScore })
      } else if (want && (r.index ?? null) !== want.index) {
        scores.push(`${has(r.index) ? `an index of ${savedText(r.index)}` : 'no index'} for ${where(mid)}, where the rating gives ${want.index}`)
        rowAt(k).index = want.index
      }
    } else {
      for (const [key, what] of [['functionScore', 'function score'], ['index', 'index']]) {
        if (!has(r[key]) || isNum(r[key])) continue
        notNumbers.push(`${savedText(r[key])} as the ${what} of ${where(mid)}`)
        rowAt(k)[key] = null
      }
    }
  })
  if (dropped.size) edit().metricRows = (edit().metricRows as unknown[]).filter((_, k) => !dropped.has(k))
  // a metric with no row gets one with no rating, at its place in the method's order: counted as not
  // rated, by the worksheet, the coverage and the report
  const missing: string[] = []
  scoring.metrics.forEach((m, j) => {
    if (seen.has(m.metricId)) return
    const list = edit().metricRows as Obj[]
    const later = new Set(scoring.metrics.slice(j + 1).map((x) => x.metricId))
    const at = list.findIndex((r) => later.has(r.metricId))
    list.splice(at < 0 ? list.length : at, 0, scoring.blankRow(m.metricId))
    missing.push(where(m.metricId))
  })

  // (the number of the method's metrics, which the scoring hands on as the file has it)
  if (sameMethod && scoring.metrics.length && has(report.totalCount) && report.totalCount !== scoring.metrics.length) {
    edit().totalCount = scoring.metrics.length
  }
  const totalEdited = made.report !== null && made.report.totalCount !== report.totalCount

  // ---- this EASI's numbers from the rows as they now stand, beside the ones the file was saved with
  const rescored = tryScore(made.report ?? report, null)
  const differ = rescored ? savedNumbersDiffer(report, rescored, (id) => fnNames.get(id) ?? savedText(id)) : null
  // (a row put right or added: the ratings are then no longer the ones the file's numbers counted)
  const rowsEdited = made.report !== null && !alike(made.report.metricRows, report.metricRows)
  // under this EASI's method every total the file holds for its screening is what its rows give (the
  // counts, the coverage, the outcomes: what the worksheet never reads and Save would write back)
  const stale = sameMethod && rescored !== null
    && (totalEdited || Object.keys(rescored).some((key) => !NOT_ROLLUP.has(key) && !alike(report[key], rescored[key])))
  if (sameMethod && rescored && (differ !== null || rowsEdited || stale)) {
    // the roll-up handed on is what the rows give: Save then writes a file whose numbers agree with its
    // ratings, and it opens with nothing more to say
    const copy = edit()
    for (const [key, value] of Object.entries(rescored)) if (!NOT_ROLLUP.has(key)) copy[key] = value
  }
  const shownReport: Obj = made.report ?? report

  const numbers = differ ? ` The file was saved with ${differ}.` : ''
  const mine = scoring.methodText(scoring.current)
  const asSaved = "The screening's ratings, and the score each gives, are shown as the file has them."
  const worked = "The index and its sub-indices are worked out from the ratings with this EASI's method"
  if (standing === 'another') {
    const theirs = fileMethodText(loaded.method)
    notes.push(`The file's screening ran under another scoring method${theirs ? `: ${clip(theirs, 240)}` : ', which the file does not name in words'}. `
      + `This EASI scores with ${mine}.`)
    notes.push(`${asSaved} ${worked}.${numbers}`)
    notes.push("For results under this EASI's method, screen the site again. That starts a new assessment, without this file's scenarios and notes. "
      + 'Saving this file keeps it marked with the method its screening ran under.')
  } else if (standing === 'unnamed') {
    notes.push(`The file does not say which scoring method its screening ran under. ${asSaved} ${worked} (${mine}).${numbers} `
      + "Saving does not mark the file with this EASI's method.")
  } else if (standing === 'another-package') {
    notes.push(`The file names this EASI's method version (${scoring.current.method_version}) with another method package, alternative or criteria set, `
      + `so its screening may not have run under this EASI's method. ${asSaved} ${worked}.${numbers} Saving keeps what the file says of its method.`)
  } else if (differ) {
    // (with a row put right or added, below, the ratings are no longer the ones the file's numbers counted)
    notes.push(`The file was saved with ${differ}${rowsEdited ? '' : ' from the same ratings'}. The worksheet shows what the ratings give, and saving writes that.`)
  } else if (stale && !rowsEdited) {
    notes.push("The file's own totals for its screening, its counts and its coverage among them, are not what its ratings give. "
      + 'The worksheet shows what the ratings give, and saving writes that.')
  }
  if (strays) {
    notes.push(`The screening holds ${one(strays, 'an entry that is', `${strays} entries that are`)} not a metric's row. `
      + `Open left ${them(strays)} out, and saving writes the file without ${them(strays)}.`)
  }
  if (repeats.length) {
    notes.push(`The screening holds more than one row for ${listed(repeats)}. Open kept the first, and saving writes the file without the rest.`)
  }
  if (foreign.length) {
    const n = foreign.length
    notes.push(`The screening holds ${one(n, 'a row', `${n} rows`)} for ${one(n, 'a metric', 'metrics')} this EASI's method does not have (${listed(foreign)}). `
      + `Open left ${them(n)} out, and saving writes the file without ${them(n)}.`)
  }
  if (leftOut.length) {
    const n = leftOut.length
    notes.push(`The screening marks ${listed(leftOut)} as left out of its count, which no screening here does. `
      + `Open counts ${them(n)} with the rest, and saving writes that.`)
  }
  if (marked.length) {
    const n = marked.length
    notes.push(`The screening marks ${listed(marked)} as only a scenario marks a function: rated by hand, from an observation or from the cross-section. `
      + `Open shows ${them(n)} as the screening's own, and saving writes that.`)
  }
  if (missing.length) {
    notes.push(`The screening has no row for ${listed(missing)}. Open added ${one(missing.length, 'one', 'one for each')} with no rating, `
      + `so the ${one(missing.length, 'function is', 'functions are')} counted as not rated, and saving writes that.`)
  }
  if (unrated.length) {
    notes.push(`The screening holds ${one(unrated.length, 'a rating', `${unrated.length} ratings`)} EASI does not have (${listed(unrated)}). `
      + `EASI's ratings are Good, Fair and Poor, so ${one(unrated.length, 'that function is', 'those functions are')} shown unrated. `
      + `Saving writes the file without ${one(unrated.length, 'that rating', 'those ratings')}.`)
  }
  if (notGiven.length) {
    notes.push(`The screening holds ${one(notGiven.length, 'a rating that is', `${notGiven.length} ratings that are`)} `
      + `not what it gave (${listed(notGiven)}). The worksheet shows what the screening gave, and saving writes that.`)
  }
  if (renamed.length) {
    notes.push(`The screening names or files ${listed(renamed)} otherwise than this EASI's method does. The worksheet uses the method's, and saving writes that.`)
  }
  if (scores.length) {
    const n = scores.length
    notes.push(`The screening holds ${one(n, 'a score that is', `${n} scores that are`)} not what ${one(n, 'its rating gives', 'their ratings give')} (${listed(scores)}). `
      + `The worksheet shows what the ${one(n, 'rating gives', 'ratings give')}, and saving writes that.`)
  }
  if (notNumbers.length) {
    const n = notNumbers.length
    notes.push(`The screening holds ${one(n, 'a score that is', `${n} scores that are`)} not a number (${listed(notNumbers)}). `
      + `${one(n, 'It is', 'They are')} shown as none, and saving writes the file without ${them(n)}.`)
  }
  if (blank.length) {
    const n = blank.length
    notes.push(`The screening holds ${one(n, 'an entry that is', `${n} entries that are`)} not text where EASI writes text (${listed(blank)}). `
      + `${one(n, 'It is', 'They are')} shown blank, and saving writes the file without ${them(n)}.`)
  }
  if (traces.length) {
    const n = traces.length
    notes.push(`Open left out the screening's scoring record of ${listed(traces)}, which could not be read. Saving writes the file without ${them(n)}.`)
  }
  if (disagree.length) {
    const n = disagree.length
    notes.push(`The screening's scoring record gives another rating than its row for ${listed(disagree)}. `
      + `The worksheet shows the row's rating, without the ${one(n, 'record', 'records')}, and saving writes that.`)
  }

  // ---- each scenario's own entries (only the scenarios the reader took reach the worksheet)
  const byId = new Map<string, Obj>((shownReport.metricRows as Obj[]).map((r) => [r.metricId as string, r]))
  const sset = scenarioSet(loaded.scenarios)
  const block = pyClone(loaded.scenarios) as Obj | null
  const names = new Map(sset.items.map((s) => [s.id, s.name]))
  const items: unknown[] = isObj(block) && Array.isArray(block.items) ? block.items : []
  const notUsed: string[] = []
  const notObserved: string[] = []
  const xsKept: string[] = []
  const xsNone: string[] = []
  const unknown: string[] = []
  const lost: string[] = []
  let changed = false
  /** a metric's cross-section record, out of a state */
  const cutRecord = (state: Obj, mid: string): void => {
    if (Array.isArray(state.geomOwned)) state.geomOwned = state.geomOwned.filter((x: unknown) => x !== mid)
    if (isObj(state.geomText)) delete state.geomText[mid]
    if (isObj(state.geomScoring)) delete state.geomScoring[mid]
  }
  for (const i of scenarioFacts(block, sset.items, sset.active).read) {
    const item = items[i] as Obj
    const scenario = clip(names.get(String(item.id || '')) ?? 'a scenario')
    if (has(item.state) && !isObj(item.state)) {
      add(lost, `the entries of ${scenario}`)
      item.state = {}
      changed = true
      continue
    }
    const state: Obj | null = isObj(item.state) ? item.state : null
    if (!state) continue
    // entries EASI does not have: the worksheet does not read them, and Save would write the file without
    for (const key of Object.keys(state)) {
      if (STATE_KEYS.includes(key)) continue
      add(unknown, `${savedText(key)} in ${scenario}`)
      delete state[key]
      changed = true
    }
    for (const [key, [kind, what]] of Object.entries(KINDS)) {
      if (!has(state[key]) || ofKind(state[key], kind)) continue
      add(lost, `the ${what} of ${scenario}`)
      delete state[key]
      changed = true
    }
    if (has(state.xsSel) && !(Number.isInteger(state.xsSel) && state.xsSel >= 0)) {
      add(lost, `the cross-section shown in ${scenario}`)
      delete state.xsSel
      changed = true
    }
    const heights = state.xsHeights
    if (has(heights) && !(isObj(heights) && isNum(heights.bankfull_m) && isNum(heights.lowbank_m))) {
      add(lost, `the edited cross-section heights of ${scenario}`)
      delete state.xsHeights
      changed = true
    }
    // ratings changed by hand
    if (isObj(state.overrides)) {
      for (const [mid, value] of Object.entries(state.overrides)) {
        const row = byId.get(mid)
        if (row && isRating(value) && scoring.ratingScore(mid, value) !== null) continue
        add(notUsed, `${savedText(value)} for ${where(mid)} in ${scenario}`)
        delete state.overrides[mid]
        changed = true
      }
    }
    if (isObj(state.observed)) {
      for (const [mid, keys] of Object.entries(OBSERVED)) {
        const entries = state.observed[mid]
        if (!has(entries)) continue
        if (!isObj(entries)) {
          add(notObserved, `${savedText(entries)} for ${where(mid)} in ${scenario}`)
          delete state.observed[mid]
          changed = true
          continue
        }
        for (const [key, what] of Object.entries(keys)) {
          if (!has(entries[key]) || usableObservation(key, entries[key])) continue
          add(notObserved, `${savedText(entries[key])} for ${what} in ${scenario}`)
          delete entries[key]
          changed = true
        }
        if (!Object.keys(entries).length) delete state.observed[mid]
      }
    }
    // each metric's cross-section record: the metric is one the card rates, the rating it carries is
    // the one changed by hand, its text is text and its scoring record gives that rating. A record that
    // is not goes, and the rating stays as one changed by hand (what changing it by hand leaves).
    if (Array.isArray(state.geomOwned)) {
      const texts: Obj = isObj(state.geomText) ? state.geomText : {}
      const records: Obj = isObj(state.geomScoring) ? state.geomScoring : {}
      const ratings: Obj = isObj(state.overrides) ? state.overrides : {}
      // (the card makes a record from the section it shows: a screening with no cross-section has none)
      const section = scoring.hasSection(shownReport, Number.isInteger(state.xsSel) ? state.xsSel : null)
      for (const mid of [...state.geomOwned] as unknown[]) {
        const known = typeof mid === 'string' && byId.has(mid)
        const rating = known && isRating(ratings[mid as string]) ? ratings[mid as string] as string : null
        if (known && rating !== null && !section) {
          add(xsNone, `${where(mid)} in ${scenario}`)
          cutRecord(state, mid as string)
          changed = true
          continue
        }
        let usable = known && rating !== null && scoring.xsMetrics.includes(mid as string)
        if (usable && has(texts[mid as string]) && typeof texts[mid as string] !== 'string') usable = false
        const record = usable ? records[mid as string] : null
        if (usable && has(record) && !(usableTrace(record) && (record.generatedRating ?? null) === rating)) usable = false
        if (usable) continue
        add(rating !== null ? xsKept : lost, rating !== null ? `${where(mid)} in ${scenario}` : `the cross-section record of ${where(mid)} in ${scenario}`)
        if (typeof mid === 'string') cutRecord(state, mid)
        else state.geomOwned = state.geomOwned.filter((x: unknown) => x !== mid)
        changed = true
      }
      // how the records were made (edited heights, or another section): one EASI cannot read is "edited"
      if (state.geomOwned.length && has(state.geomReason) && !['edited', 'scrolled'].includes(state.geomReason)) {
        add(lost, `how the cross-section record of ${scenario} was made`)
        delete state.geomReason
        changed = true
      }
    }
    // what is left must score, or the worksheet stops on it: the smallest part that stops it goes
    const canScore = (st: Obj): boolean => tryScore(shownReport, st) !== null
    if (!canScore(state)) {
      const parts: [string, (st: Obj) => void][] = []
      if (isObj(state.observed)) {
        for (const mid of Object.keys(state.observed)) parts.push([`the observations for ${where(mid)} in ${scenario}`, (st) => { delete st.observed[mid] }])
      }
      if (Array.isArray(state.geomOwned)) {
        for (const mid of state.geomOwned.filter((x: unknown) => typeof x === 'string') as string[]) {
          parts.push([`the cross-section record of ${where(mid)} in ${scenario}`, (st) => cutRecord(st, mid)])
        }
      }
      if (isObj(state.overrides)) {
        for (const mid of Object.keys(state.overrides)) {
          parts.push([`the rating changed by hand for ${where(mid)} in ${scenario}`, (st) => {
            delete st.overrides[mid]
            cutRecord(st, mid)
          }])
        }
      }
      parts.push([`the observations of ${scenario}`, (st) => { delete st.observed }])
      parts.push([`the cross-section record of ${scenario}`, (st) => { for (const key of GEOM) delete st[key] }])
      const all: [string, (st: Obj) => void] = [`the entries of ${scenario}`, (st) => { for (const key of Object.keys(st)) delete st[key] }]
      const [what, cut] = parts.find(([, tryCut]) => {
        const trial = pyClone(state) as Obj
        tryCut(trial)
        return canScore(trial)
      }) ?? all
      cut(state)
      add(lost, what)
      changed = true
    }
  }
  if (notUsed.length) {
    const n = notUsed.length
    notes.push(`Open left out ${one(n, 'a rating changed by hand', `${n} ratings changed by hand`)} (${listed(notUsed)}). `
      + `A rating changed by hand is Good, Fair or Poor, on a metric the screening has. Saving writes the file without ${them(n)}.`)
  }
  if (notObserved.length) {
    const n = notObserved.length
    notes.push(`Open left out ${one(n, 'an observation', `${n} observations`)} EASI could not have saved (${listed(notObserved)}). `
      + `A percentage is a number from 0 to 100, a channel class is Good, Fair or Poor, and the indicators are words. `
      + `Saving writes the file without ${them(n)}.`)
  }
  if (xsKept.length) {
    const n = xsKept.length
    notes.push(`Open left out the cross-section ${one(n, 'record', 'records')} of ${listed(xsKept)}, which could not be used. `
      + `${one(n, 'Its rating is kept as a rating', 'Their ratings are kept as ratings')} changed by hand. Saving writes the file without the ${one(n, 'record', 'records')}.`)
  }
  if (xsNone.length) {
    const n = xsNone.length
    notes.push(`Open left out the cross-section ${one(n, 'record', 'records')} of ${listed(xsNone)}: the screening holds no cross-section for ${them(n)} to come from. `
      + `${one(n, 'Its rating is kept as a rating', 'Their ratings are kept as ratings')} changed by hand. Saving writes the file without the ${one(n, 'record', 'records')}.`)
  }
  if (unknown.length) {
    const n = unknown.length
    notes.push(`Open did not read ${one(n, 'an entry', `${n} entries`)} this EASI does not have (${listed(unknown)}). Saving writes the file without ${them(n)}.`)
  }
  if (lost.length) {
    notes.push(`Open left out ${listed(lost)}, which could not be used. Saving writes the file without what was left out.`)
  }

  // ---- the notes every scenario shares (the reader keeps text only)
  let raw: unknown = null
  try {
    raw = parseJson(text)
  } catch {
    // the reader took the file, so it parses
  }
  const savedNotes = isObj(raw) && isObj(raw.toolData) && isObj(raw.toolData.notes) ? raw.toolData.notes : {}
  const notText = Object.entries(savedNotes).filter(([, v]) => has(v) && typeof v !== 'string').map(([mid]) => where(mid))
  if (notText.length) {
    const n = notText.length
    notes.push(`Open left out ${one(n, 'a note that is', `${n} notes that are`)} not text (${listed(notText)}). Saving writes the file without ${them(n)}.`)
  }
  return { scenarios: changed ? block : loaded.scenarios, report: shownReport, notes, standing }
}
