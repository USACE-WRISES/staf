// The read-only review (src/review) against SFARI's own reader and scoring (fixtures/review/review_ref.json,
// make_review_fixtures.py): the fictional files read as SFARI reads them, each scenario's numbers to the
// last digit, the scenarios' comparison, the evidence records the adapters give, the four states a score
// and a rating can have, the files a reader refuses or takes with changes, and what the page is made of
// (nothing of the map, the data layer or the network).
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { pyDumps } from '../src/app/pyjson'
import { sha256Hex, utf8 } from '../src/files/bytes'
import { readText } from '../src/session/file'
import * as sfari from '../src/session/sfari'
import { deltaSign, fmtDelta, fmtMeasure } from '../src/shared/scenarios'
import { evaluate, resolveAnchor, XS_MANNING_SOURCE } from '../src/tools/sfari/evidence'
import { ATTACHED_SOURCE, fileDigest, reviewFile, type ReviewModel, type ReviewScenario } from '../src/review/model'
import { firstFunction, renderRefusal, renderReview, statusText } from '../src/review/view'
import ref from './fixtures/review/review_ref.json'

const R = ref as any
const DIR = fileURLToPath(new URL('./fixtures/review/', import.meta.url))
const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const MAIN = 'cedar-run-reach-04.json'
const LATERAL = 'floodplain-connectivity-lateral-floodplain-inundation'

const bytesOf = (name: string) => new Uint8Array(readFileSync(DIR + name))
const digestOf = (value: unknown) => sha256Hex(pyDumps(value, { sortKeys: true, separators: [',', ':'], ensureAscii: false }))

function review(bytes: Uint8Array, name = 'file.json'): ReviewModel {
  const r = reviewFile(bytes, name)
  if (!r.ok) throw new Error(r.said)
  return r
}
const reviewOf = (name: string) => review(bytesOf(name), name)
const scenario = (m: ReviewModel, id: string): ReviewScenario => m.scenarios.find((s) => s.id === id)!
const fn = (s: ReviewScenario, id: string) => s.functions.find((f) => f.id === id)!
const metric = (s: ReviewScenario, id: string) => s.functions.flatMap((f) => f.metrics).find((m) => m.id === id)!
const problem = (name: string): { text: string, refusal: string | null, loadedDigest: string | null } => R.problems.find((p: any) => p.name === name)
const kinds = (m: ReviewModel) => m.notices.map((n) => n.kind)

/** The main file with one change to what it holds, as bytes. */
function changed(change: (raw: any) => void): Uint8Array {
  const raw = JSON.parse(readFileSync(DIR + MAIN, 'utf8'))
  change(raw)
  return utf8(JSON.stringify(raw))
}

