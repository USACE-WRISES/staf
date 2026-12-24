// A DEEP index with functions still open is a score so far (tools/deep/method.ts scoreSiteSoFar,
// isSoFar, conditionClaim).
//
// * the Python DEEP rolls up the functions that have a score, whatever their number, so an assessment
//   that covers all 20 functions and has values for some gives an index, a condition claim and coverage
//   "20 of 20" as a finished one does. The app's own score says how far the assessment is entered;
// * what shows the index then says so: the rail's label, the report on the page, and the condition
//   claim of the report's CSV, GeoJSON and PDF;
// * the arithmetic is untouched (the index, its bounds, the sub-indices), a finished assessment's page
//   and report files are what they were, and a result that does not say how far it is entered (the
//   Python's own, the reference cases of deep-pdf.test.ts) is taken as it is;
// * a function whose every metric the assessor marked not applicable at the site is not open.
//
// The assessments are the library's own files (apps/library), skipped where that folder is not. What
// the worksheet and the workbook do with it is in deep-so-far-page.test.ts.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { TagList } from '../src/app/htm'
import { parseJson, pyClone, pyCopy, pySet } from '../src/app/pyjson'
import { rollupRail } from '../src/tools/deep/markup'
import {
  conditionClaim, coverageOf, indexClaim, isSoFar, measuredFromState, progressOf, scoreSite, scoreSiteSoFar,
} from '../src/tools/deep/method'
import { buildCsv, buildGeojson, reportModal } from '../src/tools/deep/report'
import { buildPdf } from '../src/tools/deep/reportpdf'

type Obj = Record<string, any>
const LIB = join(__dirname, '..', '..', 'library', 'assessments')
const NEH = 'northeastern-highlands'
const have = existsSync(join(LIB, NEH, 'v10', 'assessment.deep.json'))

/** A version's bundle as DEEP loads it: the library's file with its three stamps. */
function published(id: string, version: number): Obj {
  const out = pyCopy(parseJson(readFileSync(join(LIB, id, `v${version}`, 'assessment.deep.json'), 'utf8')))
  pySet(out, 'version', version)
  out.lifecycle = 'preliminary'
  out.assessmentRef = `${id}@v${version}`
  return out
}

/** A value for every metric of a bundle: a point of its own curve's range. */
function values(bundle: Obj): Obj {
  const out: Obj = {}
  for (const fn of bundle.metricsByFunction) {
    for (const m of fn.metrics ?? []) {
      const pts: Obj[] = (m.curveLayers?.[0]?.points ?? m.curve?.points ?? []).filter((p: Obj) => typeof p.x === 'number')
      const xs = pts.map((p) => p.x)
      const rec: Obj = { origin: 'field' }
      pySet(rec, 'value', Number((Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * 0.4).toPrecision(4)), true)
      out[m.metricId] = rec
    }
  }
  return out
}

/** The same values with every entry of the given functions taken out. */
function without(bundle: Obj, state: Obj, fids: string[]): Obj {
  const out = { ...state }
  for (const fn of bundle.metricsByFunction) if (fids.includes(fn.functionId)) for (const m of fn.metrics ?? []) delete out[m.metricId]
  return out
}

/** Every second function of a bundle, by position. */
const everySecond = (bundle: Obj): string[] => bundle.metricsByFunction.filter((_: Obj, i: number) => i % 2 === 1).map((fn: Obj) => fn.functionId)

/** A function with two metrics that no other function shares. */
const twoOfItsOwn = (bundle: Obj): Obj => bundle.metricsByFunction.find((fn: Obj) => (fn.metrics ?? []).length === 2
  && !bundle.metricsByFunction.some((o: Obj) => o !== fn && (o.metrics ?? []).some((m: Obj) => fn.metrics.some((x: Obj) => x.metricId === m.metricId))))

const DELIN = (): Obj => parseJson('{"delineation":{"gnis_name":"Mink Brook","snapped_lat":43.68913,"snapped_lon":-72.255669,"comid":9327034,'
  + '"huc8":"01080104","drainage_area_sqkm":47.3,"reach_length_ft":1000.0,"stream_order":3}}')
const REGION = { level3: { code: '58', name: 'Northeastern Highlands' }, state: { code: 'NH', abbr: 'NH', name: 'New Hampshire' } }
const render = (...t: any[]) => new TagList(...t).render()
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('')

