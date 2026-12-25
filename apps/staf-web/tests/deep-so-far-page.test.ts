// A score so far, where the app itself makes it: what DEEP's worksheet draws and writes, what its
// comparison of scenarios states, and what its completed workbook says (tools/deep/worksheet.ts,
// workbook.ts). deep-so-far.test.ts holds the rule and each part on its own; this holds that the app's
// own paths carry it, so that the mark cannot go missing from the page with the parts still right.
//
// The assessments and the calculator are the library's own files (apps/library), skipped where that
// folder is not.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, type Mock, vi } from 'vitest'
import * as htm from '../src/app/htm'
import { parseJson, pyCopy, pySet } from '../src/app/pyjson'
import { readZip } from '../src/files/zip'
import { dump, load } from '../src/session/deep'
import { comparisonTable, railDelta } from '../src/shared/scenarios'
import { indexClaim, measuredFromState, scoreSite, scoreSiteSoFar } from '../src/tools/deep/method'
import * as report from '../src/tools/deep/report'

// the worksheet's own outputs, kept as it makes them (each still made by the real function)
vi.mock('../src/app/htm', async (original) => {
  const m = await original<typeof import('../src/app/htm')>()
  return { ...m, outputHtml: vi.fn(m.outputHtml) }
})
vi.mock('../src/tools/deep/report', async (original) => {
  const m = await original<typeof import('../src/tools/deep/report')>()
  return { ...m, buildCsv: vi.fn(m.buildCsv), buildGeojson: vi.fn(m.buildGeojson) }
})

type Obj = Record<string, any>
const LIB = join(__dirname, '..', '..', 'library', 'assessments')
const NEH = 'northeastern-highlands'
const have = existsSync(join(LIB, NEH, 'v10', 'assessment.deep.json')) && existsSync(join(LIB, NEH, 'v10', 'calculator.xlsx'))

function published(id: string, version: number): Obj {
  const out = pyCopy(parseJson(readFileSync(join(LIB, id, `v${version}`, 'assessment.deep.json'), 'utf8')))
  pySet(out, 'version', version)
  out.lifecycle = 'preliminary'
  out.assessmentRef = `${id}@v${version}`
  return out
}

const xsOf = (m: Obj): number[] => ((m.curveLayers?.[0]?.points ?? m.curve?.points ?? []) as Obj[]).filter((p) => typeof p.x === 'number').map((p) => p.x)

/** A value for every metric of a bundle: a point of its own curve's range (``at`` of the way along it). */
function values(bundle: Obj, at = 0.4): Obj {
  const out: Obj = {}
  for (const fn of bundle.metricsByFunction) {
    for (const m of fn.metrics ?? []) {
      const xs = xsOf(m)
      const rec: Obj = { origin: 'field' }
      pySet(rec, 'value', Number((Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * at).toPrecision(4)), true)
      out[m.metricId] = rec
    }
  }
  return out
}

/** The same values with every entry of every second function taken out. */
function half(bundle: Obj, state: Obj): Obj {
  const out = { ...state }
  bundle.metricsByFunction.forEach((fn: Obj, i: number) => { if (i % 2 === 1) for (const m of fn.metrics ?? []) delete out[m.metricId] })
  return out
}

const DELIN = (): Obj => parseJson('{"delineation":{"gnis_name":"Mink Brook","snapped_lat":43.68913,"snapped_lon":-72.255669,"comid":9327034,'
  + '"huc8":"01080104","drainage_area_sqkm":47.3,"reach_length_ft":1000.0,"stream_order":3}}')
const REGION = { level3: { code: '58', name: 'Northeastern Highlands' }, state: { code: 'NH', abbr: 'NH', name: 'New Hampshire' } }
const render = (...t: any[]) => new htm.TagList(...t).render()
const app = (b: Obj, state: Obj) => scoreSiteSoFar(b, measuredFromState(state))[0]
const python = (b: Obj, state: Obj) => scoreSite(b, measuredFromState(state))[0]
const more = (sc: Obj) => `, score so far: ${sc.functionsOpen} of ${sc.functionsCovered} functions not yet scored`
const NAMES = ['Existing Conditions', 'Restored reach']
const NOTE = 'Where two scenarios do not score the same functions and one of them still has functions to score, no change of the index is stated.'