describe('the review reads a file as SFARI does', () => {
  it('reads what the reader reads, byte for byte the same file', () => {
    for (const [name, want] of Object.entries<any>(R.files)) {
      const bytes = bytesOf(name)
      expect(fileDigest(bytes), name).toBe(want.sha256)
      expect(bytes.length, name).toBe(want.bytes)
      const loaded = sfari.load(readText(bytes))
      expect(digestOf(loaded), name).toBe(want.loadedDigest)
      if (want.loaded) expect(JSON.parse(pyDumps(loaded)), name).toEqual(want.loaded)
      const m = reviewOf(name)
      expect(m.shownId, name).toBe(want.active)
      expect(m.scenarios.map((s) => [s.id, s.name, s.description]), name).toEqual(want.scenarios.map((s: any) => [s.id, s.name, s.description]))
    }
  })

  it("scores each scenario as SFARI's scoring, to the last digit", () => {
    for (const [name, want] of Object.entries<any>(R.files)) {
      const m = reviewOf(name)
      for (const ws of want.scenarios) {
        const s = scenario(m, ws.id)
        const where = `${name} ${ws.id}`
        expect(s.held, where).toBeNull()
        expect(s.scoredCount, where).toBe(ws.nScored)
        const sc = s.scored!
        for (const k of ['physical', 'chemical', 'biological']) {
          expect(sc.subIndicesRaw[k], `${where} ${k}`).toBe(ws.scored.subIndicesRaw[k])
          expect(sc.subIndices[k], `${where} ${k}`).toBe(ws.scored.subIndices[k])
        }
        expect(sc.ecosystemConditionIndexRaw, where).toBe(ws.scored.ecosystemConditionIndexRaw)
        expect(sc.ecosystemConditionIndex, where).toBe(ws.scored.ecosystemConditionIndex)
        expect(sc.outcomes, where).toEqual(ws.scored.outcomes)
        expect(sc.categorySubIndices, where).toEqual(ws.scored.categorySubIndices)
        expect(sc.categoryLabels, where).toEqual(ws.scored.categoryLabels)
        for (const f of s.functions) {
          expect(f.score.value, `${where} ${f.id}`).toBe(ws.scores[f.id] ?? null)
          expect(f.suggestion, `${where} ${f.id}`).toBe(ws.suggestions[f.id])
          expect(f.band?.short ?? null, `${where} ${f.id}`).toBe(ws.functionBands[f.id] ?? null)
        }
      }
    }
  })

  it("gives the SFARI document's published example", () => {
    const sc = scenario(reviewOf('sfari-document-example.json'), 'existing').scored!
    expect([sc.subIndices.physical, sc.subIndices.chemical, sc.subIndices.biological, sc.ecosystemConditionIndex]).toEqual([0.55, 0.7, 0.3, 0.52])
  })

  it('labels the index by the value it shows, at a band boundary too', () => {
    // SFARI's own scoring gives these (apps/sfari scoring.score_assessment): each index sits just past a
    // band's upper bound (0.39, 0.69) before rounding and on it once rounded; the worksheet colors the
    // index by the rounded value, so the page labels it by that
    const order = (R.functionOrder as string[])
    for (const [scores, raw, shown, label, cls] of [
      [[7, 4, 6, 6, 7, 4, 5, 7, 6, 5, 5, 7, 7, 4, 6, 7, 7, 6, 5, 4], 0.39097475271930104, 0.39, 'Non-Functioning', 'rv-band-nf'],
      [[12, 11, 11, 12, 10, 10, 11, 11, 10, 10, 9, 9, 9, 11, 9, 12, 12, 9, 10, 12], 0.6933131942477737, 0.69, 'Functioning-at-Risk', 'rv-band-ar'],
    ] as [number[], number, number, string, string][]) {
      const m = review(changed((file) => {
        file.scenarios.items[0].state.function_scores = Object.fromEntries(order.map((id, i) => [id, { score: scores[i] }]))
      }))
      const sc = scenario(m, 'existing').scored!
      expect(sc.ecosystemConditionIndexRaw).toBe(raw)
      expect(sc.ecosystemConditionIndex).toBe(shown)
      const html = renderReview(m, { scenarioId: 'existing', functionId: order[0] }, null, null)
      expect(html).toMatch(new RegExp(`rv-eci">${shown.toFixed(2).replace('.', '\\.')}</span>\\s*<span class="rv-band ${cls}">${label}</span>`))
    }
  })

  it('compares the scenarios as SFARI does', () => {
    for (const [name, want] of Object.entries<any>(R.files)) {
      const cmp = reviewOf(name).comparison
      if (want.scenarios.length < 2) {
        expect(cmp, name).toBeNull()
        continue
      }
      expect(cmp!.names, name).toEqual(want.comparison.names)
      expect(cmp!.rows.map((r) => r.key), name).toEqual(want.comparison.rows.map((r: any) => r.key))
      cmp!.rows.forEach((r, i) => {
        const w = want.comparison.rows[i]
        expect([r.label, r.group, r.digits], w.key).toEqual([w.label, w.group, w.digits])
        expect(r.values.map((v) => fmtMeasure(v, r.digits)), w.key).toEqual(w.values)
        expect(r.deltas, w.key).toEqual(w.deltas)
        expect(r.deltas.map((d) => fmtDelta(d, r.digits)), w.key).toEqual(w.deltaText)
        expect(r.deltas.map(deltaSign), w.key).toEqual(w.signs)
      })
    }
  })

  it('holds evidence the adapters give for the same lookups', () => {
    expect(ATTACHED_SOURCE).toBe(XS_MANNING_SOURCE)
    for (const [name, want] of Object.entries<any>(R.files)) {
      if (!want.pull) continue
      const got = evaluate(want.pull.ci, want.pull.state, resolveAnchor(want.pull.ci), want.pull.prefetched)
      expect(got, name).toEqual(want.pull.evidence)
      expect(sfari.load(readText(bytesOf(name))).evidence, name).toEqual(want.pull.evidence)
    }
  })
})

