// EASI's Open under its real scoring method (session/easiOpened.ts with session/easi.ts easiScoring), and
// the worksheet's own Save after it: a screening the Shiny EASI made (fixtures/easi_pdf,
// parity/make_easi_pdf_fixtures.py) saved as the tool saves it, opened, saved and opened again.
//
// * a file EASI wrote opens with nothing said and saves as it was, with a real cross-section record
//   (assess.ts rateMetricsFromStages) and real observations among its entries;
// * what Open puts right or leaves out is said once: the file Save then writes opens with nothing more
//   to say, or with only what the file says of its method;
// * nothing a file holds becomes markup;
// * every metric is counted, whatever a file says of its rows, and a file whose entries would stop a
//   card, the report or an export is found before Open changes anything (the worksheet's drawCheck).
//
// The method is the library's own files (tests/easiMethod.ts), so these run with no data layout.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { outputHtml } from '../src/app/htm'
import { parseJson } from '../src/app/pyjson'
import { dump, easiScoring, load } from '../src/session/easi'
import { BANK_EROSION_ID, CHANNEL_EVOL_ID, easiOpened } from '../src/session/easiOpened'
import { ENTRENCHMENT_ID, FLOODPLAIN_ENGAGEMENT_ID } from '../src/tools/easi/adapters'
import { rateMetricsFromStages, ratingScore } from '../src/tools/easi/assess'
import { buildCsv, buildGeojson, summaryPairs } from '../src/tools/easi/exports'
import { scoringMethod, scoringMethodText } from '../src/tools/easi/identity'
import { functions, metricsById, PIN } from '../src/tools/easi/method'
import { reportBody } from '../src/tools/easi/report'
import { haveMethod, loadLibraryMethod } from './easiMethod'

type Obj = Record<string, any>
const FIX = join(__dirname, 'fixtures', 'easi_pdf')
const IMPERVIOUS = 'catchment-hydrology-impervious-surface-cover'

// the worksheet registers its downloads and listens for the page's clicks: a page that holds nothing
const el = (): Obj => ({ addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {}, querySelector: () => null, querySelectorAll: () => [],
  setAttribute() {}, classList: { add() {}, remove() {}, contains: () => false }, style: {}, innerHTML: '', textContent: '' })
const page = { addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: () => el(), body: el(), documentElement: el() }

let EasiWorksheet: any
let screened: any
let drawCheck: any

/** The screening of the fixture's first site, as the page holds one (the report's own additions taken off). */
function screening(): { delin: Obj, report: Obj } {
  const k = parseJson(readFileSync(join(FIX, 'f0s0.json'), 'utf8'))
  const report: Obj = k.result.report
  for (const r of report.metricRows) delete r.userNote
  return { delin: { delineation: k.result.delineation }, report }
}

const blank = (): Obj => ({ overrides: {}, observed: {}, geomOwned: [], geomText: {}, geomScoring: {}, geomReason: 'edited', xsSel: null, xsHeights: null })

/** A scenario as the worksheet leaves one: a rating changed by hand, the cross-section card moved to
 * another section (its record for each metric it rates) and both observations entered. */
function worked(): Obj {
  const { report } = screening()
  const sel = 6
  const block = report.crossSection.candidates[sel]
  const derived = rateMetricsFromStages(block, block.bankfull_stage, block.floodplain_stage, 'scrolled', report.strata ?? null)
  const st = blank()
  st.overrides[IMPERVIOUS] = 'Poor'
  for (const [mid, inf] of Object.entries(derived)) {
    st.overrides[mid] = inf.rating
    st.geomOwned.push(mid)
    st.geomText[mid] = inf.valueText
    st.geomScoring[mid] = inf.scoring
  }
  st.geomOwned.sort()
  st.observed = { [BANK_EROSION_ID]: { erodingBankPct: 35, armoredBankPct: 10 }, [CHANNEL_EVOL_ID]: { stageClass: 'Fair', indicators: 'headcut at the bridge, 2026 survey' } }
  return Object.assign(st, { geomReason: 'scrolled', xsSel: sel })
}

