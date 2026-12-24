// What EASI's Open says of a file (session/easiOpened.ts): the method its screening ran under against
// this EASI's, the numbers it was saved with against the ones worked out from its ratings, and what the
// reader does not use. The scoring is a stand-in here (EASI's method is read from the library when the
// tool runs), so these run with no data. The same checks against the real method are
// tests/easi-reopen.test.ts and, in a browser, parity/easi_reopen_probe.py.
import { describe, expect, it } from 'vitest'
import { parseJson } from '../src/app/pyjson'
import type { Loaded } from '../src/session/easi'
import { BANK_EROSION_ID, CHANNEL_EVOL_ID, easiOpened, type EasiScoring, methodStanding, savedNumbersDiffer } from '../src/session/easiOpened'
import { parse } from '../src/session/file'
import * as adapters from '../src/tools/easi/adapters'
import { clipped, scoringMethod, scoringMethodLine, scoringMethodText } from '../src/tools/easi/identity'
import { OBSERVED_INPUTS } from '../src/tools/easi/markup'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const RATED = ['Good', 'Fair', 'Poor']
const SCORE: Record<string, number> = { Good: 13, Fair: 8, Poor: 3 }

const CURRENT = { method_version: 'e91118cc821c', alternative_id: 'alternative-2-e5b', alternative_name: 'Alternative 2', criteria_set: 'regional',
  package: { method_id: 'easi-screening', version: 2, label: 'Alternative 2', package_digest: 'sha256:aaaa' } }
const MINE = 'Alternative 2 (method e91118cc821c), method package easi-screening v2'
const AS_SAVED = "The screening's ratings, and the score each gives, are shown as the file has them."
const WORKED = "The index and its sub-indices are worked out from the ratings with this EASI's method"
const AGAIN = "For results under this EASI's method, screen the site again. That starts a new assessment, without this file's scenarios and notes. "
  + 'Saving this file keeps it marked with the method its screening ran under.'

/** The stand-in method's metrics: seven, the fifth and sixth the two that take an observation. */
const IDS = ['m1', 'm2', 'm3', 'm4', BANK_EROSION_ID, CHANNEL_EVOL_ID, 'm7']
const METRICS = IDS.map((metricId, k) => ({ metricId, name: `Metric ${k + 1}`, functionId: `f${k + 1}`, functionName: `Function ${k + 1}` }))

/** A stand-in for the tool's scoring: a rating is a score, the index their mean. It throws on a state
 * it is told it cannot score, as the real one throws on entries it cannot read. */
const scoring: EasiScoring = {
  current: CURRENT,
  methodText: (m) => scoringMethodText(m),
  scoredFor: (report, state) => {
    const st: Obj = isObj(state) ? state : {}
    if (isObj(st.observed) && st.observed.stops) throw new Error('cannot score the observations')
    if (isObj(st.geomScoring) && Object.values(st.geomScoring).some((t) => isObj(t) && t.stops)) throw new Error('cannot score the cross-section')
    if (st.stops) throw new Error('cannot score')
    const ov: Obj = isObj(st.overrides) ? st.overrides : {}
    const scores: Obj = {}
    for (const r of report.metricRows) {
      const rating = RATED.includes(ov[r.metricId]) && r.status !== 'excluded' ? ov[r.metricId] : r.generatedRating
      if (RATED.includes(rating)) scores[r.functionId] = SCORE[rating]
    }
    const vals = Object.values(scores) as number[]
    const eci = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / (15 * vals.length)) * 100) / 100 : null
    return { metricRows: report.metricRows.map((r: Obj) => ({ ...r })), functionScores: scores, subIndices: { physical: eci, chemical: eci, biological: eci },
      ecosystemConditionIndex: eci, computedCount: vals.length }
  },
  ratingScore: (mid, rating) => (IDS.includes(mid) && RATED.includes(rating) ? { index: SCORE[rating] / 15, functionScore: SCORE[rating] } : null),
  // what the stand-in method alone says of a metric: its names and its function
  methodRow: (mid) => {
    const k = IDS.indexOf(mid) + 1
    return k ? { name: `Metric ${k}`, methodTitle: `Title ${k}`, functionId: `f${k}`, functionName: `Function ${k}` } : null
  },
  metrics: METRICS,
  blankRow: (mid) => row(IDS.indexOf(mid) + 1, null),
  xsMetrics: ['m2', 'm3', BANK_EROSION_ID, CHANNEL_EVOL_ID],
  // (the stand-in screening is taken to hold a cross-section, unless a test says it does not)
  hasSection: () => true,
}

/** A screening row as EASI writes one: a rating with the numbers it gives, or none. */
const row = (n: number, rating: string | null, over: Obj = {}): Obj => ({ metricId: IDS[n - 1], functionId: `f${n}`, name: `Metric ${n}`, functionName: `Function ${n}`,
  methodTitle: `Title ${n}`,
  rating, generatedRating: rating, index: rating ? SCORE[rating] / 15 : null, functionScore: rating ? SCORE[rating] : null, criteria: rating ? `${rating} band` : '',
  status: rating ? 'ok' : 'unavailable', valueText: rating ? `value ${n}` : 'not available',
  scoring: { methodKey: `k${n}`, generatedRating: rating, inputs: [{ key: 'x', value: n }], context: {} }, ...over })
const ROWS = (): Obj[] => [row(1, 'Good'), row(2, 'Fair'), row(3, 'Poor'), row(4, null), row(5, 'Good'), row(6, 'Fair'), row(7, null)]
const report = (rows = ROWS()): Obj => ({ ...scoring.scoredFor({ metricRows: rows }, null), metricRows: rows })

/** A file as EASI saves it: a screening, Existing Conditions and one alternative with a rating changed
 * by hand and a whole observation. */
function file(change: (f: Obj) => void = () => {}): string {
  const f: Obj = {
    format: 'staf-assessment', formatVersion: 1, tool: 'EASI', savedAt: '2026-12-24T06:00:00Z',
    delineation: { delineation: { gnis_name: 'Cedar Run' } },
    toolData: { screening: { huc12: null, report: report() }, notes: { m1: 'a note' }, method: JSON.parse(JSON.stringify(CURRENT)) },
    scenarios: { version: 1, active: 's2', next: 3, items: [
      { id: 'existing', name: 'Existing Conditions', description: '', state: { geomReason: 'edited' } },
      { id: 's2', name: 'Reconnected reach', description: '', state: { overrides: { m1: 'Poor' },
        observed: { [BANK_EROSION_ID]: { erodingBankPct: 12.5, armoredBankPct: 0 }, [CHANNEL_EVOL_ID]: { stageClass: 'Fair' } }, geomReason: 'edited' } },
    ] },
  }
  change(f)
  return JSON.stringify(f)
}