/** The app's score of a state, and the Python's (which does not say how far it is entered). */
const app = (b: Obj, state: Obj) => scoreSiteSoFar(b, measuredFromState(state))[0]
const python = (b: Obj, state: Obj) => scoreSite(b, measuredFromState(state))[0]
const SAID = ['functionsCovered', 'functionsScored', 'functionsOpen']
const unsaid = (sc: Obj): Obj => Object.fromEntries(Object.entries(sc).filter(([k]) => !SAID.includes(k)))
/** What a claim says more of a score so far. */
const more = (sc: Obj) => `, score so far: ${sc.functionsOpen} of ${sc.functionsCovered} functions not yet scored`

/** The strings a PDF's pages draw, in order: each page stream decoded (ASCII85, then deflate). */
function pdfStrings(pdf: Uint8Array): string[] {
  const s = latin1(pdf)
  const out: string[] = []
  for (const m of s.matchAll(/\/Filter \[ \/ASCII85Decode \/FlateDecode \][^>]*>>\s*stream\r?\n([\s\S]*?)endstream/g)) {
    const a85 = m[1].replace(/\s+/g, '').replace(/~>$/, '')
    const bytes: number[] = []
    for (let i = 0; i < a85.length;) {
      if (a85[i] === 'z') { bytes.push(0, 0, 0, 0); i += 1; continue }
      const chunk = a85.slice(i, i + 5)
      i += 5
      let v = 0
      for (const c of chunk.padEnd(5, 'u')) v = v * 85 + (c.charCodeAt(0) - 33)
      bytes.push(...[(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].slice(0, chunk.length - 1))
    }
    const page = latin1(inflateSync(Uint8Array.from(bytes)))
    for (const t of page.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj/g)) out.push(t[1].replace(/\\([()\\])/g, '$1'))
  }
  return out
}
const pdfText = (pdf: Uint8Array): string => pdfStrings(pdf).join(' ').replace(/\s+/g, ' ')

describe('the condition claim of a score so far', () => {
  it('says how many of the functions the assessment covers are not yet scored', () => {
    expect(conditionClaim({ ecosystemConditionIndex: 0.72, functionsCovered: 20, functionsScored: 14, functionsOpen: 6 }))
      .toBe('0.72 (Functioning), score so far: 6 of 20 functions not yet scored')
    expect(conditionClaim({ ecosystemConditionIndex: null, ecosystemConditionIndexBounds: [0.32, 0.83], nUnassessed: 12, nFunctions: 20,
      functionsCovered: 8, functionsScored: 5, functionsOpen: 3 }))
      .toBe('0.32 to 0.83, condition not determinable, 12 of 20 functions not assessed, score so far: 3 of 8 functions not yet scored')
    expect(conditionClaim({ ecosystemConditionIndex: null, ecosystemConditionIndexBounds: null, nUnassessed: 0, nFunctions: 20,
      functionsCovered: 20, functionsScored: 0, functionsOpen: 20 }))
      .toBe('not determinable, coverage incomplete, score so far: 20 of 20 functions not yet scored')
    // a function set aside as not applicable is neither scored nor open: two are left here, not three
    expect(conditionClaim({ ecosystemConditionIndex: 0.72, functionsCovered: 20, functionsScored: 17, functionsOpen: 2 }))
      .toBe('0.72 (Functioning), score so far: 2 of 20 functions not yet scored')
  })

  it('says nothing more of a finished assessment, nor of a result that does not say how far it is entered', () => {
    expect(conditionClaim({ ecosystemConditionIndex: 0.72, functionsCovered: 20, functionsScored: 19, functionsOpen: 0 })).toBe('0.72 (Functioning)')
    expect(conditionClaim({ ecosystemConditionIndex: 0.72 })).toBe('0.72 (Functioning)')
    expect(isSoFar({ ecosystemConditionIndex: 0.72 })).toBe(false)
    expect(isSoFar(null)).toBe(false)
    expect(isSoFar({ functionsOpen: 1 })).toBe(true)
  })
})

