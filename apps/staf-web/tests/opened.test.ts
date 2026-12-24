// What Open says about a file it read with changes (src/session/opened.ts, src/session/sfariOpened.ts)
// and the photos a page draws (src/shared/embedded.ts): a file the tools wrote opens with nothing said
// and its entries untouched; a scenario the reader left out, a score SFARI could not have written, an
// older file's Not Applicable functions and a photo that is not in the file are each named; and a
// photo's address outside the file never reaches an image tag.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { outputHtml } from '../src/app/htm'
import { parseJson } from '../src/app/pyjson'
import * as deep from '../src/session/deep'
import { openedDialog } from '../src/session/dialogs'
import { scenarioSet } from '../src/session/file'
import { scenarioFacts, scenarioNotes } from '../src/session/opened'
import * as sfari from '../src/session/sfari'
import { functionNaMarks, savedText, sfariOpened, validScore } from '../src/session/sfariOpened'
import { isEmbeddedImage, PHOTO_NOT_SHOWN } from '../src/shared/embedded'
import { metricRow as deepMetricRow } from '../src/tools/deep/markup'
import { metricRow, photoThumb } from '../src/tools/sfari/markup'
import { METRICS_BY_ID, scoreAssessment } from '../src/tools/sfari/method'
import files from './fixtures/files_ref.json'
import ref from './fixtures/review/review_ref.json'

const R = ref as any
const S = (files as any).sessions
const DIR = fileURLToPath(new URL('./fixtures/review/', import.meta.url))
const MAIN = 'cedar-run-reach-04.json'
const textOf = (name: string) => readFileSync(DIR + name, 'utf8')
const problem = (name: string): string => R.problems.find((p: any) => p.name === name).text
const opened = (text: string) => sfariOpened(text, sfari.load(text))

/** The main file with one change to what it holds. */
function changed(change: (raw: any) => void): string {
  const raw = JSON.parse(textOf(MAIN))
  change(raw)
  return JSON.stringify(raw)
}
const existing = (raw: any) => raw.scenarios.items.find((s: any) => s.id === 'existing')
const scoresOf = (block: any, id: string): Record<string, any> => block.items.find((s: any) => s.id === id).state.function_scores
const indexOf = (fs: Record<string, any>) => scoreAssessment(Object.fromEntries(Object.entries(fs).map(([k, v]) => [k, v.score ?? null])))

describe('a file the tools wrote', () => {
  it('opens in SFARI with nothing said and its entries as the reader handed them', () => {
    for (const name of Object.keys(R.files)) {
      const text = textOf(name)
      const loaded = sfari.load(text)
      const got = sfariOpened(text, loaded)
      expect(got.notes, name).toEqual([])
      expect(got.scenarios, name).toBe(loaded.scenarios)
    }
  })

  it('opens in each tool with nothing said about its scenarios', () => {
    for (const d of S.dumps) {
      // a file in the shared format: the reader hands its scenarios back as they are
      expect(scenarioNotes(d.text, (parseJson(d.text) as any).scenarios), d.tool).toEqual([])
      if (d.tool === 'sfari') expect(opened(d.text).notes, d.tool).toEqual([])
    }
    for (const l of S.legacy) {
      const loaded: any = l.tool === 'sfari' ? sfari.load(l.text) : deep.load(l.text)
      expect(scenarioNotes(l.text, loaded.scenarios), `${l.tool} ${l.text.slice(0, 60)}`).toEqual([])
    }
  })
})