/** What session/easi.ts load hands back, without its own scoring of the report (the method is not here). */
function loaded(text: string): Loaded {
  const st = parse(text, 'EASI')
  const data = st.toolData
  const notes: Record<string, string> = {}
  if (isObj(data.notes)) for (const [k, v] of Object.entries(data.notes)) if (typeof v === 'string' && v.trim()) notes[k] = v
  return { delineation: st.delineation, screening: data.screening ?? null, notes, method: isObj(data.method) ? data.method : {}, scenarios: st.scenarios }
}

const open = (text: string, sc: EasiScoring = scoring) => {
  const st = loaded(text)
  return { st, ...easiOpened(text, st, sc) }
}
type Open = ReturnType<typeof open>
const alt = (o: { scenarios: Obj | null }): Obj => (o.scenarios as Obj).items[1].state
const saved = (o: { st: Loaded }): Obj => o.st.screening!.report
const rowsOf = (o: Open): Obj[] => (o.report as Obj).metricRows
const state = (f: Obj): Obj => f.scenarios.items[1].state
const fileRows = (f: Obj): Obj[] => f.toolData.screening.report.metricRows

/** The file Save writes after an Open with nothing edited (tool.ts openEasi, the worksheet's restore and
 * saveText): the report and the scenarios Open handed on, the notes that are text, and the file's own
 * method unless its screening ran under this EASI's. */
function resaved(o: Open): string {
  return file((f) => {
    f.toolData.screening.report = JSON.parse(JSON.stringify(o.report))
    f.toolData.notes = { ...o.st.notes }
    f.toolData.method = ['another', 'unnamed', 'another-package'].includes(o.standing) ? JSON.parse(JSON.stringify(o.st.method)) : JSON.parse(JSON.stringify(CURRENT))
    f.scenarios = JSON.parse(JSON.stringify(o.scenarios))
  })
}

/** A cross-section record as the card writes one: the rating by hand, the record's text and scoring. */
function owned(f: Obj, mid: string, rating: string, over: Obj = {}): void {
  const st = state(f)
  st.overrides[mid] = rating
  st.geomOwned = [...(st.geomOwned ?? []), mid]
  st.geomText = { ...(st.geomText ?? {}), [mid]: `ratio 1.4 (edited cross section)` }
  st.geomScoring = { ...(st.geomScoring ?? {}), [mid]: { methodKey: 'k', generatedRating: rating, inputs: [{ key: 'er', value: 1.4 }], context: {}, ...over } }
}

describe('a file EASI wrote', () => {
  it('opens with nothing said and its entries untouched', () => {
    const o = open(file())
    expect(o.notes).toEqual([])
    expect(o.standing).toBe('same')
    expect(o.scenarios).toBe(o.st.scenarios)
    expect(o.report).toBe(saved(o))
  })

  it('opens with nothing said when it holds what only EASI\'s own steps leave', () => {
    const o = open(file((f) => {
      owned(f, 'm2', 'Good')
      owned(f, BANK_EROSION_ID, 'Poor')
      Object.assign(state(f), { geomReason: 'scrolled', xsSel: 3, xsHeights: { bankfull_m: 1.25, lowbank_m: 2 } })
      // a record the card released keeps its scoring, and a metric the screening could not rate can
      // be rated by hand: both are as EASI leaves them
      state(f).geomScoring.m3 = { methodKey: 'k', generatedRating: 'Good', inputs: [] }
      state(f).overrides.m7 = 'Good'
      f.scenarios.items[0].state = { overrides: {}, observed: {}, geomOwned: [], geomText: {}, geomScoring: {}, geomReason: 'edited', xsSel: null, xsHeights: null }
    }))
    expect(o.notes).toEqual([])
    expect(o.scenarios).toBe(o.st.scenarios)
    expect(o.report).toBe(saved(o))
  })

  it('says only what its scenarios need when it has no screening', () => {
    const o = open(file((f) => { f.toolData.screening = null; f.toolData.method = {} }))
    expect(o.notes).toEqual([])
    expect(o.standing).toBe('same')
    expect(o.report).toBeNull()
    const dup = open(file((f) => { f.toolData.screening = null; f.scenarios.items.push({ id: 's2', name: 'Second copy', description: '', state: {} }) }))
    expect(dup.notes).toHaveLength(1)
    expect(dup.notes[0]).toContain('"Second copy" has the id of an earlier scenario')
  })

  it('keeps the ids of the two metrics that take an observation, and their entries', () => {
    expect(BANK_EROSION_ID).toBe(adapters.BANK_EROSION_ID)
    expect(CHANNEL_EVOL_ID).toBe(adapters.CHANNEL_EVOL_ID)
    expect(Object.keys(OBSERVED_INPUTS).sort()).toEqual([BANK_EROSION_ID, CHANNEL_EVOL_ID].sort())
    expect(OBSERVED_INPUTS[BANK_EROSION_ID]).toEqual(['erodingBankPct', 'armoredBankPct'])
    expect(OBSERVED_INPUTS[CHANNEL_EVOL_ID]).toEqual(['stageClass', 'indicators'])
  })
})