/** The file Save writes for the screening with Existing Conditions and one alternative. */
function fileText(state: Obj = worked(), notes: Obj = { [IMPERVIOUS]: 'Mapped from the 2024 imagery.' }): string {
  const { delin, report } = screening()
  const scenarios = { version: 1, active: 's2', next: 3, items: [
    { id: 'existing', name: 'Existing Conditions', description: '', state: blank() },
    { id: 's2', name: 'Reconnected reach', description: 'The levee set back.', state },
  ] }
  return dump(delin, { delineation: { huc12: delin.delineation.huc12 ?? null }, report }, notes, scoringMethod(), scenarios)
}

/** The same file with something changed by hand. */
function edited(change: (f: Obj) => void, state: Obj = worked()): string {
  const f = JSON.parse(fileText(state))
  change(f)
  return JSON.stringify(f)
}
const rowsIn = (f: Obj): Obj[] => f.toolData.screening.report.metricRows
const rowOf = (f: Obj, mid: string): Obj => rowsIn(f).find((r) => r.metricId === mid) as Obj
const alt = (f: Obj): Obj => f.scenarios.items[1].state

/** Open as the tool opens (tool.ts openEasi): the reader, then what Open settles. */
function open(text: string) {
  const st = load(text)
  return { st, ...easiOpened(text, st, easiScoring()) }
}
type Opened = ReturnType<typeof open>

/** The worksheet a file opens onto. */
function worksheet(o: Opened): any {
  const under = ['another', 'unnamed', 'another-package'].includes(o.standing) ? { standing: o.standing, method: o.st.method } : null
  const ws = new EasiWorksheet({ data: {}, step: () => 'assess', delin: () => null, setStep: () => {} })
  ws.restore(screened(o.st.delineation, (o.st.screening as Obj).huc12 ?? null, o.report ?? (o.st.screening as Obj).report), o.st.notes, o.scenarios, under)
  return ws
}
const save = (o: Opened): string => worksheet(o).saveText(o.st.delineation)
const undated = (text: string): string => text.replace(/"savedAt": "[^"]*"/, '"savedAt": ""')

/** Every function's card, the list, the rail, the report and the exports of a worksheet, as markup and text. */
function drawn(ws: any): string {
  const parts: string[] = []
  functions().forEach((_, i) => {
    ws.currentFn = i
    parts.push(outputHtml(ws.panel()), outputHtml(ws.criteriaOut()), outputHtml(ws.bodyOut()))
  })
  parts.push(outputHtml(ws.nav()), outputHtml(ws.rail()))
  const res = ws.exportResult()
  parts.push(outputHtml(reportBody(res, {}, null, () => null, '')), buildCsv(res), buildGeojson(res))
  return parts.join('\n')
}
/** No tag or handler a file could bring reaches the page. */
function clean(html: string): void {
  expect(html).not.toMatch(/<img[^>]*onerror|<script|onmouseover=|onerror=|javascript:/i)
}