describe.skipIf(!have)('how far a DEEP assessment is entered', () => {
  const b = published(NEH, 10)                    // covers all 20 functions
  const all = values(b)

  it('counts the functions the assessment covers, those scored and those still open', () => {
    const whole = progressOf(b, measuredFromState(all), python(b, all))
    expect(whole).toEqual({ covered: 20, scored: 20, open: 0 })
    const state = without(b, all, everySecond(b))
    const sc = python(b, state)
    const p = progressOf(b, measuredFromState(state), sc)
    expect(p.covered).toBe(20)
    expect(p.scored).toBe(Object.keys(sc.functionScores).length)
    expect(p.scored + p.open).toBe(20)
    expect(p.open).toBeGreaterThanOrEqual(5)
    expect(p.scored).toBeGreaterThanOrEqual(5)
    expect(progressOf(b, {}, python(b, {}))).toEqual({ covered: 20, scored: 0, open: 20 })
    expect(progressOf(null, {}, python(b, {}))).toEqual({ covered: 0, scored: 0, open: 0 })
  })

  it('takes a function that scores 0 as scored', () => {
    // (a result as the rollup gives it, one function at the bottom of its curve)
    const sc = python(b, all)
    const fid = b.metricsByFunction[4].functionId
    expect(progressOf(b, measuredFromState(all), { ...sc, functionScores: { ...sc.functionScores, [fid]: 0 } })).toEqual({ covered: 20, scored: 20, open: 0 })
  })

  it('scores as curves.score_site does, and says how far beside it', () => {
    for (const state of [all, without(b, all, everySecond(b)), without(b, all, [b.metricsByFunction[3].functionId]), {}]) {
      const sc = app(b, state)
      expect(unsaid(sc)).toEqual(python(b, state))               // the index, its bounds, the sub-indices: untouched
      const p = progressOf(b, measuredFromState(state), sc)
      expect([sc.functionsCovered, sc.functionsScored, sc.functionsOpen]).toEqual([p.covered, p.scored, p.open])
    }
  })

  it('takes a function whose every metric is marked not applicable as the assessor\'s own statement, not as open', () => {
    const two = twoOfItsOwn(b)
    expect(two).toBeTruthy()
    const [m1, m2] = two.metrics.map((m: Obj) => m.metricId)
    // every metric marked not applicable: the function has no score, and nothing is left to enter
    const setAside = { ...all, [m1]: { na: true, origin: 'field' }, [m2]: { na: true, origin: 'field' } }
    const sc = app(b, setAside)
    expect(two.functionId in sc.functionScores).toBe(false)
    expect([sc.functionsCovered, sc.functionsScored, sc.functionsOpen]).toEqual([20, 19, 0])
    expect(isSoFar(sc)).toBe(false)
    expect(conditionClaim(sc)).toBe(indexClaim(sc))
    // the mark keeps the value that was typed or computed: marked all the same
    const kept = app(b, { ...all, [m1]: { ...all[m1], na: true }, [m2]: { ...all[m2], na: true } })
    expect(two.functionId in kept.functionScores).toBe(false)
    expect([kept.functionsScored, kept.functionsOpen]).toEqual([19, 0])
    // one marked and the other left blank: the other can still be entered
    const oneLeft = { ...all, [m1]: { na: true, origin: 'field' } }
    delete (oneLeft as Obj)[m2]
    const open = app(b, oneLeft)
    expect([open.functionsScored, open.functionsOpen]).toEqual([19, 1])
    expect(isSoFar(open)).toBe(true)
    // the second marked and the first left blank, the same
    const otherLeft = { ...all, [m2]: { na: true, origin: 'field' } }
    delete (otherLeft as Obj)[m1]
    expect(app(b, otherLeft).functionsOpen).toBe(1)
    // one marked and the other entered: scored
    expect(app(b, { ...all, [m1]: { na: true, origin: 'field' } }).functionsOpen).toBe(0)
  })

  it('counts a function whose only value is shown for reference as open', () => {
    // a desktop value from the site engine on a curve fitted on StreamCat predictors is not scored
    const fn = b.metricsByFunction.find((f: Obj) => f.functionId === 'surface-water-storage')
    expect(fn.metrics.length).toBe(1)
    const mid = fn.metrics[0].metricId
    const state = { ...all, [mid]: { ...all[mid], origin: 'desktop', engine: true } }
    const sc = app(b, state)
    expect(fn.functionId in sc.functionScores).toBe(false)
    expect([sc.functionsScored, sc.functionsOpen]).toEqual([19, 1])
  })

  it('counts a function once however often it is listed, and none that has no metric', () => {
    const twice = pyClone(b)                       // (a deep copy: the bundle of the other tests is not touched)
    twice.metricsByFunction.push(pyClone(twice.metricsByFunction[0]))
    twice.metricsByFunction.push({ functionId: 'made-up', functionName: 'Made up', metrics: [] })
    expect(progressOf(twice, measuredFromState(all), python(b, all))).toEqual({ covered: 20, scored: 20, open: 0 })
  })

  it('says a score so far in the condition claim of the app\'s own score only', () => {
    const state = without(b, all, everySecond(b))
    expect(isSoFar(python(b, state))).toBe(false)
    expect(conditionClaim(python(b, state))).toBe(indexClaim(python(b, state)))
    const sc = app(b, state)
    expect(isSoFar(sc)).toBe(true)
    expect(conditionClaim(sc)).toBe(indexClaim(sc) + more(sc))
    expect(indexClaim(sc)).toBe(indexClaim(python(b, state)))     // index_claim itself is the Python's
  })

  it('labels the rail\'s figure a score so far, and changes nothing else on the page', () => {
    const rail = (sc: Obj) => render(...rollupRail(sc, b, null, coverageOf(b)))
    const state = without(b, all, everySecond(b))
    const soFar = rail(app(b, state))
    const before = rail(python(b, state))
    expect(before).toContain('>Ecosystem Condition Index<')
    expect(soFar).toContain('>Score so far<')
    expect(soFar).not.toContain('>Ecosystem Condition Index<')
    expect(soFar.replace('>Score so far<', '>Ecosystem Condition Index<')).toBe(before)       // the label, and only the label
    expect(soFar).toContain(`${app(b, state).functionsScored} / 20 functions scored`)
    // a finished assessment: as it was
    expect(rail(app(b, all))).toBe(rail(python(b, all)))
    expect(rail(app(b, all))).toContain('>Ecosystem Condition Index<')
    // nothing entered yet, where the rail already read "Score so far": as it was
    expect(rail(app(b, {}))).toBe(rail(python(b, {})))
  })

  it('says it in the report on the page', () => {
    const report = (sc: Obj, state: Obj) => render(reportModal({ delin: DELIN(), la: b, sc, measured: state, minimap: '', summary: null, title: 'Report', hasCalculator: false }))
    const state = without(b, all, everySecond(b))
    const sc = app(b, state)
    const got = report(sc, state)
    expect(got).toContain('<div class="easi-bar-label">Score so far</div>')
    expect(got).not.toContain('<div class="easi-bar-label">Ecosystem Condition Index</div>')
    expect(got).toContain(indexClaim(sc) + more(sc))
    expect(report(python(b, state), state)).not.toContain('score so far')
    expect(report(python(b, state), state)).toContain('<div class="easi-bar-label">Ecosystem Condition Index</div>')
    expect(report(app(b, all), all)).toBe(report(python(b, all), all))                        // a finished assessment: as it was
  })

  it('says it in the claim of the report\'s CSV and GeoJSON, and changes nothing else in them', () => {
    const state = without(b, all, everySecond(b))
    const sc = app(b, state)
    const csv = buildCsv(DELIN(), b, state, sc, REGION).split('\n')
    const before = buildCsv(DELIN(), b, state, python(b, state), REGION).split('\n')
    expect(csv.length).toBe(before.length)
    const changed = csv.map((line, i) => [line, before[i]]).filter(([x, y]) => x !== y)
    expect(changed.length).toBe(2)                                 // the claim in the header, and under the sub-indices
    for (const [now, was] of changed) {
      expect(was.startsWith('Condition claim,')).toBe(true)
      expect(now.replace(/\r$/, '')).toBe(`Condition claim,"${was.replace(/\r$/, '').slice('Condition claim,'.length)}${more(sc)}"`)
    }
    // the numbers a program reads are what they were
    expect(csv.filter((l) => l.startsWith('Ecosystem Condition Index,'))).toEqual(before.filter((l) => l.startsWith('Ecosystem Condition Index,')))
    const geo = JSON.parse(buildGeojson(DELIN(), b, sc, REGION, state))
    const geoBefore = JSON.parse(buildGeojson(DELIN(), b, python(b, state), REGION, state))
    expect(geo.features.length).toBe(geoBefore.features.length)
    geo.features.forEach((f: Obj, i: number) => {
      const was = geoBefore.features[i].properties
      expect(f.properties.condition_claim).toBe(was.condition_claim + more(sc))
      expect({ ...f.properties, condition_claim: was.condition_claim }).toEqual(was)
      expect(f.geometry).toEqual(geoBefore.features[i].geometry)
    })
    // a finished assessment's files are what they were, byte for byte
    expect(buildCsv(DELIN(), b, all, app(b, all), REGION)).toBe(buildCsv(DELIN(), b, all, python(b, all), REGION))
    expect(buildGeojson(DELIN(), b, app(b, all), REGION, all)).toBe(buildGeojson(DELIN(), b, python(b, all), REGION, all))
  })

  it('says it in the report PDF, and leaves a finished assessment\'s PDF byte for byte', async () => {
    const pdf = (sc: Obj, state: Obj) => buildPdf(DELIN(), b, state, sc, REGION, null, { invariant: true, basemapPng: null })
    const state = without(b, all, everySecond(b))
    const sc = app(b, state)
    const text = pdfText(await pdf(sc, state))
    expect(text).toContain('DEEP Detailed Assessment')             // the pages are read
    expect(text).toContain(indexClaim(sc) + more(sc))
    expect(pdfText(await pdf(python(b, state), state))).not.toContain('score so far')
    expect(latin1(await pdf(app(b, all), all))).toBe(latin1(await pdf(python(b, all), all)))
  })

  describe('a version that covers fewer functions', () => {
    const part = published(NEH, 1)                                 // covers 8 of the 20 functions
    const vals = values(part)
    const state = without(part, vals, [part.metricsByFunction[0].functionId, part.metricsByFunction[2].functionId])

    it('says a score so far beside its range, and nothing more once every function it covers is scored', () => {
      const whole = app(part, vals)
      expect([whole.functionsCovered, whole.functionsScored, whole.functionsOpen]).toEqual([8, 8, 0])
      expect(whole.ecosystemConditionIndex).toBe(null)
      expect(conditionClaim(whole)).toBe(indexClaim(whole))        // every covered function scored: the range, as it was
      const sc = app(part, state)
      expect([sc.functionsCovered, sc.functionsScored, sc.functionsOpen]).toEqual([8, 6, 2])
      expect(conditionClaim(sc)).toBe(`${indexClaim(sc)}, score so far: 2 of 8 functions not yet scored`)
      expect(indexClaim(sc)).toMatch(/12 of 20 functions not assessed$/)
    })

    it('leaves its rail as it was, which already read "Score so far" over the range', () => {
      const rail = (r: Obj) => render(...rollupRail(r, part, null, coverageOf(part)))
      expect(rail(app(part, state))).toBe(rail(python(part, state)))
      expect(rail(app(part, vals))).toBe(rail(python(part, vals)))
      expect(rail(app(part, vals))).toContain('>Score so far<')
    })

    it('names its range a score so far in the report on the page while functions are open', () => {
      const report = (sc: Obj, st: Obj) => render(reportModal({ delin: DELIN(), la: part, sc, measured: st, minimap: '', summary: null, title: 'Report', hasCalculator: false }))
      const sc = app(part, state)
      const got = report(sc, state)
      expect(got).toContain('<div class="easi-bar-label">Score so far</div>')
      expect(got).toContain(`>${indexClaim(sc)}${more(sc)}</div>`)
      // every function it covers scored: the range under its own name, as it was
      expect(report(app(part, vals), vals)).toBe(report(python(part, vals), vals))
      expect(report(app(part, vals), vals)).toContain('<div class="easi-bar-label">Ecosystem Condition Index</div>')
    })

    it('wraps the longer claim in its cell of the PDF', async () => {
      const sc = app(part, state)
      const claim = indexClaim(sc) + more(sc)
      const strings = pdfStrings(await buildPdf(DELIN(), part, state, sc, REGION, null, { invariant: true, basemapPng: null }))
      expect(strings.join(' ').replace(/\s+/g, ' ')).toContain(claim)
      expect(strings.some((s) => s.includes(claim))).toBe(false)   // on more than one line: no single string holds it
      // (as it was, one string held the claim, drawn past the cell where it was this long)
      const was = pdfStrings(await buildPdf(DELIN(), part, state, python(part, state), REGION, null, { invariant: true, basemapPng: null }))
      expect(was.some((s) => s.includes(indexClaim(sc)))).toBe(true)
    })
  })
})