describe('the method a screening ran under', () => {
  const OLD = { method_version: 'b2e3033116e3', alternative_id: 'alternative-1', alternative_name: 'Alternative 1', criteria_set: 'regional',
    package: { method_id: 'easi-screening', version: 1, label: 'Alternative 1', package_digest: 'sha256:bbbb' } }
  const THEIRS = 'Alternative 1 (method b2e3033116e3), method package easi-screening v1'

  it('stands as the same, another, unnamed, or the same version from another package', () => {
    expect(methodStanding(CURRENT, CURRENT)).toBe('same')
    expect(methodStanding(OLD, CURRENT)).toBe('another')
    expect(methodStanding({}, CURRENT)).toBe('unnamed')
    expect(methodStanding(null, CURRENT)).toBe('unnamed')
    expect(methodStanding({ ...CURRENT, package: { ...CURRENT.package, package_digest: 'sha256:cccc' } }, CURRENT)).toBe('another-package')
    expect(methodStanding({ ...CURRENT, criteria_set: 'national' }, CURRENT)).toBe('another-package')
    // a part only one of them names is not held against the other
    expect(methodStanding({ method_version: CURRENT.method_version }, CURRENT)).toBe('same')
    expect(methodStanding({ ...CURRENT, package: { method_id: 'easi-screening', version: 2 } }, CURRENT)).toBe('same')
    // this EASI's own method not known: nothing to hold the file's against
    expect(methodStanding(OLD, {})).toBe('unknown')
  })

  it('another method is said, with what is the file\'s and what Save writes', () => {
    const o = open(file((f) => { f.toolData.method = OLD }))
    expect(o.standing).toBe('another')
    expect(o.notes).toEqual([
      `The file's screening ran under another scoring method: ${THEIRS}. This EASI scores with ${MINE}.`,
      `${AS_SAVED} ${WORKED}.`,
      AGAIN,
    ])
    expect(o.scenarios).toBe(o.st.scenarios)
    expect(o.report).toBe(saved(o))
  })

  it('another method with other numbers names both', () => {
    const o = open(file((f) => { f.toolData.method = OLD; f.toolData.screening.report.ecosystemConditionIndex = 0.41 }))
    expect(o.notes[1]).toBe(`${AS_SAVED} ${WORKED}. The file was saved with an index of 0.41 where this EASI gives 0.60.`)
    // the file's own numbers stay the file's: the screening did not run under this EASI's method
    expect(o.report).toBe(saved(o))
  })

  it('a screening under another method keeps the score each of its rows was saved with', () => {
    // the other method gave Good a 12: the row keeps it, and nothing is said of it row by row
    const o = open(file((f) => {
      f.toolData.method = OLD
      fileRows(f)[0].functionScore = 12
      f.toolData.screening.report.functionScores.f1 = 12
    }))
    expect(o.notes).toHaveLength(3)
    expect(o.notes[1]).toContain('The file was saved with a score of 12 for Function 1 where this EASI gives a score of 13.')
    expect(o.report).toBe(saved(o))
  })

  it('no method named is said', () => {
    const o = open(file((f) => { f.toolData.method = {} }))
    expect(o.standing).toBe('unnamed')
    expect(o.notes).toEqual([`The file does not say which scoring method its screening ran under. ${AS_SAVED} ${WORKED} (${MINE}). `
      + "Saving does not mark the file with this EASI's method."])
    expect(open(file((f) => { delete f.toolData.method })).standing).toBe('unnamed')
  })

  it('the same version from another package is said', () => {
    const o = open(file((f) => { f.toolData.method.package.package_digest = 'sha256:cccc' }))
    expect(o.standing).toBe('another-package')
    expect(o.notes).toEqual([`The file names this EASI's method version (e91118cc821c) with another method package, alternative or criteria set, `
      + `so its screening may not have run under this EASI's method. ${AS_SAVED} ${WORKED}. Saving keeps what the file says of its method.`])
  })

  it('says nothing of the method when this EASI has none to hold it against', () => {
    const o = open(file((f) => { f.toolData.method = OLD }), { ...scoring, current: {} })
    expect(o.standing).toBe('unknown')
    expect(o.notes).toEqual([])
  })

  it('a method in a file\'s own words is kept to a line, and only its words are said', () => {
    const o = open(file((f) => { f.toolData.method = { ...OLD, alternative_name: 'x'.repeat(5000) } }))
    expect(o.notes[0].length).toBeLessThan(600)
    expect(clipped('y'.repeat(300))).toBe('y'.repeat(240) + '...')
    // a version that is no word, a name that is an object, a package that names nothing
    const odd = open(file((f) => { f.toolData.method = { method_version: { a: 1 }, alternative_name: { toString: 'x' }, package: { label: 'L' } } }))
    expect(odd.standing).toBe('another')
    expect(odd.notes[0]).toBe(`The file's screening ran under another scoring method, which the file does not name in words. This EASI scores with ${MINE}.`)
    const bare = open(file((f) => { f.toolData.method = { method_version: 'b2e3033116e3', alternative_name: ['x'], package: { label: 'L' } } }))
    expect(bare.notes[0]).toBe(`The file's screening ran under another scoring method: EASI screening method (method b2e3033116e3). This EASI scores with ${MINE}.`)
    // a version that is no word or number is not said, and the name it has is
    const named = open(file((f) => { f.toolData.method = { method_version: true, alternative_name: 'Alt X' } }))
    expect(named.notes[0]).toBe(`The file's screening ran under another scoring method: Alt X. This EASI scores with ${MINE}.`)
    expect(scoringMethodLine({ screenedUnder: { standing: 'another', method: { method_version: true, alternative_name: 'Alt X' } } }, MINE)).toContain('scores: Alt X. Index')
  })

  it('the report names whose method gave what', () => {
    const REST = `Index, sub-indices and any rating from an observation: ${MINE}`
    expect(scoringMethodLine({ report: {} }, MINE)).toBe(MINE)
    expect(scoringMethodLine({ screenedUnder: { standing: 'another', method: OLD } }, MINE)).toBe(`Screening ratings and their scores: ${THEIRS}. ${REST}`)
    expect(scoringMethodLine({ screenedUnder: { standing: 'another', method: { method_version: ['x'] } } }, MINE))
      .toBe(`Screening ratings and their scores: another scoring method, which the file does not name in words. ${REST}`)
    expect(scoringMethodLine({ screenedUnder: { standing: 'unnamed', method: {} } }, MINE))
      .toBe(`Screening ratings and their scores: the file does not name their scoring method. ${REST}`)
    expect(scoringMethodLine({ screenedUnder: { standing: 'another-package', method: CURRENT } }, MINE))
      .toBe(`Screening ratings and their scores: this method, as the file names it with another package, alternative or criteria set. ${REST}`)
    // with this EASI's own method not loaded an export never fails over its label
    expect(scoringMethodLine({ screenedUnder: { standing: 'another', method: OLD } }, '')).toBe('')
    expect(scoringMethod({ screenedUnder: { standing: 'another', method: OLD } })).toEqual({})
  })
})