describe.skipIf(!haveMethod)("EASI's Open under its real method", () => {
  beforeAll(async () => {
    vi.stubGlobal('document', page)
    vi.stubGlobal('addEventListener', () => {})
    vi.stubGlobal('removeEventListener', () => {})
    vi.stubGlobal('window', globalThis)
    await loadLibraryMethod()
    ;({ EasiWorksheet, screened, drawCheck } = await import('../src/tools/easi/worksheet'))
  }, 120_000)
  afterAll(() => vi.unstubAllGlobals())

  it('scores with the adopted method', () => {
    expect(scoringMethod().method_version).toBe(PIN.methodVersion)
    expect(Object.keys(metricsById())).toHaveLength(20)
    // the cross-section card rates the metrics Open takes a record for, and no other
    const { report } = screening()
    const rated = new Set<string>()
    for (const block of report.crossSection.candidates) {
      for (const mid of Object.keys(rateMetricsFromStages(block, block.bankfull_stage, block.floodplain_stage, 'scrolled', report.strata ?? null))) rated.add(mid)
    }
    expect([...rated].sort()).toEqual([...easiScoring().xsMetrics].sort())
    expect(easiScoring().xsMetrics).toEqual([ENTRENCHMENT_ID, FLOODPLAIN_ENGAGEMENT_ID, BANK_EROSION_ID, CHANNEL_EVOL_ID])
    // each row of a screening carries the numbers its rating gives
    for (const r of report.metricRows) expect(ratingScore(r.metricId, r.rating), r.metricId).toEqual({ index: r.index, functionScore: r.functionScore })
  })

  it('a file EASI wrote opens with nothing said, draws, and saves as it was', () => {
    const text = fileText()
    const o = open(text)
    expect(o.notes).toEqual([])
    expect(o.standing).toBe('same')
    expect(o.scenarios).toBe(o.st.scenarios)
    expect(o.report).toBe((o.st.screening as Obj).report)
    const ws = worksheet(o)
    const sc = ws.scored()
    const status = (mid: string) => sc.metricRows.find((r: Obj) => r.metricId === mid).status
    expect([status(IMPERVIOUS), status(ENTRENCHMENT_ID), status(BANK_EROSION_ID), status(CHANNEL_EVOL_ID)]).toEqual(['override', 'xs-derived', 'observed', 'observed'])
    expect(() => drawn(ws)).not.toThrow()
    expect(undated(ws.saveText(o.st.delineation))).toBe(undated(text))
    // and with nothing entered at all
    const bare = fileText(blank(), {})
    expect(open(bare).notes).toEqual([])
    expect(undated(save(open(bare)))).toBe(undated(bare))
  })

  it('refuses a screening it cannot score, as the reader always has', () => {
    const text = edited((f) => { rowsIn(f)[0].metricId = 'a-metric-of-another-method' })
    expect(() => load(text)).toThrow('the saved screening cannot be scored.')
  })

  it('says a changed number once: Save writes what the ratings give', () => {
    const text = edited((f) => {
      f.toolData.screening.report.ecosystemConditionIndex = 0.99
      rowOf(f, IMPERVIOUS).functionScore = 2
    })
    const o = open(text)
    expect(o.notes).toHaveLength(2)
    expect(o.notes[0]).toBe('The file was saved with an index of 0.99 where this EASI gives 0.67. The worksheet shows what the ratings give, and saving writes that.')
    expect(o.notes[1]).toBe('The screening holds a score that is not what its rating gives (a function score of 2 for Catchment hydrology, where the rating gives 13). '
      + 'The worksheet shows what the rating gives, and saving writes that.')
    const saved = save(o)
    const f = JSON.parse(saved)
    expect(f.toolData.screening.report.ecosystemConditionIndex).toBe(0.67)
    expect(rowOf(f, IMPERVIOUS).functionScore).toBe(13)
    expect(f.toolData.method.method_version).toBe(PIN.methodVersion)
    const again = open(saved)
    expect(again.notes).toEqual([])
    expect(undated(save(again))).toBe(undated(saved))
    // and the file is then the one EASI would have written for these ratings
    expect(JSON.parse(saved).toolData.screening.report).toEqual(JSON.parse(fileText()).toolData.screening.report)
  })

  it('takes no markup from a screening row, and shows a row it cannot read as blank', () => {
    const text = edited((f) => {
      Object.assign(rowOf(f, IMPERVIOUS), { valueText: { 'x><img src=x onerror=alert(1)>': 'y' }, generatedValueText: { onmouseover: 'alert(1)' }, anchorNote: 12 })
      rowOf(f, ENTRENCHMENT_ID).scoring.inputs = 'x'
      rowOf(f, FLOODPLAIN_ENGAGEMENT_ID).generatedRating = { onmouseover: 'alert(1)' }
    })
    const o = open(text)
    expect(o.notes.join(' ')).toContain('not text where EASI writes text (the desktop evidence of Catchment hydrology, the evidence of Catchment hydrology and an entry of Catchment hydrology)')
    expect(o.notes.join(' ')).toContain("Open left out the screening's scoring record of Floodplain connectivity, which could not be read.")
    expect(o.notes.join(' ')).toContain('The screening holds a rating EASI does not have (an object for High flow dynamics)')
    const ws = worksheet(o)
    const html = drawn(ws)
    clean(html)
    const again = open(save(o))
    expect(again.notes).toEqual([])
    // even with no check before it, the page writes no attribute or tag a file brings
    const raw = load(text)
    const unchecked = new EasiWorksheet({ data: {}, step: () => 'assess', delin: () => null, setStep: () => {} })
    unchecked.restore(screened(raw.delineation, null, (raw.screening as Obj).report), {}, raw.scenarios, null)
    const cards = functions().map((_, i) => {
      unchecked.currentFn = i
      return outputHtml(unchecked.panel())
    }).join('\n')
    clean(cards)
  })

  for (const [what, change, said] of [
    ['a text that is no text', (st: Obj) => { st.geomText[ENTRENCHMENT_ID] = true }, 'Floodplain connectivity'],
    ['a text that is an object', (st: Obj) => { st.geomText[ENTRENCHMENT_ID] = { 'x><img src=x onerror=alert(1)>': '' } }, 'Floodplain connectivity'],
    ['inputs that are no list', (st: Obj) => { st.geomScoring[ENTRENCHMENT_ID].inputs = 'x' }, 'Floodplain connectivity'],
    ['a rating that is a number', (st: Obj) => { st.geomScoring[ENTRENCHMENT_ID].generatedRating = 99 }, 'Floodplain connectivity'],
    ['a rating that is an object', (st: Obj) => { st.geomScoring[ENTRENCHMENT_ID].generatedRating = { onmouseover: 'alert(1)' } }, 'Floodplain connectivity'],
    ['another rating than the one shown', (st: Obj) => { st.overrides[FLOODPLAIN_ENGAGEMENT_ID] = st.overrides[FLOODPLAIN_ENGAGEMENT_ID] === 'Good' ? 'Poor' : 'Good' }, 'High flow dynamics'],
  ] as [string, (st: Obj) => void, string][]) {
    it(`a cross-section record with ${what} goes alone, and its rating stays`, () => {
      const text = edited((f) => change(alt(f)))
      const before = JSON.parse(text).scenarios.items[1].state
      const o = open(text)
      expect(o.notes).toEqual([`Open left out the cross-section record of ${said} in Reconnected reach, which could not be used. `
        + 'Its rating is kept as a rating changed by hand. Saving writes the file without the record.'])
      const st = (o.scenarios as Obj).items[1].state
      const gone = said === 'High flow dynamics' ? FLOODPLAIN_ENGAGEMENT_ID : ENTRENCHMENT_ID
      expect(st.overrides).toEqual(before.overrides)
      expect(st.observed).toEqual(before.observed)
      expect(st.geomOwned).toEqual(before.geomOwned.filter((m: string) => m !== gone))
      expect(Object.keys(st.geomText)).toEqual(Object.keys(before.geomText).filter((m) => m !== gone))
      const ws = worksheet(o)
      const row = ws.scored().metricRows.find((r: Obj) => r.metricId === gone)
      expect([row.status, row.rating]).toEqual(['override', before.overrides[gone]])
      clean(drawn(ws))
      expect(open(save(o)).notes).toEqual([])
    })
  }

  it('counts a metric the file has no row for as not rated, on the page and in the report', () => {
    const text = edited((f) => { rowsIn(f).splice(rowsIn(f).findIndex((r) => r.metricId === IMPERVIOUS), 1) }, blank())
    const o = open(text)
    expect(o.notes).toHaveLength(2)
    // (the index is the same to two places without that function: the physical sub-index is what differs)
    expect(o.notes[0]).toBe('The file was saved with a physical sub-index of 0.65 where this EASI gives 0.63. The worksheet shows what the ratings give, and saving writes that.')
    expect(o.notes[1]).toBe('The screening has no row for Catchment hydrology. Open added one with no rating, so the function is counted as not rated, and saving writes that.')
    // the row is where a screening writes it, and reads as one it could not rate
    const rows = (o.report as Obj).metricRows as Obj[]
    expect(rows.map((r) => r.metricId)).toEqual(Object.keys(metricsById()))
    const added = rows.find((r) => r.metricId === IMPERVIOUS) as Obj
    expect([added.rating, added.generatedRating, added.functionScore, added.status, added.valueText]).toEqual([null, null, null, 'unavailable', 'not available'])
    const ws = worksheet(o)
    const pairs = new Map(summaryPairs(ws.exportResult()))
    expect(pairs.get('Metrics rated')).toBe('19/20')
    expect(pairs.get('Coverage status')).toBe('Partial screening coverage')
    expect(outputHtml(ws.rail())).toContain('19 / 20 functions computed')
    expect(() => drawn(ws)).not.toThrow()
    const saved = save(o)
    expect(JSON.parse(saved).toolData.screening.report.metricRows).toHaveLength(20)
    expect(open(saved).notes).toEqual([])
  })

  it('counts every metric, whatever a file says of its rows', () => {
    const WQ = 'water-and-soil-quality-regulatory-impairment-status-305b-303d-tmdl'
    // four rows not rated and marked as left out: the reviewer's case, where the report read as complete
    const unrated = [ENTRENCHMENT_ID, FLOODPLAIN_ENGAGEMENT_ID, BANK_EROSION_ID, CHANNEL_EVOL_ID]
    const text = edited((f) => {
      for (const mid of unrated) Object.assign(rowOf(f, mid), { rating: null, generatedRating: null, index: null, functionScore: null, status: 'excluded' })
      rowOf(f, IMPERVIOUS).status = 'observed'
    }, blank())
    const o = open(text)
    expect(o.notes.join(' ')).toContain('as left out of its count, which no screening here does. Open counts them with the rest, and saving writes that.')
    expect(o.notes.join(' ')).toContain("The screening marks Catchment hydrology as only a scenario marks a function")
    const ws = worksheet(o)
    const pairs = new Map(summaryPairs(ws.exportResult()))
    expect(pairs.get('Metrics rated')).toBe('16/20')
    expect(pairs.get('Coverage status')).toBe('Partial screening coverage')
    expect(outputHtml(ws.rail())).toContain('16 / 20 functions computed')
    expect(open(save(o)).notes).toEqual([])
    // two rows with their names exchanged: the report names each rating by the method's own names
    const swapped = open(edited((f) => {
      const [a, b] = [rowOf(f, WQ), rowOf(f, IMPERVIOUS)]
      for (const key of ['name', 'functionName', 'discipline']) [a[key], b[key]] = [b[key], a[key]]
    }, blank()))
    expect(swapped.notes).toEqual(["The screening names or files Catchment hydrology and Water & soil quality otherwise than this EASI's method does. "
      + "The worksheet uses the method's, and saving writes that."])
    const rows = (swapped.report as Obj).metricRows as Obj[]
    expect(rows.find((r) => r.metricId === IMPERVIOUS)!.functionName).toBe('Catchment hydrology')
    expect(open(save(swapped)).notes).toEqual([])
    // totals the worksheet never reads are the ratings' too
    const totals = open(edited((f) => {
      Object.assign(f.toolData.screening.report, { computedCount: 3, selectedCount: 99, totalCount: 7 })
      f.toolData.screening.report.coverage.statusMessage = 'Field validated'
    }, blank()))
    expect(totals.notes).toEqual(["The file's own totals for its screening, its counts and its coverage among them, are not what its ratings give. "
      + 'The worksheet shows what the ratings give, and saving writes that.'])
    const saved = JSON.parse(save(totals)).toolData.screening.report
    expect([saved.computedCount, saved.selectedCount, saved.totalCount, saved.coverage.statusMessage])
      .toEqual([20, 20, 20, 'Complete screening coverage (includes proxy-derived ratings)'])
    // the count of the method's metrics alone
    const total = open(edited((f) => { f.toolData.screening.report.totalCount = 3 }, blank()))
    expect(total.notes).toEqual(totals.notes)
    expect(JSON.parse(save(total)).toolData.screening.report.totalCount).toBe(20)
    expect(open(save(total)).notes).toEqual([])
    expect(open(save(totals)).notes).toEqual([])
  })

  it('counts the coverage by this EASI\'s functions, whatever method the file names', () => {
    // four metrics not rated, as a screening writes one it could not rate
    const part = (f: Obj): Obj[] => rowsIn(f).slice(4, 8)
    const unrate = (f: Obj): void => {
      for (const r of part(f)) Object.assign(r, { generatedRating: null, rating: null, index: null, functionScore: null, status: 'unavailable', scoring: null })
    }
    const coverage = (o: Opened): Obj => worksheet(o).exportResult().report.coverage
    for (const method of [{}, { ...scoringMethod(), method_version: 'b2e3033116e3' }, { ...scoringMethod(), criteria_set: 'national' }]) {
      const asWritten = open(edited((f) => { unrate(f); f.toolData.method = method }, blank()))
      // the same file with each unrated row filed under no function of this EASI's, which would take it out
      // of every outcome's coverage
      const hidden = open(edited((f) => { unrate(f); f.toolData.method = method; for (const r of part(f)) r.functionId = 'none' }, blank()))
      expect(coverage(asWritten).overall).toMatchObject({ rated: 16, selected: 20 })
      expect(Object.values(coverage(asWritten).outcomes as Obj).some((x: Obj) => x.fraction < 1)).toBe(true)
      expect(coverage(hidden)).toEqual(coverage(asWritten))
      expect(hidden.notes.at(-1)).toContain('names or files')
      expect(hidden.notes.slice(0, -1)).toEqual(asWritten.notes)
    }
  })

  it('finds a file it could not show before Open changes anything', () => {
    const check = (text: string): void => {
      const o = open(text)
      drawCheck(screened(o.st.delineation, null, o.report), o.st.notes, o.scenarios, null)
    }
    expect(() => check(fileText())).not.toThrow()
    // a value of the wrong kind where Open holds nothing to anything: a card, the report or an export stops
    expect(() => check(edited((f) => { rowOf(f, IMPERVIOUS).methodCriteria.automated = 5 }))).toThrow()
    expect(() => check(edited((f) => { f.toolData.screening.report.basin.rows = 7 }))).toThrow()
    expect(() => check(edited((f) => { f.toolData.screening.report.crossSection.candidates[6].entrenchment_ratio = 'x' }))).toThrow()
    // the check changes nothing: the worksheet that is on the page keeps its own downloads and state
    const ws = worksheet(open(fileText()))
    const before = ws.saveText({})
    check(fileText(blank(), {}))
    expect(ws.saveText({}).replace(/"savedAt": "[^"]*"/, '')).toBe(before.replace(/"savedAt": "[^"]*"/, ''))
    // nor anything of what it is given: the screening, the notes and the scenarios are the same objects
    // the worksheet on the page is restored from next, and that worksheet then saves the file as it was
    const text = fileText()
    const o = open(text)
    const base = screened(o.st.delineation, (o.st.screening as Obj).huc12 ?? null, o.report ?? (o.st.screening as Obj).report)
    const given = JSON.stringify([base, o.st.notes, o.scenarios])
    drawCheck(base, o.st.notes, o.scenarios, null)
    expect(JSON.stringify([base, o.st.notes, o.scenarios])).toBe(given)
    const onPage = new EasiWorksheet({ data: {}, step: () => 'assess', delin: () => null, setStep: () => {} })
    onPage.restore(base, o.st.notes, o.scenarios, null)
    expect(undated(onPage.saveText(o.st.delineation))).toBe(undated(text))
    // and it asks the page for nothing: no element is read, so no notice of the page's is taken away (the
    // delineation's progress notice has the id a screening's has)
    const asked: string[] = []
    const was = page.getElementById
    page.getElementById = ((id: string) => { asked.push(id); return null }) as typeof page.getElementById
    try {
      check(text)
    } finally {
      page.getElementById = was
    }
    expect(asked).toEqual([])
    // what the last screening on the page found of the grid's coverage is not said of an opened file
    onPage.xsUnpublished = true
    onPage.restore(base, o.st.notes, o.scenarios, null)
    expect(onPage.xsUnpublished).toBe(false)
  })

  it('leaves out one entry of a scenario and keeps the rest', () => {
    const text = edited((f) => {
      // a metric of another method's screening, unrated: a rating by hand on it stops the real scoring
      rowsIn(f).push({ metricId: 'a-metric-of-another-method', functionId: 'x', name: 'Old metric', rating: null, generatedRating: null, status: 'unavailable' })
      Object.assign(alt(f).overrides, { 'a-metric-of-another-method': 'Good', [IMPERVIOUS]: 'Excellent' })
      alt(f).observed[BANK_EROSION_ID].erodingBankPct = 'lots'
    })
    const before = JSON.parse(text).scenarios.items[1].state
    const o = open(text)
    expect(o.notes).toEqual([
      'The screening holds a row for a metric this EASI\'s method does not have ("a-metric-of-another-method"). Open left it out, and saving writes the file without it.',
      'Open left out 2 ratings changed by hand ("Excellent" for Catchment hydrology in Reconnected reach and "Good" for "a-metric-of-another-method" in Reconnected reach). '
        + 'A rating changed by hand is Good, Fair or Poor, on a metric the screening has. Saving writes the file without them.',
      'Open left out an observation EASI could not have saved ("lots" for the eroding bank percentage in Reconnected reach). '
        + 'A percentage is a number from 0 to 100, a channel class is Good, Fair or Poor, and the indicators are words. Saving writes the file without it.',
    ])
    const st = (o.scenarios as Obj).items[1].state
    expect(st.geomOwned).toEqual(before.geomOwned)
    expect(Object.keys(st.overrides).sort()).toEqual(Object.keys(before.overrides).filter((m) => m !== 'a-metric-of-another-method' && m !== IMPERVIOUS).sort())
    expect(st.observed[CHANNEL_EVOL_ID]).toEqual(before.observed[CHANNEL_EVOL_ID])
    expect(st.observed[BANK_EROSION_ID]).toEqual({ armoredBankPct: 10 })
    expect(() => drawn(worksheet(o))).not.toThrow()
    expect(open(save(o)).notes).toEqual([])
  })

  it('keeps what a file says of another method, on the page, in Save and in the report', () => {
    const old = { method_version: 'b2e3033116e3', alternative_id: 'alternative-2', alternative_name: 'Alternative 2', criteria_set: 'regional',
      package: { method_id: 'easi-screening', version: 1, label: 'Alternative 2', package_digest: 'sha256:0000' } }
    const mine = scoringMethodText()
    for (const [method, standing, line] of [
      [old, 'another', `Screening ratings and their scores: Alternative 2 (method b2e3033116e3), method package easi-screening v1. `],
      [{}, 'unnamed', 'Screening ratings and their scores: the file does not name their scoring method. '],
      [{ ...scoringMethod(), criteria_set: 'national' }, 'another-package',
        'Screening ratings and their scores: this method, as the file names it with another package, alternative or criteria set. '],
    ] as [Obj, string, string][]) {
      const text = edited((f) => { f.toolData.method = method; f.toolData.screening.report.ecosystemConditionIndex = 0.41 })
      const o = open(text)
      expect(o.standing).toBe(standing)
      expect(o.notes.join(' ')).toContain('The file was saved with an index of 0.41 where this EASI gives 0.67.')
      // the screening did not run under this EASI's method: its own numbers stay the file's
      expect(o.report).toBe((o.st.screening as Obj).report)
      const ws = worksheet(o)
      const res = ws.exportResult()
      const pairs = new Map(summaryPairs(res))
      expect(pairs.get('Scoring method')).toBe(`${line}Index, sub-indices and any rating from an observation: ${mine}`)
      // the file does not say what code gathered its evidence
      expect(pairs.has('Evidence acquisition code')).toBe(false)
      const summary = JSON.parse(buildGeojson(res)).features[0].properties
      expect(summary.ratings_method).toEqual(method)
      expect(summary.scoring_method.method_version).toBe(PIN.methodVersion)
      expect('acquisition_digest' in summary.scoring_method).toBe(false)
      const saved = save(o)
      expect(JSON.parse(saved).toolData.method).toEqual(method)
      expect(JSON.parse(saved).toolData.screening.report.ecosystemConditionIndex).toBe(0.41)
      // said again at each Open, in the same words, and nothing else
      expect(open(saved).notes).toEqual(o.notes)
    }
    // a screening run here names this EASI's method and the code that gathered its evidence
    const here = new Map(summaryPairs(worksheet(open(fileText())).exportResult()))
    expect(here.get('Scoring method')).toBe(mine)
    expect(here.has('Evidence acquisition code')).toBe(true)
  })
})