describe('the scenarios the reader left out', () => {
  it('names a repeated id, a scenario the file was saved on and a missing Existing Conditions', () => {
    expect(opened(problem('duplicate-scenario')).notes).toEqual([
      'Open left out a scenario the file lists. "Second copy" has the id of an earlier scenario. Saving writes the file without it.'])
    expect(opened(problem('unknown-active')).notes).toEqual(['The file was saved on a scenario that was not read, so Existing Conditions is shown.'])
    expect(opened(problem('no-existing-item')).notes).toEqual(['The file has no entry for Existing Conditions, so it is shown with nothing entered.'])
  })

  it('names every kind of entry it cannot take, and counts the ones past four', () => {
    const text = changed((raw) => {
      const alt = raw.scenarios.items[1]
      raw.scenarios.items.push('a string', { ...alt, id: '' }, { ...alt, id: 's3', name: 'History' }, { ...alt, name: 'Again' }, { ...alt, id: 's4', name: alt.name },
        { ...existing(raw), description: 'twice' })
    })
    const loaded = sfari.load(text)
    expect(scenarioSet(loaded.scenarios).items.map((s) => s.id)).toEqual(['existing', 's2'])
    expect(scenarioNotes(text, loaded.scenarios)).toEqual([
      'Open left out 5 scenarios the file lists. Entry 3 is not a scenario. "Reconnected reach" has no id. '
      + '"History" has a name that cannot be used, or the file lists more than 10 scenarios. "Again" has the id of an earlier scenario. '
      + '1 more is left out too. Saving writes the file without them.',
      'The file lists Existing Conditions more than once. Its entries are read from the first.',
    ])
    const facts = scenarioFacts(JSON.parse(text).scenarios, scenarioSet(loaded.scenarios).items, 's2')
    expect(facts.read).toEqual([0, 1])
    expect(facts.dropped.map((d) => [d.entry, d.reason])).toEqual([[3, 'not-a-scenario'], [4, 'no-id'], [5, 'name-or-count'], [6, 'id-repeated'], [7, 'name-or-count']])
    expect([facts.existing, facts.shownNotFound, facts.missing, facts.unreadable]).toEqual([2, null, false, false])
  })

  it('says when the scenarios cannot be read at all, and nothing for an older file that never had any', () => {
    const line = "The file's scenarios could not be read, so only Existing Conditions is shown."
    for (const value of [null, {}, { items: 'none' }]) {
      const text = changed((raw) => { raw.scenarios = value })
      expect(scenarioNotes(text, sfari.load(text).scenarios), JSON.stringify(value)).toEqual([line])
    }
    const older = JSON.stringify({ schemaVersion: 1, delineation: {}, metric_scores: {}, function_scores: { 'catchment-hydrology': { score: 9 } } })
    expect(opened(older).notes).toEqual([])
    const olderBad = JSON.stringify({ schemaVersion: 1, function_scores: {}, scenarios: { items: 'none' } })
    expect(opened(olderBad).notes).toEqual([line])
  })

  it('reads the same in EASI and DEEP, whose files hold the same list', () => {
    for (const d of S.dumps.filter((x: any) => x.tool !== 'sfari')) {
      const raw = JSON.parse(d.text)
      const extra = { id: 's9', name: 'Plan B', description: '', state: {} }
      raw.scenarios.items.push(extra, { ...extra, name: 'Plan C' })
      raw.scenarios.active = 's12'
      const text = JSON.stringify(raw)
      expect(scenarioNotes(text, (parseJson(text) as any).scenarios), d.tool).toEqual([
        'Open left out a scenario the file lists. "Plan C" has the id of an earlier scenario. Saving writes the file without it.',
        'The file was saved on a scenario that was not read, so Existing Conditions is shown.',
      ])
    }
  })

  it('never stops a file from opening', () => {
    expect(scenarioNotes('not json', null)).toEqual([])
    expect(scenarioNotes('[1, 2]', null)).toEqual([])
    expect(sfariOpened('not json', { delineation: {}, evidence: {}, cross_section: null, scenarios: null })).toEqual({ scenarios: null, notes: [] })
  })
})

describe('the dialog Open shows', () => {
  it('gives each line its paragraph, says the file is unchanged and closes on OK', () => {
    const html = outputHtml(openedDialog(['First line.', 'A name like "<b>" stays text.']))
    expect(html).toContain('<h4 class="modal-title">Opened with changes</h4>')
    expect(html).toContain('<p>First line.</p>')
    expect(html).toContain('<p>A name like "&lt;b&gt;" stays text.</p>')
    expect(html).toContain('<p class="staf-opened-kept">The file itself is unchanged.</p>')
    expect(html).toMatch(/<button class="btn btn-default sfari-btn primary staf-btn" type="button" data-dismiss="modal" data-bs-dismiss="modal">OK<\/button>/)
    // closing it by a click outside or Escape is allowed: nothing is asked
    expect(html).not.toContain('data-bs-backdrop="static"')
  })
})