describe.skipIf(!have)('a score so far, as the app makes it', () => {
  // the worksheet registers its downloads and writes the page's outputs: a page that holds nothing
  const leaf = (): Obj => ({ addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {}, querySelector: () => null, querySelectorAll: () => [],
    setAttribute() {}, classList: { add() {}, remove() {}, contains: () => false }, style: {}, innerHTML: '', textContent: '' })
  const el = (): Obj => ({ ...leaf(), querySelector: () => leaf() })
  const page = { addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null,
    querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el() }
  let drawCheck: any
  let deepComparison: any
  let buildWorkbook: any

  beforeAll(async () => {
    vi.stubGlobal('document', page)
    vi.stubGlobal('addEventListener', () => {})
    vi.stubGlobal('removeEventListener', () => {})
    vi.stubGlobal('window', globalThis)
    ;({ drawCheck, deepComparison } = await import('../src/tools/deep/worksheet'))
    ;({ buildWorkbook } = await import('../src/tools/deep/workbook'))
  }, 120_000)
  afterAll(() => vi.unstubAllGlobals())

  const b = published(NEH, 10)                    // covers all 20 functions
  const all = values(b)
  const some = half(b, all)
  // (functions share metrics: a function that still has every one of its values, and one left with no score)
  const whole = b.metricsByFunction.find((fn: Obj) => fn.metrics.every((m: Obj) => m.metricId in some))
  const left = b.metricsByFunction.find((fn: Obj) => !(fn.functionId in app(b, some).functionScores))

  it('reaches everything the worksheet draws and writes for a scenario with functions open, and nothing of a finished one', () => {
    // Existing Conditions finished, an alternative with every second function still to enter
    const items = [{ id: 'existing', name: NAMES[0], description: '', state: { measured_values: all } },
      { id: 's2', name: NAMES[1], description: '', state: { measured_values: some } }]
    const text = dump(DELIN(), b, { version: 1, active: 's2', next: 3, items }, REGION)
    const file = load(text)
    const out = htm.outputHtml as unknown as Mock
    const csv = report.buildCsv as unknown as Mock
    const geo = report.buildGeojson as unknown as Mock
    for (const m of [out, csv, geo]) m.mockClear()
    drawCheck({}, b, file.delineation, file.scenarios)
    const drawn: string[] = out.mock.results.map((r) => String(r.value))
    const sc = app(b, some)
    const claim = indexClaim(sc) + more(sc)
    expect(sc.functionsOpen).toBeGreaterThanOrEqual(5)
    // the rail, once for each scenario
    const rails = drawn.filter((t) => t.includes('class="sfari-eci-lbl"'))
    expect(rails.length).toBe(2)
    expect(rails[0]).toContain('<div class="sfari-eci-lbl">Ecosystem Condition Index</div>')
    expect(rails[1]).toContain('<div class="sfari-eci-lbl">Score so far</div>')
    // (its line under the scenario's name states no change against Existing Conditions, which scores other functions)
    expect(rails[1]).toContain('vs Existing Conditions: not compared, other functions scored')
    // the report on the page
    const reports = drawn.filter((t) => t.includes('id="deep-report"'))
    expect(reports.length).toBe(2)
    expect(reports[0]).not.toContain('score so far')
    expect(reports[1]).toContain('<div class="easi-bar-label">Score so far</div>')
    expect(reports[1]).toContain(claim)
    // the report's CSV and GeoJSON
    expect(csv.mock.results.length).toBe(2)
    expect(String(csv.mock.results[0].value)).not.toContain('score so far')
    expect(String(csv.mock.results[1].value).split('\n').filter((l) => l.includes(claim)).length).toBe(2)
    expect(geo.mock.results.length).toBe(2)
    expect(String(geo.mock.results[0].value)).not.toContain('score so far')
    expect(JSON.parse(String(geo.mock.results[1].value)).features.every((f: Obj) => f.properties.condition_claim === claim)).toBe(true)
    // the comparison of the two
    const compare = drawn.filter((t) => t.includes('class="staf-cmp"'))
    expect(compare.length).toBe(1)
    expect(compare[0]).toMatch(/<td class="staf-cmp-num">\d\.\d\d so far<\/td>/)
    expect(compare[0]).toContain(NOTE)
  })

  it('states no change of the index between scenarios that score other functions, one of them still open', () => {
    const cmp = deepComparison(b, NAMES, [app(b, all), app(b, some)])
    const row = (key: string) => cmp.rows.find((r: Obj) => r.key === key)
    for (const key of ['eci', 'physical', 'chemical', 'biological']) {
      expect(row(key).values.map((v: Obj) => v.note), key).toEqual([undefined, 'so far'])
      expect(row(key).deltas, key).toEqual([null])
      expect(row(key).values[1].value, key).toBe(deepComparison(b, NAMES, [python(b, all), python(b, some)]).rows.find((r: Obj) => r.key === key).values[1].value)
    }
    // a function scored in both keeps its change, and one left out has none, as before
    expect(whole && left).toBeTruthy()
    expect(row(`fn:${whole.functionId}`).deltas).toEqual([[0, 0]])
    expect(row(`fn:${left.functionId}`).deltas).toEqual([null])
    expect(row(`fn:${whole.functionId}`).values.some((v: Obj) => 'note' in v)).toBe(false)
    const table = render(comparisonTable(cmp))
    expect(table).toMatch(/<tr class="staf-cmp-row headline">\s*<td class="staf-cmp-label">ECI<\/td>\s*<td class="staf-cmp-num base">\d\.\d\d<\/td>\s*<td class="staf-cmp-num">\d\.\d\d so far<\/td>\s*<td class="staf-cmp-num delta"><\/td>/)
    // the rail and the table say that the two are not compared, and why: both have a figure
    expect(render(railDelta(cmp, 1))).toBe('<div class="staf-scen-delta">vs Existing Conditions: not compared, other functions scored</div>')
    expect(table).toContain(`>${NOTE}</div>`)
    expect(cmp.unstated).toEqual(['not compared, other functions scored'])
    // the other way round, Existing Conditions the one still open: no change stated either, and its figure named
    const back = deepComparison(b, NAMES, [app(b, some), app(b, all)])
    expect(back.rows[0].values.map((v: Obj) => v.note)).toEqual(['so far', undefined])
    expect(back.rows[0].deltas).toEqual([null])
    expect(render(comparisonTable(back))).toMatch(/<td class="staf-cmp-label">ECI<\/td>\s*<td class="staf-cmp-num base">\d\.\d\d so far<\/td>\s*<td class="staf-cmp-num">\d\.\d\d<\/td>\s*<td class="staf-cmp-num delta"><\/td>/)
    expect(render(railDelta(back, 1))).toContain('vs Existing Conditions: not compared, other functions scored')
    // results that do not say how far they are entered (the Python's): the change, as it always was
    const was = deepComparison(b, NAMES, [python(b, all), python(b, some)])
    expect(was.rows[0].deltas[0]).not.toBe(null)
    expect(JSON.stringify(was)).not.toContain('so far')
  })

  it('compares two scenarios open over the same functions as before, each named a score so far', () => {
    // an alternative started from Existing Conditions while both are being entered: one value changed
    const first = whole.metrics[0]
    const changed: Obj = { ...some, [first.metricId]: { origin: 'field' } }
    pySet(changed[first.metricId], 'value', Math.max(...xsOf(first)), true)
    const cmp = deepComparison(b, NAMES, [app(b, some), app(b, changed)])
    const was = deepComparison(b, NAMES, [python(b, some), python(b, changed)])
    expect(cmp.rows[0].values.map((v: Obj) => v.note)).toEqual(['so far', 'so far'])
    expect(cmp.rows[0].deltas[0]).not.toBe(null)
    expect(cmp.rows.map((r: Obj) => r.deltas)).toEqual(was.rows.map((r: Obj) => r.deltas))
    expect(render(railDelta(cmp, 1))).toBe(render(railDelta(was, 1)))
    expect(render(railDelta(cmp, 1))).toContain('vs Existing Conditions: ECI ')
    expect('unstated' in cmp || 'note' in cmp).toBe(false)
    expect(render(comparisonTable(cmp))).not.toContain('staf-cmp-note')
  })

  it('holds each alternative to Existing Conditions, and to the functions themselves, not their number', () => {
    const first = whole.metrics[0]
    const changed: Obj = { ...some, [first.metricId]: { origin: 'field' } }
    pySet(changed[first.metricId], 'value', Math.max(...xsOf(first)), true)
    const three = ['Existing Conditions', 'Second', 'Third']
    // Existing Conditions open, a finished alternative, and a third open over Existing's own functions: the
    // third is compared with Existing Conditions (not with the scenario before it), the second is not
    const a = deepComparison(b, three, [app(b, some), app(b, all), app(b, changed)])
    expect(a.rows[0].deltas[0]).toBe(null)
    expect(a.rows[0].deltas[1]).not.toBe(null)
    expect(a.rows[0].deltas[1]).toEqual(deepComparison(b, three, [python(b, some), python(b, all), python(b, changed)]).rows[0].deltas[1])
    expect(a.unstated).toEqual(['not compared, other functions scored', null])
    expect(a.rows[0].values.map((v: Obj) => v.note)).toEqual(['so far', undefined, 'so far'])
    // Existing Conditions finished, an open alternative and another finished one: only the open one is held back
    const other = values(b, 0.7)
    const c = deepComparison(b, three, [app(b, all), app(b, some), app(b, other)])
    expect(c.rows[0].deltas[0]).toBe(null)
    expect(c.rows[0].deltas[1]).toEqual(deepComparison(b, three, [python(b, all), python(b, some), python(b, other)]).rows[0].deltas[1])
    expect(c.rows[0].deltas[1]).not.toBe(null)
    expect(c.unstated).toEqual(['not compared, other functions scored', null])
    // each with one function still to score, a different one in each: as many scored, and not the same ones
    const own = b.metricsByFunction.filter((fn: Obj) => fn.metrics.every((m: Obj) => b.metricsByFunction.filter((o: Obj) => o.metrics.some((x: Obj) => x.metricId === m.metricId)).length === 1))
    expect(own.length).toBeGreaterThanOrEqual(2)
    const lacking = (fn: Obj) => Object.fromEntries(Object.entries(all).filter(([mid]) => !fn.metrics.some((m: Obj) => m.metricId === mid)))
    const [x, y] = [app(b, lacking(own[0])), app(b, lacking(own[1]))]
    expect([x.functionsScored, y.functionsScored, x.functionsOpen, y.functionsOpen]).toEqual([19, 19, 1, 1])
    const d = deepComparison(b, NAMES, [x, y])
    expect(d.rows[0].deltas).toEqual([null])
    expect(d.unstated).toEqual(['not compared, other functions scored'])
  })

  it('keeps "no ECI yet" for a scenario with nothing scored', () => {
    const cmp = deepComparison(b, NAMES, [app(b, all), app(b, {})])
    expect(cmp.rows[0].deltas).toEqual([null])
    expect('unstated' in cmp || 'note' in cmp).toBe(false)
    expect(render(railDelta(cmp, 1))).toBe('<div class="staf-scen-delta">vs Existing Conditions: no ECI yet</div>')
    expect(render(comparisonTable(cmp))).not.toContain('staf-cmp-note')
    expect(JSON.stringify(cmp.rows[0].values)).not.toContain('so far')      // no figure, nothing to name
    // (the comparison of results that do not say how far they are entered is the same)
    expect(cmp).toEqual(deepComparison(b, NAMES, [python(b, all), python(b, {})]))
  })

  it('names a range a score so far too, in a version that covers fewer functions', () => {
    const part = published(NEH, 1)                 // covers 8 of the 20 functions
    const vals = values(part)
    const open: Obj = { ...vals }
    for (const m of part.metricsByFunction[0].metrics) delete open[m.metricId]
    const sc = app(part, open)
    expect(sc.functionsOpen).toBeGreaterThanOrEqual(1)
    expect(sc.ecosystemConditionIndex).toBe(null)
    const cmp = deepComparison(part, NAMES, [app(part, vals), sc])
    expect(cmp.rows[0].values[0]).not.toHaveProperty('note')
    expect(cmp.rows[0].values[1].note).toBe('so far')
    expect(cmp.rows[0].values[1].low).toBeTypeOf('number')
    expect(cmp.rows[0].deltas).toEqual([null])
    expect(render(comparisonTable(cmp))).toMatch(/<td class="staf-cmp-num">\d\.\d\d to \d\.\d\d so far<\/td>/)
    // both finished: the change of the ranges, as before
    const fin = deepComparison(part, NAMES, [app(part, vals), app(part, values(part, 0.7))])
    expect(fin).toEqual(deepComparison(part, NAMES, [python(part, vals), python(part, values(part, 0.7))]))
    expect(fin.rows[0].deltas[0]).not.toBe(null)
  })

  it('leaves the comparison of finished scenarios as it was', () => {
    const other = values(b, 0.7)
    expect(deepComparison(b, NAMES, [app(b, all), app(b, other)])).toEqual(deepComparison(b, NAMES, [python(b, all), python(b, other)]))
    expect(render(comparisonTable(deepComparison(b, NAMES, [app(b, all), app(b, other)])))).not.toContain('so far')
  })

  it('says it in the completed workbook, in the claim of the scenario that is still open', async () => {
    const template = new Uint8Array(readFileSync(join(LIB, NEH, 'v10', 'calculator.xlsx')))
    const scenarios = [[{ id: 'existing', name: NAMES[0], description: '', state: {} }, all], [{ id: 's2', name: NAMES[1], description: '', state: {} }, some]]
    const info = { app: 'DEEP', reachName: 'Mink Brook', reachLengthFt: 1000.0, drainageAreaSqkm: 47.3, streamOrder: 3 }
    const book: Uint8Array = await buildWorkbook(template, b, DELIN(), scenarios, info, '2026-12-24')
    const zip = readZip(book)
    let xml = ''
    for (const e of zip.entries) if (/^xl\/(worksheets\/[^/]+|sharedStrings)\.xml$/.test(e.name)) xml += new TextDecoder().decode(await zip.read(e.name))
    const sc = app(b, some)
    const finished = app(b, all)
    expect(xml).toContain(indexClaim(sc) + more(sc))
    expect(xml.split('score so far').length - 1).toBe(1)           // of the one scenario
    expect(xml).toContain(`>${indexClaim(finished)}<`)             // the finished one's claim, as it was
  })
})