describe('the scenarios (S05)', () => {
  const m = reviewOf(MAIN)
  it('labels the scenario the file was saved on and the baseline apart', () => {
    expect(m.shownId).toBe('s2')
    expect(m.scenarios.map((s) => [s.id, s.isExisting, s.isShownInFile])).toEqual([['existing', true, false], ['s2', false, true]])
    const html = renderReview(m, { scenarioId: 's2', functionId: 'floodplain-connectivity' }, null, null)
    expect(html).toContain('Reconnected reach is shown. It is the scenario the file was saved on. Existing Conditions is the baseline.')
    const other = renderReview(m, { scenarioId: 'existing', functionId: 'floodplain-connectivity' }, null, null)
    expect(other).toContain('Existing Conditions is shown. It is the baseline. The file was saved on Reconnected reach.')
  })

  it("keeps each scenario's entries and photos with it, and the evidence with the reach", () => {
    const ex = scenario(m, 'existing')
    const alt = scenario(m, 's2')
    expect([ex.photoCount, alt.photoCount]).toEqual([3, 0])
    expect(fn(ex, 'floodplain-connectivity').score.state).toBe('blank')
    expect(fn(alt, 'floodplain-connectivity').score.value).toBe(12)
    expect(metric(ex, LATERAL).rating.state).toBe('blank')
    expect(metric(alt, LATERAL).rating.value).toBe('Agree')
    for (const f of ex.functions) {
      f.metrics.forEach((mm, i) => expect(fn(alt, f.id).metrics[i].evidence, mm.id).toEqual(mm.evidence))
    }
    const html = renderReview(m, { scenarioId: 's2', functionId: 'floodplain-connectivity' }, null, null)
    expect(html).toContain('No photo in Reconnected reach. Existing Conditions holds 2 for this metric. A copied scenario starts without photos.')
    expect(html).toContain('Photos are saved with a scenario. Existing Conditions holds 3 and Reconnected reach holds none.')
  })

  it('changes nothing by showing another scenario or function', () => {
    const before = JSON.stringify(m)
    renderReview(m, { scenarioId: 'existing', functionId: 'sediment-continuity' }, null, null)
    renderReview(m, { scenarioId: 's2', functionId: 'habitat-provision' }, null, null)
    renderReview(m, { scenarioId: 'existing', functionId: 'floodplain-connectivity' }, null, null)
    expect(JSON.stringify(m)).toBe(before)
    expect(m.shownId).toBe('s2')
    expect(firstFunction(m, 'existing')).toBe('floodplain-connectivity')
    expect(firstFunction(m, 's2')).toBe('catchment-hydrology')
    expect(statusText(m, { scenarioId: 'existing', functionId: 'floodplain-connectivity' })).toBe('Showing Floodplain connectivity in Existing Conditions.')
  })
})