describe('a score SFARI could not have written', () => {
  it('is left blank and named, with the saved value', () => {
    for (const [name, saved] of [['score-out-of-range', '40'], ['score-as-text', '"8"'], ['score-a-fraction', '7.5']]) {
      const text = problem(name)
      const loaded = sfari.load(text)
      const got = sfariOpened(text, loaded)
      expect(got.notes, name).toEqual([
        `Open left a score blank. SFARI scores are whole numbers from 0 to 15, and the file holds ${saved} for Sediment continuity in Existing Conditions.`])
      // the worksheet gets the entry without its score; the reader's own block is not touched
      expect(scoresOf(got.scenarios, 'existing')['sediment-continuity'], name).toEqual({ note: scoresOf(loaded.scenarios, 'existing')['sediment-continuity'].note })
      expect('score' in scoresOf(loaded.scenarios, 'existing')['sediment-continuity'], name).toBe(true)
      expect(scoresOf(got.scenarios, 's2'), name).toEqual(scoresOf(loaded.scenarios, 's2'))
      // the index is the main file's, where that function holds an entered zero: a blank counts the same
      expect(indexOf(scoresOf(got.scenarios, 'existing')).ecosystemConditionIndexRaw, name)
        .toBe(indexOf(scoresOf(sfari.load(textOf(MAIN)).scenarios, 'existing')).ecosystemConditionIndexRaw)
      // nothing more to say once it is left out
      expect(sfariOpened(text, { ...loaded, scenarios: got.scenarios }).notes, name).toEqual([])
    }
  })

  it('covers every way a score can be wrong, in every scenario the reader took', () => {
    const text = changed((raw) => {
      const fs = existing(raw).state.function_scores
      fs['catchment-hydrology'].score = -1
      fs['surface-water-storage'].score = 16
      fs['reach-inflow'].score = true
      fs['streamflow-regime'] = 7
      fs['low-flow-baseflow-dynamics'] = null
      raw.scenarios.items[1].state.function_scores['high-flow-dynamics'].score = [3]
      raw.scenarios.items[1].state.function_scores['floodplain-connectivity'].score = { v: 1 }
      // a scenario the reader leaves out is not looked at
      raw.scenarios.items.push({ ...raw.scenarios.items[1], state: { function_scores: { 'catchment-hydrology': { score: 99 } }, metric_scores: {} } })
    })
    const got = opened(text)
    expect(got.notes).toEqual([
      'Open left out a scenario the file lists. "Reconnected reach" has the id of an earlier scenario. Saving writes the file without it.',
      'Open left 5 scores blank. SFARI scores are whole numbers from 0 to 15, and the file holds -1 for Catchment hydrology in Existing Conditions, '
      + '16 for Surface water storage in Existing Conditions, true for Reach inflow in Existing Conditions, a list for High flow dynamics in Reconnected reach and 1 more.',
      'Open left out an entry that is not a score record (Streamflow regime in Existing Conditions).',
    ])
    const fs = scoresOf(got.scenarios, 'existing')
    expect(['catchment-hydrology', 'surface-water-storage', 'reach-inflow'].map((k) => 'score' in fs[k])).toEqual([false, false, false])
    expect(['streamflow-regime', 'low-flow-baseflow-dynamics'].map((k) => k in fs)).toEqual([false, false])
    expect(Number.isFinite(indexOf(fs).ecosystemConditionIndexRaw)).toBe(true)
  })

  it('knows a score from what is not one', () => {
    expect([0, 7, 15].every(validScore)).toBe(true)
    expect([-1, 16, 7.5, '7', true, null, undefined, NaN, Infinity, [7], { score: 7 }].some(validScore)).toBe(false)
    expect(['x', 40, false, {}, [], null].map(savedText)).toEqual(['"x"', '40', 'false', 'an object', 'a list', 'null'])
  })
})

describe("an older file's Not Applicable functions", () => {
  it('are named, with what they read as now', () => {
    const text = problem('before-the-shared-format')
    expect(functionNaMarks(JSON.parse(text), true)).toEqual([{ scenario: 'Existing Conditions', functions: ['hyporheic-connectivity', 'floodplain-connectivity'] }])
    expect(opened(text).notes).toEqual([
      'The file marks 2 functions Not Applicable (Hyporheic connectivity and Floodplain connectivity in Existing Conditions). '
      + 'SFARI no longer has that choice for a function. Each shows its saved score, or is blank and counts as zero in the index.'])
    const one = changed((raw) => { raw.scenarios.items[1].state.function_scores['reach-inflow'].na = true })
    expect(opened(one).notes).toEqual([
      'The file marks a function Not Applicable (Reach inflow in Reconnected reach). '
      + 'SFARI no longer has that choice for a function. It shows its saved score, or is blank and counts as zero in the index.'])
  })
})