describe('the numbers a screening was saved with', () => {
  it('agree for a report scored again from its own ratings', () => {
    const r = report()
    expect(savedNumbersDiffer(r, scoring.scoredFor(r, null))).toBeNull()
  })

  it('an edited index is said under the same method, and Save then writes what the ratings give', () => {
    const o = open(file((f) => { f.toolData.screening.report.ecosystemConditionIndex = 0.99 }))
    expect(o.standing).toBe('same')
    expect(o.notes).toEqual(['The file was saved with an index of 0.99 where this EASI gives 0.60 from the same ratings. '
      + 'The worksheet shows what the ratings give, and saving writes that.'])
    // the reader's own report is as the file has it; the one handed on carries what the ratings give
    expect(saved(o).ecosystemConditionIndex).toBe(0.99)
    expect((o.report as Obj).ecosystemConditionIndex).toBe(0.6)
    expect(rowsOf(o)).toEqual(saved(o).metricRows)
    // the file Save then writes opens with nothing more to say
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a total the worksheet never reads is held to the ratings too, under this method', () => {
    const edit = (f: Obj) => { f.toolData.screening.report.computedCount = 99 }
    const o = open(file(edit))
    expect(o.notes).toEqual(["The file's own totals for its screening, its counts and its coverage among them, are not what its ratings give. "
      + 'The worksheet shows what the ratings give, and saving writes that.'])
    expect([saved(o).computedCount, (o.report as Obj).computedCount]).toEqual([99, 5])
    expect(open(resaved(o)).notes).toEqual([])
    // under another method the file's totals are the file's
    const other = open(file((f) => { edit(f); f.toolData.method = { ...CURRENT, method_version: 'b2e3033116e3' } }))
    expect(other.notes).toHaveLength(3)
    expect(other.report).toBe(saved(other))
  })

  it('a sub-index or a function score that is not the ratings\' is said when the index agrees', () => {
    const r = report()
    const again = scoring.scoredFor(r, null)
    const fn = (id: string) => `Function ${id.slice(1)}`
    expect(savedNumbersDiffer({ ...r, subIndices: { ...r.subIndices, chemical: 0.1 } }, again)).toBe('a chemical sub-index of 0.10 where this EASI gives 0.60')
    expect(savedNumbersDiffer({ ...r, functionScores: { ...r.functionScores, f1: 2 } }, again, fn)).toBe('a score of 2 for Function 1 where this EASI gives a score of 13')
    expect(savedNumbersDiffer({ ...r, functionScores: { ...r.functionScores, f4: 9 } }, again, fn)).toBe('a score of 9 for Function 4 where this EASI gives no score')
    expect(savedNumbersDiffer({ ...r, functionScores: { ...r.functionScores, f1: 'high' } }, again)).toBe('"high" as the score for "f1" where this EASI gives a score of 13')
  })

  it('a number that is none, no number, or all but the same is said as it is', () => {
    const r = report()
    const again = scoring.scoredFor(r, null)
    expect(savedNumbersDiffer({ ...r, ecosystemConditionIndex: null }, again)).toBe('no index where this EASI gives an index of 0.60')
    expect(savedNumbersDiffer({ ...r, ecosystemConditionIndex: 'high' }, again)).toBe('"high" for the index where this EASI gives an index of 0.60')
    expect(savedNumbersDiffer({ ...r, ecosystemConditionIndex: 0.6000001 }, again)).toBe('an index of 0.6000001 where this EASI gives 0.6')
    expect(savedNumbersDiffer({ ...r, ecosystemConditionIndex: 0.6 }, { ...again, ecosystemConditionIndex: null })).toBe('an index of 0.60 where this EASI gives no index')
  })
})