describe('what was scored (S06)', () => {
  const m = reviewOf(MAIN)
  const ex = scenario(m, 'existing')

  it('tells a blank, an entered zero, a Not Applicable metric and a score that differs from its suggestion apart', () => {
    expect(ex.blank).toEqual(['floodplain-connectivity'])
    expect(ex.zero).toEqual(['sediment-continuity'])
    expect(fn(ex, 'floodplain-connectivity').score).toEqual({ state: 'blank', value: null, saved: '' })
    expect(fn(ex, 'sediment-continuity').score).toEqual({ state: 'zero', value: 0, saved: '0' })
    const ce = fn(ex, 'channel-evolution')
    expect([ce.score.value, ce.suggestion]).toEqual([6, 10])
    expect(ce.metrics.map((x) => x.rating.state)).toEqual(['rated', 'rated', 'rated', 'na'])
    expect(fn(ex, 'floodplain-connectivity').metrics.map((x) => x.rating.state)).toEqual(['rated', 'rated', 'rated', 'blank'])
    expect(fn(ex, 'floodplain-connectivity').suggestion).toBe(8)
  })

  it('says so on the page', () => {
    const blank = renderReview(m, { scenarioId: 'existing', functionId: 'floodplain-connectivity' }, null, null)
    expect(blank).toContain('No score entered')
    expect(blank).toContain('No score was entered for it. SFARI counts a function with no score as zero in the index. Nobody entered a zero.')
    expect(blank).toContain('19 of 20 functions have a score.')
    expect(blank).toContain('One function is blank.')
    expect(blank).toContain('Each blank function counts as zero in the index, against the full maximum. Nobody entered those zeros.')
    expect(blank).toContain('>0.52<')
    expect(blank).toContain('Unrounded 0.522710.')
    const zero = renderReview(m, { scenarioId: 'existing', functionId: 'sediment-continuity' }, null, null)
    expect(zero).toContain('0 of 15')
    expect(zero).toContain('The assessor entered 0. It is a score, not a blank.')
    const differs = renderReview(m, { scenarioId: 'existing', functionId: 'channel-evolution' }, null, null)
    expect(differs).toContain('6 of 15')
    expect(differs).toContain('Recent incision upstream of the crossing outweighs the bank condition.')
    expect(differs).toContain('1, left out of the suggestion')
    // nothing to type into, nothing to follow out of the page
    for (const html of [blank, zero, differs]) {
      expect(html).not.toMatch(/<(input|select|textarea|a|form|iframe|script)\b/)
      expect(html).not.toContain(' style=')
      expect(html).not.toMatch(/(src|href)="(?!data:image\/)/)
    }
  })

  it('gives a blank and an entered zero the same index and different category labels', () => {
    const zeroed = review(changed((raw) => { raw.scenarios.items[0].state.function_scores['floodplain-connectivity'] = { score: 0 } }))
    const z = scenario(zeroed, 'existing')
    expect(z.zero).toEqual(['floodplain-connectivity', 'sediment-continuity'])
    expect(z.scoredCount).toBe(20)
    expect(z.scored!.ecosystemConditionIndexRaw).toBe(ex.scored!.ecosystemConditionIndexRaw)
    expect(z.scored!.subIndicesRaw).toEqual(ex.scored!.subIndicesRaw)
    expect([ex.scored!.categorySubIndices.Hydraulics, ex.scored!.categoryLabels.Hydraulics]).toEqual([0.51, 'Functioning-at-Risk'])
    expect([z.scored!.categorySubIndices.Hydraulics, z.scored!.categoryLabels.Hydraulics]).toEqual([0.38, 'Non-Functioning'])
  })

  it('reads the other ways a score can be missing as blank', () => {
    for (const rec of [{}, { note: 'no call yet' }, { score: null }, null]) {
      const got = review(changed((raw) => { raw.scenarios.items[0].state.function_scores['catchment-hydrology'] = rec }))
      expect(fn(scenario(got, 'existing'), 'catchment-hydrology').score.state, JSON.stringify(rec)).toBe('blank')
      expect(scenario(got, 'existing').scoredCount).toBe(18)
    }
  })
})

describe('which observations exist (S07)', () => {
  const lateral = (name: string) => metric(scenario(reviewOf(name), 'existing'), LATERAL).evidence

  it('tells a layer that did not answer, no wetland found, wetland area and an entrenchment ratio alone apart', () => {
    const missing = lateral(MAIN)
    expect([missing.state, missing.note, missing.confidence, missing.suggested, missing.shown]).toEqual(
      ['unavailable', 'NWI did not answer. Inspect NWI + 3DEP hillshade for floodplain features.', null, null, ''])
    const none = lateral('cedar-run-reach-04-no-wetland.json')
    expect([none.state, none.note, none.confidence]).toEqual(['unavailable', 'Inspect NWI + 3DEP hillshade for floodplain features.', null])
    const strips = lateral('cedar-run-reach-04-strips.json')
    expect([strips.state, strips.shown, strips.confidence, strips.suggested]).toEqual(
      ['ok', '12.4 ac of NWI wetland within 150 m of the reach (13.9% of the strip), 1.85 ac of it riverine', 'L', null])
    const er = lateral('cedar-run-reach-04-entrenchment-only.json')
    expect([er.state, er.shown, er.confidence, er.suggested]).toEqual(
      ['ok', 'entrenchment ratio 2.31 (reach median, 3DEP sections); NWI did not answer', 'L', null])
  })

  it('shows a record only where the file holds one, never from what the method could look up', () => {
    const ex = scenario(reviewOf(MAIN), 'existing')
    const all = ex.functions.flatMap((f) => f.metrics)
    expect(all.length).toBe(80)
    expect(all.filter((x) => x.evidence.state !== 'none').length).toBe(22)
    expect(all.filter((x) => x.capability !== null).length).toBe(26)
    // a desktop source is listed, and the file holds no record
    const listed = all.filter((x) => x.capability !== null && x.evidence.state === 'none').map((x) => x.id)
    expect(listed).toEqual(['reach-inflow-local-runoff-diversions', 'low-flow-baseflow-dynamics-low-flow-velocity',
      'low-flow-baseflow-dynamics-low-flow-depth', 'high-flow-dynamics-bed-mobilization-frequency',
      'channel-floodplain-dynamics-bank-migration-and-meander'])
    const html = renderReview(reviewOf(MAIN), { scenarioId: 'existing', functionId: 'floodplain-connectivity' }, null, null)
    expect(html).toContain('A record with no value.')
    expect(html).toContain('NWI did not answer. Inspect NWI + 3DEP hillshade for floodplain features.')
    expect(html).toContain('The method lists no desktop source for this metric. It is a field observation.')
    expect(html).toContain('not recorded in the file')
    expect(html).not.toContain('Confidence')
    const inflow = renderReview(reviewOf(MAIN), { scenarioId: 'existing', functionId: 'reach-inflow' }, null, null)
    expect(inflow).toContain('That is what the tool can look up. It is not an observation.')
    expect(inflow).toContain('Confidence')
  })
})

describe('files the reader refuses or takes with changes (S08)', () => {
  it('refuses what SFARI refuses, in its words', () => {
    for (const p of R.problems.filter((x: any) => x.refusal !== null)) {
      const got = reviewFile(utf8(p.text), p.name)
      expect(got.ok, p.name).toBe(false)
      if (!got.ok) {
        expect(got.refusal, p.name).toBe(p.refusal)
        expect(got.said, p.name).toBe(`Could not load assessment: ${p.refusal}`)
      }
    }
    const bad = reviewFile(new Uint8Array([0xff, 0xfe, 0x7b]), 'bytes.json')
    expect(bad.ok ? '' : bad.refusal).toBe("'utf-8' codec can't decode byte 0xff in position 0: invalid start byte")
    const large = reviewFile(new Uint8Array(1024 * 1024 + 1), 'large.json', { maxBytes: 1024 * 1024 })
    expect(large.ok ? '' : large.refusal).toBe('the file is larger than 1 MB.')
    expect(renderRefusal('Could not load assessment: x', true)).toContain('The review below is still the file opened before.')
  })

  it('reads the rest as SFARI reads it', () => {
    for (const p of R.problems.filter((x: any) => x.refusal === null)) {
      expect(digestOf(sfari.load(readText(utf8(p.text)))), p.name).toBe(p.loadedDigest)
    }
  })

  const read = (name: string) => review(utf8(problem(name).text), name)

  it('says what the reader left out', () => {
    const dup = read('duplicate-scenario')
    expect(dup.scenarios.map((s) => s.name)).toEqual(['Existing Conditions', 'Reconnected reach'])
    expect(dup.notices.find((n) => n.kind === 'scenario-dropped')!.text).toBe(
      'The reader did not take every scenario the file lists. It left out entry 3, "Second copy" (its id "s2" is used by an earlier scenario).')
    const active = read('unknown-active')
    expect(active.shownId).toBe('existing')
    expect(active.notices.find((n) => n.kind === 'shown-not-found')!.text).toBe(
      'The file names "s9" as the scenario it was saved on. No such scenario was read, so Existing Conditions is shown.')
    const base = read('no-existing-item')
    expect(kinds(base)).toContain('no-existing')
    expect(scenario(base, 'existing').scoredCount).toBe(0)
    expect(scenario(base, 'existing').scored).toBeNull()
    expect(kinds(read('no-delineation'))).toContain('no-delineation')
    expect(kinds(read('no-evidence'))).toContain('no-evidence')
    const ids = read('unknown-ids')
    expect(kinds(ids)).toEqual(expect.arrayContaining(['unknown-function', 'unknown-metric', 'unknown-evidence']))
    expect(scenario(ids, 'existing').scored!.ecosystemConditionIndexRaw).toBe(scenario(reviewOf(MAIN), 'existing').scored!.ecosystemConditionIndexRaw)
    expect(scenario(ids, 'existing').scoredCount).toBe(19)
  })

  it('holds the index when a score is not one SFARI writes', () => {
    for (const [name, saved] of [['score-out-of-range', '40'], ['score-as-text', '"8"'], ['score-a-fraction', '7.5']]) {
      const m = read(name)
      const ex = scenario(m, 'existing')
      expect(fn(ex, 'sediment-continuity').score, name).toEqual({ state: 'invalid', value: null, saved })
      expect(ex.invalid, name).toEqual(['sediment-continuity'])
      expect(ex.scored, name).toBeNull()
      expect(ex.held, name).toContain('not a whole number from 0 to 15')
      expect(m.comparison, name).toBeNull()
      // the other scenario is still scored
      expect(scenario(m, 's2').scored!.ecosystemConditionIndex, name).toBe(0.61)
      const html = renderReview(m, { scenarioId: 'existing', functionId: 'sediment-continuity' }, null, null)
      expect(html, name).toContain('No index for this scenario.')
      expect(html, name).toContain(`The file holds ${saved} where the score should be.`)
    }
  })

  it('draws only photos that are in the file and whole', () => {
    const remote = read('photo-not-embedded')
    const cut = read('photo-cut-short')
    const id = 'floodplain-connectivity-floodplain-complexity'
    const [a, b] = metric(scenario(remote, 'existing'), id).photos
    expect([a.ok, a.uri, a.problem]).toEqual([false, null, 'It is not embedded in the file. It points outside the file and is not opened.'])
    expect(b.ok).toBe(true)
    const [c, d] = metric(scenario(cut, 'existing'), id).photos
    expect(c.ok).toBe(true)
    expect([d.ok, d.uri, d.problem]).toEqual([false, null, 'Its image data is cut short.'])
    const html = renderReview(remote, { scenarioId: 'existing', functionId: 'floodplain-connectivity' }, null, null)
    expect(html).not.toContain('example.invalid')
    expect(html).toContain('Photo p1 is not drawn. It is not embedded in the file. It points outside the file and is not opened.')
    expect(kinds(remote)).toContain('photo')
    // the main file's three photos are whole
    const ok = scenario(reviewOf(MAIN), 'existing').functions.flatMap((f) => f.metrics).flatMap((x) => x.photos)
    expect(ok.map((p) => p.ok)).toEqual([true, true, true])
  })

  it('says when the numbers may not be the ones the assessor saw', () => {
    expect(kinds(read('saved-before-the-rule-change'))).toContain('saved-before-rule')
    expect(kinds(reviewOf(MAIN))).toEqual([])
    const old = read('before-the-shared-format')
    expect(kinds(old)).toEqual(expect.arrayContaining(['before-shared-format', 'function-na', 'rule-may-differ']))
    expect(old.file.savedAt).toBeNull()
    const ex = scenario(old, 'existing')
    expect(fn(ex, 'floodplain-connectivity').score.state).toBe('blank')
    expect(fn(ex, 'hyporheic-connectivity').score.value).toBe(7)
    expect(old.notices.find((n) => n.kind === 'function-na')!.text).toBe(
      'In Existing Conditions the file marks 2 functions Not Applicable (Hyporheic connectivity, Floodplain connectivity). '
      + 'SFARI no longer has that mark and the reader drops it, so each now reads as its score, or as blank.')
  })

  it('shows no index before any function is scored', () => {
    const m = read('nothing-scored')
    for (const s of m.scenarios) expect([s.scoredCount, s.scored, s.held]).toEqual([0, null, null])
    expect(renderReview(m, { scenarioId: 'existing', functionId: 'catchment-hydrology' }, null, null)).toContain('No function has a score, so there is no index yet.')
  })
})

describe('what the page is made of', () => {
  /** The files a module brings in when it runs (type-only imports bring nothing), from ``file`` on. */
  function closure(file: string, seen = new Set<string>()): Set<string> {
    if (seen.has(file)) return seen
    seen.add(file)
    if (!file.endsWith('.ts')) return seen
    const source = readFileSync(file, 'utf8')
    const specs: string[] = []
    for (const m of source.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) if (!m[1]) specs.push(m[2])
    for (const spec of specs) {
      if (!spec.startsWith('.')) {
        seen.add(`package:${spec}`)
        continue
      }
      const base = resolve(dirname(file), spec)
      const found = [base, `${base}.ts`, resolve(base, 'index.ts')].find((p) => existsSync(p) && !p.endsWith('/') && readable(p))
      if (!found) throw new Error(`${file} imports ${spec}, which was not found`)
      closure(found, seen)
    }
    return seen
  }
  const readable = (p: string) => {
    try {
      readFileSync(p)
      return true
    } catch {
      return false
    }
  }
  const rel = (p: string) => (p.startsWith('package:') ? p : p.slice(SRC.length).split('\\').join('/'))
  const ALLOWED = [
    'review/main.ts', 'review/model.ts', 'review/view.ts', 'review/review.css',
    'session/file.ts', 'session/sfari.ts', 'session/opened.ts', 'session/sfariOpened.ts',
    'shared/scenarios.ts', 'shared/shinyui.ts', 'shared/embedded.ts',
    'tools/sfari/method.ts', 'tools/sfari/compare.ts', 'tools/sfari/markup.ts',
    'app/htm.ts', 'app/pyjson.ts', 'app/pyfmt.ts', 'files/bytes.ts',
    'app/content/sfari/sfari-functions.json', 'app/content/sfari/sfari-metrics.json', 'app/content/sfari/sfari-outcome-mapping.json',
  ]

  it('brings in the reader, the scenarios and the scoring, and nothing of the map, the data or the network', () => {
    const files = [...closure(resolve(SRC, 'review/main.ts'))].map(rel).sort()
    expect(files).toEqual([...ALLOWED].sort())
  })

  it('has no call that could send, keep or write anything', () => {
    const banned = ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'localStorage', 'sessionStorage', 'indexedDB', 'caches.',
      'serviceWorker', 'showSaveFilePicker', 'showOpenFilePicker', 'createWritable', 'document.cookie', 'import(', 'Worker(', 'postMessage',
      'window.open', 'location.href', 'createObjectURL']
    for (const file of closure(resolve(SRC, 'review/main.ts'))) {
      if (!file.endsWith('.ts')) continue
      const source = readFileSync(file, 'utf8')
      for (const word of banned) expect(source.includes(word), `${rel(file)} has ${word}`).toBe(false)
    }
    const page = readFileSync(resolve(SRC, '../review.html'), 'utf8')
    expect(page).not.toMatch(/https?:/)
    expect([...page.matchAll(/<input\b[^>]*>/g)].map((m) => m[0])).toEqual(['<input id="rv-file" type="file" accept=".json,application/json" />'])
  })
})