describe('a photo that is not in the file', () => {
  const COMPLEXITY = 'floodplain-connectivity-floodplain-complexity'
  /** the tile a row shows in place of a photo that is not in the file */
  const TILE = new RegExp(`<span title="${PHOTO_NOT_SHOWN.replace('.', '\\.')}" style="[^"]+" class="sfari-thumb">Not shown</span>`)

  it('is named, kept as saved and never given to an image tag', () => {
    const text = problem('photo-not-embedded')
    const loaded = sfari.load(text)
    const got = sfariOpened(text, loaded)
    expect(got.notes).toEqual([`A photo is not shown, because its image is not in the file itself (${METRICS_BY_ID.get(COMPLEXITY)!.name} in Existing Conditions).`])
    expect(got.scenarios).toBe(loaded.scenarios)
    const rec = loaded.scenarios!.items.find((s: any) => s.id === 'existing').state.metric_scores[COMPLEXITY]
    expect(rec.photos.map((p: any) => isEmbeddedImage(p.uri))).toEqual([false, true])
    const html = outputHtml(metricRow(METRICS_BY_ID.get(COMPLEXITY)!, rec, undefined, false))
    expect(html).not.toContain('example.invalid')
    expect(html).toMatch(TILE)
    expect(html.match(/<img /g)).toHaveLength(1)
    expect(html).toContain(`<img src="${rec.photos[1].uri}" class="sfari-thumb"/>`)
    // both stay in the row, so either can be removed
    expect(html.match(/class="sfari-photo-rm"/g)).toHaveLength(2)
  })

  it("is kept out of DEEP's rows the same way", () => {
    const inFile = 'data:image/jpeg;base64,/9j/4AAQ'
    const html = outputHtml(deepMetricRow({ metricId: 'bank-height-ratio', metricName: 'Bank height ratio' } as any,
      { photos: [{ id: 'a', uri: 'https://example.invalid/a.jpg' }, { id: 'b', uri: inFile }] }, null))
    expect(html).not.toContain('example.invalid')
    expect(html).toMatch(TILE)
    expect(html).toContain(`<img src="${inFile}" class="sfari-thumb"/>`)
  })

  it('says nothing of a photo whose image is in the file', () => {
    expect(opened(problem('photo-cut-short')).notes).toEqual([])
    expect(opened(textOf(MAIN)).notes).toEqual([])
  })

  it('counts the photos and names each metric once', () => {
    const text = changed((raw) => {
      const ms = existing(raw).state.metric_scores
      ms[COMPLEXITY] = { ...ms[COMPLEXITY], photos: [{ id: 'a', uri: 'https://example.invalid/a.jpg' }, { id: 'b', uri: 'C:/photos/b.jpg' }, 'c'] }
    })
    expect(opened(text).notes).toEqual([`3 photos are not shown, because their images are not in the file itself (${METRICS_BY_ID.get(COMPLEXITY)!.name} in Existing Conditions).`])
  })

  it('takes only an address that carries its own image', () => {
    for (const uri of ['data:image/jpeg;base64,/9j/4AAQ', 'DATA:IMAGE/PNG;BASE64,iVBORw0K', 'data:image/svg+xml;base64,PHN2Zy8+']) {
      expect(isEmbeddedImage(uri), uri).toBe(true)
      expect(outputHtml(photoThumb(uri)).trim(), uri).toBe(`<img src="${uri}" class="sfari-thumb"/>`)
    }
    for (const uri of ['https://example.invalid/a.jpg', '//example.invalid/a.jpg', 'file:///C:/a.jpg', 'C:/a.jpg', 'a.jpg', 'javascript:void 0',
      'data:text/html;base64,PGI+', 'data:image/jpeg,raw', ' data:image/jpeg;base64,AAAA', '', null, undefined, 5, {}]) {
      expect(isEmbeddedImage(uri), String(uri)).toBe(false)
      expect(outputHtml(photoThumb(uri)), String(uri)).toMatch(TILE)
    }
  })
})