describe('the screening\'s own rows', () => {
  it('a rating that is no rating is handed on unrated, with no score of its own, and named', () => {
    const o = open(file((f) => {
      const rows = fileRows(f)
      rows[1].generatedRating = 'Excellent'
      rows[1].rating = 'Excellent'
      rows[2].rating = 'Good'
    }))
    expect(o.notes).toEqual([
      // the index the file was saved with counted the rating that cannot be used: not "the same ratings"
      'The file was saved with an index of 0.60 where this EASI gives 0.62. The worksheet shows what the ratings give, and saving writes that.',
      'The screening holds a rating EASI does not have ("Excellent" for Function 2). '
        + "EASI's ratings are Good, Fair and Poor, so that function is shown unrated. Saving writes the file without that rating.",
      'The screening holds a rating that is not what it gave ("Good" for Function 3, where the screening gave Poor). '
        + 'The worksheet shows what the screening gave, and saving writes that.',
    ])
    const rows = rowsOf(o)
    expect([rows[1].rating, rows[1].generatedRating, rows[1].index, rows[1].functionScore]).toEqual([null, null, null, null])
    expect(rows[1].valueText).toBe('value 2')
    // its scoring record keeps what was measured and, like the row, gives no rating (so the file Save
    // writes has a row and a record that agree, and opens with nothing more to say)
    expect(rows[1].scoring).toEqual({ ...saved(o).metricRows[1].scoring, generatedRating: null, generatedIndex: null })
    expect([rows[2].rating, rows[2].generatedRating, rows[2].functionScore]).toEqual(['Poor', 'Poor', 3])
    // the reader's own report is as the file has it
    expect(o.report).not.toBe(saved(o))
    expect([saved(o).metricRows[1].rating, saved(o).metricRows[1].functionScore, saved(o).metricRows[2].rating]).toEqual(['Excellent', 8, 'Good'])
    // the roll-up handed on is the one the rows now give
    expect([(o.report as Obj).ecosystemConditionIndex, (o.report as Obj).computedCount, (o.report as Obj).functionScores.f2]).toEqual([0.62, 4, undefined])
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a row\'s own numbers that its rating does not give are put right and named, under this method', () => {
    const edit = (f: Obj) => {
      const rows = fileRows(f)
      rows[0].functionScore = 2
      rows[1].index = 0.9
      rows[3].functionScore = 9
      rows[3].rating = 'Good'
    }
    const o = open(file(edit))
    expect(o.notes).toEqual([
      'The screening holds a rating that is not what it gave ("Good" for Function 4, where the screening gave no rating). '
        + 'The worksheet shows what the screening gave, and saving writes that.',
      `The screening holds 3 scores that are not what their ratings give (a function score of 2 for Function 1, where the rating gives 13, `
        + `an index of 0.9 for Function 2, where the rating gives ${8 / 15} and a function score of 9 for Function 4, where the screening gave no rating). `
        + 'The worksheet shows what the ratings give, and saving writes that.',
    ])
    const rows = rowsOf(o)
    expect([rows[0].functionScore, rows[0].index]).toEqual([13, 13 / 15])
    expect(rows[1].index).toBe(8 / 15)
    expect([rows[3].rating, rows[3].functionScore, rows[3].index]).toEqual([null, null, null])
    expect(open(resaved(o)).notes).toEqual([])
    // under another method a rated row keeps its saved numbers, and a row with no rating still has none
    const other = open(file((f) => { edit(f); f.toolData.method = { ...CURRENT, method_version: 'b2e3033116e3' } }))
    expect(other.notes).toHaveLength(5)
    expect(other.notes[4]).toBe('The screening holds a score that is not what its rating gives (a function score of 9 for Function 4, where the screening gave no rating). '
      + 'The worksheet shows what the rating gives, and saving writes that.')
    expect([rowsOf(other)[0].functionScore, rowsOf(other)[1].index]).toEqual([2, 0.9])
    expect(rowsOf(other)[3].functionScore).toBeNull()
    // and a number that is no number is none, under any method
    const text = open(file((f) => { fileRows(f)[0].functionScore = 'high'; fileRows(f)[1].index = { a: 1 }; f.toolData.method = { ...CURRENT, method_version: 'b2e3033116e3' } }))
    expect(text.notes[3]).toBe('The screening holds 2 scores that are not a number ("high" as the function score of Function 1 and an object as the index of Function 2). '
      + 'They are shown as none, and saving writes the file without them.')
    expect([rowsOf(text)[0].functionScore, rowsOf(text)[1].index]).toEqual([null, null])
  })

  it('an entry that is no row, a second row for a metric and a metric with no row are said', () => {
    const o = open(file((f) => {
      const rows = fileRows(f)
      rows.splice(2, 1)                                                   // Function 3 has no row
      ;(rows as unknown[]).push(7, { name: 'nameless' }, row(1, 'Poor'))                  // two that are no rows, and Function 1 again
    }))
    expect(o.notes).toEqual([
      // (the file's own index counted Function 3, which the report handed on does not have)
      'The file was saved with an index of 0.60 where this EASI gives 0.70. The worksheet shows what the ratings give, and saving writes that.',
      "The screening holds 2 entries that are not a metric's row. Open left them out, and saving writes the file without them.",
      'The screening holds more than one row for Function 1. Open kept the first, and saving writes the file without the rest.',
      'The screening has no row for Function 3. Open added one with no rating, so the function is counted as not rated, and saving writes that.',
    ])
    // the row is added at its place in the method's order, as a screening writes one it could not rate
    expect(rowsOf(o).map((r) => r.metricId)).toEqual(IDS)
    expect([rowsOf(o)[2].rating, rowsOf(o)[2].generatedRating, rowsOf(o)[2].functionScore, rowsOf(o)[2].status]).toEqual([null, null, null, 'unavailable'])
    expect(rowsOf(o)[0].rating).toBe('Good')
    expect(open(resaved(o)).notes).toEqual([])
    // with only a row gone, the file's own numbers still counted it: they are not "from the same ratings"
    const gone = open(file((f) => { fileRows(f).splice(2, 1) }))
    expect(gone.notes).toEqual([
      'The file was saved with an index of 0.60 where this EASI gives 0.70. The worksheet shows what the ratings give, and saving writes that.',
      'The screening has no row for Function 3. Open added one with no rating, so the function is counted as not rated, and saving writes that.',
    ])
    expect((gone.report as Obj).computedCount).toBe(4)
    expect(open(resaved(gone)).notes).toEqual([])
    // two gone, the last of the method's among them; and under another method, where it is said once too
    const two = open(file((f) => { fileRows(f).splice(5, 2) }))
    expect(two.notes.at(-1)).toBe('The screening has no row for Function 6 and Function 7. Open added one for each with no rating, '
      + 'so the functions are counted as not rated, and saving writes that.')
    expect(rowsOf(two).map((r) => r.metricId)).toEqual(IDS)
    const other = open(file((f) => { fileRows(f).splice(2, 1); f.toolData.method = { ...CURRENT, method_version: 'b2e3033116e3' } }))
    expect(other.notes).toHaveLength(4)
    expect(other.notes[3]).toBe(gone.notes[1])
    expect(open(resaved(other)).notes).toEqual(other.notes.slice(0, 3))
  })

  it('an entry that is not text where EASI writes text is shown blank, and a scoring record that cannot be read or gives another rating is left out', () => {
    const o = open(file((f) => {
      const rows = fileRows(f)
      rows[0].valueText = { 'x><img src=x onerror=alert(1)>': 'y' }
      rows[0].anchorNote = 12
      rows[1].note = ['a']
      rows[2].scoring = { methodKey: 'k3', inputs: 'x' }
      rows[4].scoring = 'none'
      rows[5].scoring.generatedRating = 99
      rows[3].scoring.generatedRating = 'Good'                         // a record that gives a rating the screening did not
    }))
    expect(o.notes).toEqual([
      'The screening holds 3 entries that are not text where EASI writes text (the evidence of Function 1, an entry of Function 1 and the note of Function 2). '
        + 'They are shown blank, and saving writes the file without them.',
      "Open left out the screening's scoring record of Function 3, Function 5 and Function 6, which could not be read. Saving writes the file without them.",
      // (a record that was read, and says something else than its row: said as that, not as unreadable)
      "The screening's scoring record gives another rating than its row for Function 4 (Good in the record, no rating in the row). "
        + "The worksheet shows the row's rating, without the record, and saving writes that.",
    ])
    const rows = rowsOf(o)
    expect([rows[0].valueText, rows[0].anchorNote, rows[1].note]).toEqual(['', '', ''])
    expect([rows[2].scoring, rows[3].scoring, rows[4].scoring, rows[5].scoring]).toEqual([null, null, null, null])
    expect(rows[1].scoring).toEqual(saved(o).metricRows[1].scoring)
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a row is named and filed as this EASI names and files it, under any method', () => {
    const edit = (f: Obj) => {
      const rows = fileRows(f)
      rows[3].functionId = 'f1'                                            // filed under another function
      ;[rows[0].name, rows[2].name] = [rows[2].name, rows[0].name]         // two names exchanged
      ;[rows[0].functionName, rows[2].functionName] = [rows[2].functionName, rows[0].functionName]
      rows[4].criteria = 'under 99%'                                       // a criteria text changed in the file
    }
    const o = open(file(edit))
    expect(o.notes).toEqual([
      "The screening names or files Function 1, Function 3 and Function 4 otherwise than this EASI's method does. The worksheet uses the method's, and saving writes that.",
    ])
    const rows = rowsOf(o)
    expect([rows[0].name, rows[0].functionName, rows[2].name, rows[3].functionId]).toEqual(['Metric 1', 'Function 1', 'Metric 3', 'f4'])
    // a criteria text is the file's own, like its evidence text: it names the site's reference region,
    // which Open does not read
    expect(rows[4].criteria).toBe('under 99%')
    expect(open(resaved(o)).notes).toEqual([])
    // under another method too, or with none named: the worksheet lists the functions by this EASI's names
    // and the coverage is counted by this EASI's functions, whoever rated the metrics
    for (const method of [{ ...CURRENT, method_version: 'b2e3033116e3' }, {}, { ...CURRENT, criteria_set: 'national' }]) {
      const other = open(file((f) => { edit(f); f.toolData.method = method }))
      expect(other.notes.at(-1)).toBe(o.notes[0])
      const named = rowsOf(other)
      expect([named[0].name, named[0].functionName, named[2].name, named[3].functionId, named[4].criteria]).toEqual(['Metric 1', 'Function 1', 'Metric 3', 'f4', 'under 99%'])
      // said once: the file Save then writes says only what it says of its method
      const again = open(resaved(other))
      expect(again.notes).toEqual(other.notes.slice(0, -1))
      expect(again.report).toBe(saved(again))
    }
    // what belongs to how a rating was reached (the method's title for the metric) is this EASI's under
    // this EASI's method, and the file's under another
    const titled = (f: Obj) => { fileRows(f)[1].methodTitle = 'Another title' }
    expect(open(file(titled)).notes).toEqual(["The screening names or files Function 2 otherwise than this EASI's method does. The worksheet uses the method's, and saving writes that."])
    const kept = open(file((f) => { titled(f); f.toolData.method = { ...CURRENT, method_version: 'b2e3033116e3' } }))
    expect(kept.notes).toHaveLength(3)
    expect(kept.report).toBe(saved(kept))
    expect(rowsOf(kept)[1].methodTitle).toBe('Another title')
  })

  it('a row that names nothing in words is given the method\'s names', () => {
    const o = open(file((f) => { Object.assign(fileRows(f)[1], { functionName: { a: 1 }, name: 12, generatedRating: 'Excellent', rating: 'Excellent' }) }))
    expect(o.notes.join(' ')).toContain('("Excellent" for Function 2)')
    expect(o.notes.join(' ')).toContain('The screening names or files Function 2 otherwise')
    expect([rowsOf(o)[1].name, rowsOf(o)[1].functionName]).toEqual(['Metric 2', 'Function 2'])
  })

  it('every metric is counted: a row marked as left out, or as only a scenario marks one, is the screening\'s own', () => {
    const o = open(file((f) => {
      const rows = fileRows(f)
      rows[3].status = 'excluded'                                          // not rated, and hidden from the count
      rows[1].status = 'excluded'                                          // rated Fair, and hidden from the count
      rows[5].status = 'observed'
      rows[0].status = 'override'
    }))
    expect(o.notes).toEqual([
      'The screening marks Function 2 and Function 4 as left out of its count, which no screening here does. Open counts them with the rest, and saving writes that.',
      'The screening marks Function 1 and Function 6 as only a scenario marks a function: rated by hand, from an observation or from the cross-section. '
        + "Open shows them as the screening's own, and saving writes that.",
    ])
    expect(rowsOf(o).map((r) => r.status)).toEqual(['ok', 'ok', 'ok', 'unavailable', 'ok', 'ok', 'unavailable'])
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a row for a metric this EASI\'s method does not have is left out, under this method', () => {
    const edit = (f: Obj) => { fileRows(f).push({ ...row(4, null), metricId: 'old-metric', functionId: 'f9' }) }
    const o = open(file(edit))
    expect(o.notes).toEqual(['The screening holds a row for a metric this EASI\'s method does not have ("old-metric"). Open left it out, and saving writes the file without it.'])
    expect(rowsOf(o).map((r) => r.metricId)).toEqual(IDS)
    expect(open(resaved(o)).notes).toEqual([])
    const other = open(file((f) => { edit(f); f.toolData.method = { ...CURRENT, method_version: 'b2e3033116e3' } }))
    expect(other.notes).toHaveLength(3)
    expect(rowsOf(other)).toHaveLength(8)
  })
})

describe('a scenario\'s own entries', () => {
  it('a rating changed by hand that is none, or on a metric the screening lacks, is left out and named', () => {
    const text = file((f) => { Object.assign(state(f).overrides, { m2: 'Excellent', 'no-such-metric': 'Poor', m7: 'Good', m3: 7 }) })
    const o = open(text)
    expect(o.notes).toEqual(['Open left out 3 ratings changed by hand ("Excellent" for Function 2 in Reconnected reach, "Poor" for "no-such-metric" in Reconnected reach '
      + 'and 7 for Function 3 in Reconnected reach). '
      + 'A rating changed by hand is Good, Fair or Poor, on a metric the screening has. Saving writes the file without them.'])
    // one on a metric the screening could not rate is a rating by hand like any other
    expect(alt(o).overrides).toEqual({ m1: 'Poor', m7: 'Good' })
    // the reader's own copy is as the file has it
    expect((o.st.scenarios as Obj).items[1].state.overrides).toEqual({ m1: 'Poor', m2: 'Excellent', 'no-such-metric': 'Poor', m7: 'Good', m3: 7 })
    expect(o.scenarios).not.toBe(o.st.scenarios)
    expect(o.report).toBe(saved(o))
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a rating by hand on a metric this EASI\'s method does not have is left out alone', () => {
    // the screening has a row for it, unrated: the real scoring stops on such a rating. Under another
    // method the row stays the file's, and the rating by hand goes alone
    const o = open(file((f) => {
      fileRows(f).push({ ...row(4, null), metricId: 'old-metric', functionId: 'f9' })
      state(f).overrides['old-metric'] = 'Good'
      f.toolData.method = { ...CURRENT, method_version: 'b2e3033116e3' }
    }))
    expect(o.notes).toHaveLength(4)
    expect(o.notes[3]).toBe('Open left out a rating changed by hand ("Good" for "old-metric" in Reconnected reach). '
      + 'A rating changed by hand is Good, Fair or Poor, on a metric the screening has. Saving writes the file without it.')
    expect(alt(o).overrides).toEqual({ m1: 'Poor' })
    expect(alt(o).observed).toBeDefined()
  })

  it('an observation no EASI saves is left out and named, a whole or half-entered one is kept', () => {
    const o = open(file((f) => {
      state(f).observed = { [BANK_EROSION_ID]: { erodingBankPct: 'lots', armoredBankPct: 250 }, [CHANNEL_EVOL_ID]: { stageClass: 'Excellent', indicators: 'headcut at the bridge' } }
      f.scenarios.items[0].state.observed = { [BANK_EROSION_ID]: { erodingBankPct: 40 }, other: { anything: 1 } }
    }))
    expect(o.notes).toEqual(['Open left out 3 observations EASI could not have saved ("lots" for the eroding bank percentage in Reconnected reach, '
      + '250 for the armored bank percentage in Reconnected reach and "Excellent" for the observed channel class in Reconnected reach). '
      + 'A percentage is a number from 0 to 100, a channel class is Good, Fair or Poor, and the indicators are words. Saving writes the file without them.'])
    expect(alt(o).observed).toEqual({ [CHANNEL_EVOL_ID]: { indicators: 'headcut at the bridge' } })
    expect((o.scenarios as Obj).items[0].state.observed).toEqual({ [BANK_EROSION_ID]: { erodingBankPct: 40 }, other: { anything: 1 } })
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a part of a scenario that is not what EASI saves is left out and named', () => {
    const o = open(file((f) => { Object.assign(state(f), { overrides: ['Poor'], geomOwned: 'm1', geomReason: 7, xsSel: 'three', xsHeights: { bankfull_m: '1' } }) }))
    expect(o.notes).toEqual(['Open left out the ratings changed by hand of Reconnected reach, the cross-section record of Reconnected reach, '
      + 'the cross-section shown in Reconnected reach and the edited cross-section heights of Reconnected reach, which could not be used. '
      + 'Saving writes the file without what was left out.'])
    expect([alt(o).overrides, alt(o).geomOwned, alt(o).xsSel, alt(o).xsHeights]).toEqual([undefined, undefined, undefined, undefined])
    // with no record left, how one was made says nothing of any rating: it stays for the reader to settle
    expect(alt(o).geomReason).toBe(7)
    const whole = open(file((f) => { f.scenarios.items[1].state = 'nothing' }))
    expect(whole.notes).toEqual(['Open left out the entries of Reconnected reach, which could not be used. Saving writes the file without what was left out.'])
    // one part that is plural in itself reads right too
    const part = open(file((f) => { state(f).overrides = 'x' }))
    expect(part.notes).toEqual(['Open left out the ratings changed by hand of Reconnected reach, which could not be used. Saving writes the file without what was left out.'])
    expect(alt(whole)).toEqual({})
    expect(open(resaved(whole)).notes).toEqual([])
  })

  it('an entry this EASI does not have is said, since Save writes the file without it', () => {
    const o = open(file((f) => { Object.assign(state(f), { fieldVisit: '2027-01-04', ['x'.repeat(200)]: 1 }) }))
    expect(o.notes).toEqual([`Open did not read 2 entries this EASI does not have ("fieldVisit" in Reconnected reach and "${'x'.repeat(60)}..." in Reconnected reach). `
      + 'Saving writes the file without them.'])
    expect(Object.keys(alt(o)).sort()).toEqual(['geomReason', 'observed', 'overrides'])
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a metric\'s cross-section record that cannot be used goes alone, and its rating stays as one changed by hand', () => {
    const o = open(file((f) => {
      owned(f, 'm2', 'Good')                                           // as the card writes it
      owned(f, 'm3', 'Good')
      state(f).geomText.m3 = { 'x><img src=x onerror=alert(1)>': 'y' }   // text that is no text
      owned(f, BANK_EROSION_ID, 'Poor', { generatedRating: 'Good' })    // a record that gives another rating
      owned(f, CHANNEL_EVOL_ID, 'Poor', { inputs: 'x' })                // a record that cannot be read
      owned(f, 'm4', 'Fair')                                           // a metric the card does not rate
      state(f).geomOwned.push('m1', 'no-such-metric', 5)               // records with no rating of their own to carry
      delete state(f).overrides.m1
      state(f).geomReason = 'guessed'
    }))
    expect(o.notes).toEqual([
      'Open left out the cross-section records of Function 3 in Reconnected reach, Function 5 in Reconnected reach, Function 6 in Reconnected reach '
        + 'and Function 4 in Reconnected reach, which could not be used. Their ratings are kept as ratings changed by hand. Saving writes the file without the records.',
      'Open left out the cross-section record of Function 1 in Reconnected reach, the cross-section record of "no-such-metric" in Reconnected reach, '
        + 'the cross-section record of 5 in Reconnected reach and how the cross-section record of Reconnected reach was made, which could not be used. '
        + 'Saving writes the file without what was left out.',
    ])
    expect(alt(o).geomOwned).toEqual(['m2'])
    expect(Object.keys(alt(o).geomText)).toEqual(['m2'])
    expect(Object.keys(alt(o).geomScoring)).toEqual(['m2'])
    expect(alt(o).overrides).toEqual({ m2: 'Good', m3: 'Good', [BANK_EROSION_ID]: 'Poor', [CHANNEL_EVOL_ID]: 'Poor', m4: 'Fair' })
    expect(alt(o).geomReason).toBeUndefined()
    expect(open(resaved(o)).notes).toEqual([])
  })

  it('a cross-section record needs a cross-section in the screening to have come from', () => {
    // (the card makes a record from the section it shows: with none, the four metrics it rates could read
    // as rated from a section the site does not have)
    const none: EasiScoring = { ...scoring, hasSection: () => false }
    const text = file((f) => { owned(f, 'm2', 'Good'); owned(f, BANK_EROSION_ID, 'Poor') })
    expect(open(text).notes).toEqual([])
    const o = open(text, none)
    expect(o.notes).toEqual(['Open left out the cross-section records of Function 2 in Reconnected reach and Function 5 in Reconnected reach: '
      + 'the screening holds no cross-section for them to come from. Their ratings are kept as ratings changed by hand. Saving writes the file without the records.'])
    expect([alt(o).geomOwned, alt(o).geomText, alt(o).geomScoring]).toEqual([[], {}, {}])
    expect([alt(o).overrides.m2, alt(o).overrides[BANK_EROSION_ID]]).toEqual(['Good', 'Poor'])
    expect(open(resaved(o), none).notes).toEqual([])
    const one = open(file((f) => { owned(f, 'm2', 'Good') }), none)
    expect(one.notes).toEqual(['Open left out the cross-section record of Function 2 in Reconnected reach: the screening holds no cross-section for it to come from. '
      + 'Its rating is kept as a rating changed by hand. Saving writes the file without the record.'])
  })

  it('entries that stop the scoring are left out, the least of them that lets the rest score', () => {
    const obs = open(file((f) => { state(f).observed.stops = true }))
    expect(obs.notes).toEqual(['Open left out the observations for "stops" in Reconnected reach, which could not be used. Saving writes the file without what was left out.'])
    expect(Object.keys(alt(obs).observed)).toEqual([BANK_EROSION_ID, CHANNEL_EVOL_ID])
    expect(alt(obs).overrides).toEqual({ m1: 'Poor' })
    const geom = open(file((f) => { owned(f, 'm2', 'Good'); owned(f, 'm3', 'Fair', { stops: true }) }))
    expect(geom.notes).toEqual(['Open left out the cross-section record of Function 3 in Reconnected reach, which could not be used. Saving writes the file without what was left out.'])
    expect(alt(geom).geomOwned).toEqual(['m2'])
    expect(alt(geom).overrides).toEqual({ m1: 'Poor', m2: 'Good', m3: 'Fair' })
    expect(alt(geom).observed).toBeDefined()
    // a rating by hand the scoring stops on goes alone
    const stopsOn: EasiScoring = { ...scoring, scoredFor: (r, st) => {
      if (isObj(st) && isObj(st.overrides) && st.overrides.m3 === 'Good') throw new Error('cannot score that rating')
      return scoring.scoredFor(r, st)
    } }
    const one = open(file((f) => { state(f).overrides.m3 = 'Good' }), stopsOn)
    expect(one.notes).toEqual(['Open left out the rating changed by hand for Function 3 in Reconnected reach, which could not be used. Saving writes the file without what was left out.'])
    expect(alt(one).overrides).toEqual({ m1: 'Poor' })
    // and when no one part lets the rest score, the scenario's entries all go
    const all = open(file((f) => { f.scenarios.items[0].state = {} }), { ...scoring, scoredFor: (r, st) => {
      if (isObj(st) && Object.keys(st).length) throw new Error('cannot score')
      return scoring.scoredFor(r, st)
    } })
    expect(all.notes).toEqual(['Open left out the entries of Reconnected reach, which could not be used. Saving writes the file without what was left out.'])
    expect(alt(all)).toEqual({})
    // what is handed to the worksheet scores
    for (const o of [obs, geom]) expect(() => scoring.scoredFor(o.report as Obj, alt(o))).not.toThrow()
  })

  it('only the scenarios the reader took are looked at', () => {
    const o = open(file((f) => {
      f.scenarios.items.push({ id: 's2', name: 'Second copy', description: '', state: { overrides: { m2: 'Excellent' }, observed: { [BANK_EROSION_ID]: { erodingBankPct: 'lots' } } } })
    }))
    expect(o.notes).toHaveLength(1)
    expect(o.notes[0]).toContain('"Second copy" has the id of an earlier scenario')
    expect(o.scenarios).toBe(o.st.scenarios)
  })

  it('a note that is not text is named', () => {
    const o = open(file((f) => { Object.assign(f.toolData.notes, { m2: 12, m3: null, m4: '   ' }) }))
    expect(o.notes).toEqual(['Open left out a note that is not text (Function 2). Saving writes the file without it.'])
    expect(open(resaved(o)).notes).toEqual([])
  })
})

describe('what Open says', () => {
  const damaged = (f: Obj) => {
    f.toolData.screening.report.ecosystemConditionIndex = 0.99
    const rows = fileRows(f)
    rows[1].generatedRating = 'Excellent'
    rows[2].rating = 'Good'
    rows[4].functionScore = 1
    rows[5].valueText = 7
    rows[0].scoring = []
    ;(rows as unknown[]).push('x', row(3, 'Good'))
    Object.assign(state(f).overrides, { m2: 'Excellent', nope: 'Good' })
    state(f).observed[BANK_EROSION_ID].erodingBankPct = 'lots'
    owned(f, 'm3', 'Good', { generatedRating: 'Poor' })
    Object.assign(state(f), { later: 1, xsSel: -1 })
    f.toolData.notes.m2 = 12
    f.scenarios.items[0].state = 5
  }

  it('is in plain sentences, each said once', () => {
    for (const method of [CURRENT, {}, { ...CURRENT, method_version: 'b2e3033116e3' }, { ...CURRENT, criteria_set: 'national' }]) {
      const o = open(file((f) => { damaged(f); f.toolData.method = method }))
      expect(o.notes.length).toBeGreaterThanOrEqual(10)
      expect(new Set(o.notes).size).toBe(o.notes.length)
      for (const n of o.notes) {
        expect(n).not.toMatch(/[\u2014\u2013]/)
        expect(n.endsWith('.')).toBe(true)
        expect(n).not.toMatch(/undefined|\[object|NaN|  /)
        expect(n.length).toBeLessThan(900)
      }
      expect(parseJson(JSON.stringify(o.scenarios))).toBeTruthy()
    }
  })

  it('is said once: the file Save then writes opens with no more than its method to say', () => {
    const same = open(file(damaged))
    expect(open(resaved(same)).notes).toEqual([])
    // a screening under another method keeps what the file says of it, and that is said at each Open
    for (const method of [{}, { ...CURRENT, method_version: 'b2e3033116e3' }, { ...CURRENT, criteria_set: 'national' }]) {
      const first = open(file((f) => { damaged(f); f.toolData.method = method }))
      const again = open(resaved(first))
      expect(again.standing).toBe(first.standing)
      expect(again.notes).toEqual(first.notes.slice(0, first.standing === 'another' ? 3 : 1))
      expect(open(resaved(again)).notes).toEqual(again.notes)
    }
  })
})
