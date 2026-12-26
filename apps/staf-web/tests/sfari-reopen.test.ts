// SFARI's edit, save and reopen (River Suite stream checks S10 to S12, as a web tool has them).
//
// * What Open leaves out of a file and says (src/session/sfariOpened.ts): a rating that is no rating, a
//   note that is no text, photos that are no list, an entry that is no record, entries for a metric or a
//   function SFARI does not have, a scenario whose entries cannot be read, desktop evidence that cannot be
//   read and a suggested rating that is none. Each is said once: the file Save then writes has nothing
//   left to say.
// * Open's check that a file can be shown whole (tools/sfari/worksheet.ts drawCheck): the files the tools
//   wrote pass, and a file that would stop a function's page or the report is refused.
// * The score card's Clear, which takes a score back, and the count of scored functions, which takes in
//   SFARI's own functions and no other entry.
//
// opened.test.ts holds what Open said before this (scenarios left out, scores, an older file's Not
// Applicable marks, photos kept outside the file).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { outputHtml } from '../src/app/htm'
import * as sfari from '../src/session/sfari'
import { hasEntries, notAssessment, readableEvidence, sfariOpened, siteUnreadable, validRating } from '../src/session/sfariOpened'
import { XS_MANNING_SOURCE } from '../src/tools/sfari/evidence'
import { rollupRail, scoreCard } from '../src/tools/sfari/markup'
import { FN_BY_ID, FN_IDS, LIKERT_NA, LIKERT_ORDER, METRICS_BY_FN, METRICS_BY_ID, scoreAssessment } from '../src/tools/sfari/method'
import files from './fixtures/files_ref.json'
import ref from './fixtures/review/review_ref.json'

type Obj = Record<string, any>
const R = ref as any
const S = (files as any).sessions
const DIR = fileURLToPath(new URL('./fixtures/review/', import.meta.url))
const MAIN = 'cedar-run-reach-04.json'
const textOf = (name: string) => readFileSync(DIR + name, 'utf8')
const EC = 'Existing Conditions'

/** The main file with one change to what it holds. */
function changed(change: (raw: any) => void): string {
  const raw = JSON.parse(textOf(MAIN))
  change(raw)
  return JSON.stringify(raw)
}
const existing = (raw: any) => raw.scenarios.items.find((s: any) => s.id === 'existing')
const alternative = (raw: any) => raw.scenarios.items.find((s: any) => s.id === 's2')
const entries = (block: any, id: string): Obj => block.items.find((s: any) => s.id === id).state
const open = (text: string) => {
  const st = sfari.load(text)
  return { st, got: sfariOpened(text, st) }
}
const metric = (id: string) => METRICS_BY_ID.get(id)!.name
const fn = (id: string) => FN_BY_ID.get(id)!.name
const RATINGS = "SFARI's ratings are Strongly Agree, Agree, Neutral, Disagree, Strongly Disagree and Not Applicable"
/** the last line, whenever Open left something out or left it blank */
const SAVE = 'Saving writes the file without what Open left out or left blank.'
const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ=='
// four metrics of the first function, and two the fixture has desktop evidence for
const [A, B, C, D] = METRICS_BY_FN.get(FN_IDS[0])!.map((m) => m.metricId)
const LATE = METRICS_BY_FN.get(FN_IDS[15])![0].metricId

describe('a file that is no assessment at all', () => {
  it('is told from an older SFARI file, which names no format either', () => {
    // no format, not SFARI's by its own word, and no entries of SFARI's. A site, evidence, a cross-section
    // or scenarios alone do not make a file SFARI's: the library's EASI project file holds "evidence",
    // and a DEEP test record a site
    for (const text of ['{}', '{"hello": 1}', '{"type": "FeatureCollection", "features": []}', '{"schemaVersion": "1.2", "assessmentId": "x", "metricsByFunction": {}}',
      '{"method": "other"}', '{"assessmentId": "x", "version": 3, "contentDigest": "abc"}', '{"delineation": {}}', '{"scenarios": null}', '{"evidence": {}}',
      '{"cross_section": null}', '{"schemaVersion": 2, "project": {"name": "x"}, "evidence": []}']) {
      expect(notAssessment(text), text).toBe(true)
      // (the reader takes each as an older file with nothing in it, as the Shiny reader does)
      expect(Object.keys(sfari.load(text).delineation), text).toEqual([])
    }
    // an older SFARI file, however little it holds: it names SFARI, or holds SFARI's entries (every SFARI
    // before the shared format wrote both)
    for (const text of ['{"metric_scores": {}}', '{"function_scores": {}}', '{"method": " sfari "}', '{"method": "SFARI", "delineation": {}}',
      ...S.legacy.filter((x: Obj) => x.tool === 'sfari').map((x: Obj) => x.text)]) {
      expect(notAssessment(text), text.slice(0, 60)).toBe(false)
    }
    // a file in the shared format is the reader's to take or refuse, and so is what is no object
    for (const text of [textOf(MAIN), '{"format": "other"}', '  {\n  "format": "staf-assessment", "tool": "SFARI"}', 'not json', '[1, 2]', 'true', '']) {
      expect(notAssessment(text), text.slice(0, 40)).toBe(false)
    }
  })
})

describe('a rating SFARI could not have written', () => {
  it('is left blank and named, with the saved value', () => {
    const text = changed((raw) => {
      const ms = existing(raw).state.metric_scores
      ms[A].likert = 'Maybe'
      ms[B].likert = 'neutral'
      ms[C].likert = 3
      ms[D].likert = { v: 'Agree' }
    })
    const { st, got } = open(text)
    expect(got.notes).toEqual([`Open left 4 ratings blank. ${RATINGS}, and the file holds "Maybe" for ${metric(A)} in ${EC}, "neutral" for ${metric(B)} in ${EC}, `
      + `3 for ${metric(C)} in ${EC} and an object for ${metric(D)} in ${EC}.`, SAVE])
    const ms = entries(got.scenarios, 'existing').metric_scores
    expect([A, B, C, D].map((m) => 'likert' in ms[m])).toEqual([false, false, false, false])
    // the reader's own block is not touched, and the other scenario is as it was
    expect(entries(st.scenarios, 'existing').metric_scores[A].likert).toBe('Maybe')
    expect(entries(got.scenarios, 's2')).toEqual(entries(st.scenarios, 's2'))
  })

  it('names one, and says nothing of the ratings SFARI writes', () => {
    const one = changed((raw) => { alternative(raw).state.metric_scores[A].likert = false })
    expect(open(one).got.notes).toEqual([`Open left a rating blank. ${RATINGS}, and the file holds false for ${metric(A)} in Reconnected reach.`, SAVE])
    const fine = changed((raw) => {
      const ms = existing(raw).state.metric_scores
      const ids = Object.keys(ms)
      ;[...LIKERT_ORDER, LIKERT_NA, null, ''].forEach((v, i) => { ms[ids[i]].likert = v })
    })
    const { st, got } = open(fine)
    expect(got.notes).toEqual([])
    expect(got.scenarios).toBe(st.scenarios)
    expect([...LIKERT_ORDER, LIKERT_NA].every(validRating)).toBe(true)
    expect(['agree', 'Maybe', '', 3, null, undefined, true, ['Agree'], { likert: 'Agree' }].some(validRating)).toBe(false)
  })
})

describe('an entry that is not what SFARI writes there', () => {
  it('a note that is no text is left out and named, a function\'s and a metric\'s', () => {
    const text = changed((raw) => {
      existing(raw).state.function_scores[FN_IDS[5]].note = ['x']
      existing(raw).state.metric_scores[LATE].note = 5
      alternative(raw).state.metric_scores[A].note = { a: 1 }
      // nothing at all where a note goes is no note, and is not spoken of
      existing(raw).state.metric_scores[A].note = null
    })
    const { got } = open(text)
    expect(got.notes).toEqual([`Open left out 3 notes that are not text (${fn(FN_IDS[5])} in ${EC}, ${metric(LATE)} in ${EC} and ${metric(A)} in Reconnected reach).`, SAVE])
    expect('note' in entries(got.scenarios, 'existing').function_scores[FN_IDS[5]]).toBe(false)
    expect('note' in entries(got.scenarios, 'existing').metric_scores[LATE]).toBe(false)
    // its score and its rating stay
    expect(entries(got.scenarios, 'existing').function_scores[FN_IDS[5]].score).toBe(JSON.parse(textOf(MAIN)).scenarios.items[0].state.function_scores[FN_IDS[5]].score)
    expect(entries(got.scenarios, 'existing').metric_scores[LATE].likert).toBe(JSON.parse(textOf(MAIN)).scenarios.items[0].state.metric_scores[LATE].likert)
  })

  it('photos that are no list, and a record that is no record, are left out and named', () => {
    const text = changed((raw) => {
      const ms = existing(raw).state.metric_scores
      ms[A].photos = 'p1'
      ms[B] = 'Agree'
      ms[C] = ['Agree']
      ms[D] = null
    })
    const { got } = open(text)
    expect(got.notes).toEqual([
      `Open could not read what the file holds for 2 metrics, and left it out (${metric(B)} in ${EC} and ${metric(C)} in ${EC}).`,
      `Open could not read the photos of ${metric(A)} in ${EC}, and left them out.`,
      SAVE,
    ])
    const ms = entries(got.scenarios, 'existing').metric_scores
    expect('photos' in ms[A]).toBe(false)
    expect([B, C, D].map((m) => m in ms)).toEqual([false, false, false])
    // one of each, and a function's: named as what it is
    const one = changed((raw) => {
      existing(raw).state.metric_scores[B] = 7
      existing(raw).state.function_scores[FN_IDS[5]] = 'high'
      alternative(raw).state.metric_scores[A].photos = { id: 'p1' }
      alternative(raw).state.metric_scores[B].photos = 4
    })
    expect(open(one).got.notes).toEqual([
      `Open could not read what the file holds for ${fn(FN_IDS[5])} in ${EC}, and left it out.`,
      `Open could not read what the file holds for ${metric(B)} in ${EC}, and left it out.`,
      `Open could not read the photos of 2 metrics, and left them out (${metric(A)} in Reconnected reach and ${metric(B)} in Reconnected reach).`,
      SAVE,
    ])
    // nothing at all where a record goes reads as not scored, or not rated, which is what the file says: nothing is said
    const none = changed((raw) => {
      existing(raw).state.metric_scores[B] = null
      existing(raw).state.function_scores[FN_IDS[5]] = null
    })
    const quiet = open(none)
    expect(quiet.got.notes).toEqual([])
    expect(B in entries(quiet.got.scenarios, 'existing').metric_scores).toBe(false)
    expect(FN_IDS[5] in entries(quiet.got.scenarios, 'existing').function_scores).toBe(false)
  })

  it('an entry for a metric SFARI does not have is left out and named', () => {
    const text = changed((raw) => {
      existing(raw).state.metric_scores['no-such-metric'] = { likert: 'Agree', note: 'kept?' }
      alternative(raw).state.metric_scores['x'.repeat(60)] = null
    })
    const { st, got } = open(text)
    expect(got.notes).toEqual([`Open left out 2 entries for metrics SFARI does not have ("no-such-metric" in ${EC} and "${'x'.repeat(39)}…" in Reconnected reach).`, SAVE])
    expect('no-such-metric' in entries(got.scenarios, 'existing').metric_scores).toBe(false)
    expect('no-such-metric' in entries(st.scenarios, 'existing').metric_scores).toBe(true)
  })

  it('an older file\'s entries for the two metrics SFARI had until 2026-09-09 are named as what they were, with what they hold', () => {
    const SHEAR = 'high-flow-dynamics-high-flow-velocity-shear-observed'
    const SOIL = 'water-soil-quality-bank-and-floodplain-soil-condition'
    expect([METRICS_BY_ID.has(SHEAR), METRICS_BY_ID.has(SOIL), METRICS_BY_ID.size]).toEqual([false, false, 80])
    const text = changed((raw) => {
      existing(raw).state.metric_scores[SHEAR] = { likert: 'Agree', note: 'Fast at the bend.', photos: [{ id: 'p1', uri: IMG }] }
      existing(raw).state.metric_scores[SOIL] = { likert: null, note: '', photos: [] }
      alternative(raw).state.metric_scores[SOIL] = { likert: 'Disagree', photos: [{ id: 'p2', uri: IMG }, { id: 'p3', uri: IMG }] }
    })
    const { got } = open(text)
    expect(got.notes).toEqual([
      // (what each holds is told, so that it can be kept elsewhere: Open leaves it out, and Save writes the file without it)
      'The file was saved by an earlier SFARI and holds 3 entries for 2 metrics SFARI no longer has (High-flow velocity/shear (observed) in Existing Conditions: '
      + 'rated Agree, a note ("Fast at the bend.") and a photo; Bank and floodplain soil condition in Existing Conditions; Bank and floodplain soil condition in Reconnected reach: '
      + 'rated Disagree and 2 photos). Open left them out.',
      SAVE,
    ])
    expect([SHEAR, SOIL].map((m) => m in entries(got.scenarios, 'existing').metric_scores)).toEqual([false, false])
    const one = changed((raw) => { alternative(raw).state.metric_scores[SOIL] = { likert: 'Disagree' } })
    expect(open(one).got.notes).toEqual(['The file was saved by an earlier SFARI and holds an entry for a metric SFARI no longer has '
      + '(Bank and floodplain soil condition in Reconnected reach: rated Disagree). Open left it out.', SAVE])
    // a note reads as it was written, on one line: its line breaks, quotation marks and backslashes are
    // not written the way code writes them
    const lines = changed((raw) => {
      existing(raw).state.metric_scores[SHEAR] = { likert: '  Strongly\nAgree ', note: ' Fast at the bend.\nScour "below" the culvert. C:\\field\\site4 ' }
    })
    expect(open(lines).got.notes[0]).toBe('The file was saved by an earlier SFARI and holds an entry for a metric SFARI no longer has '
      + '(High-flow velocity/shear (observed) in Existing Conditions: rated Strongly Agree and a note ("Fast at the bend. Scour "below" the culvert. C:\\field\\site4")). '
      + 'Open left it out.')
    // a rating of nothing but spaces is only named
    const spaces = changed((raw) => { existing(raw).state.metric_scores[SHEAR] = { likert: '   ' } })
    expect(open(spaces).got.notes[0]).toContain('in Existing Conditions: a rating). Open left it out.')
    // a long note is cut short, and a rating or a note that is no text is only named
    const long = changed((raw) => { existing(raw).state.metric_scores[SHEAR] = { likert: 7, note: 'x'.repeat(300) } })
    expect(open(long).got.notes[0]).toBe('The file was saved by an earlier SFARI and holds an entry for a metric SFARI no longer has '
      + `(High-flow velocity/shear (observed) in Existing Conditions: a rating and a note ("${'x'.repeat(79)}…")). Open left it out.`)
  })

  it('a photo with no id of its own gets one, so that its Remove takes it and no other, and nothing is said', () => {
    const text = changed((raw) => {
      existing(raw).state.metric_scores[A].photos = [{ id: 5, uri: IMG }, { uri: IMG }, { id: 'p1', uri: IMG }, { id: 'p1', uri: IMG }, { id: 'p-opened-1', uri: IMG }]
    })
    const { st, got } = open(text)
    expect(got.notes).toEqual([])
    const ids = entries(got.scenarios, 'existing').metric_scores[A].photos.map((p: Obj) => p.id)
    expect(ids).toEqual(['p-opened-2', 'p-opened-3', 'p1', 'p-opened-4', 'p-opened-1'])
    expect(entries(st.scenarios, 'existing').metric_scores[A].photos.map((p: Obj) => p.id)).toEqual([5, undefined, 'p1', 'p1', 'p-opened-1'])
    // photos SFARI wrote are the reader's own
    const fine = open(changed((raw) => { existing(raw).state.metric_scores[A].photos = [{ id: 'p1', uri: IMG }, { id: 'p2', uri: IMG }] }))
    expect(fine.got.scenarios).toBe(fine.st.scenarios)
  })

  it('a scenario whose entries cannot be read is shown with nothing entered, and that is said', () => {
    const text = changed((raw) => { alternative(raw).state = 'lost' })
    const { got } = open(text)
    expect(got.notes).toEqual(['The entries of "Reconnected reach" could not be read, so it is shown with nothing entered.', SAVE])
    expect(entries(got.scenarios, 's2')).toEqual({ metric_scores: {}, function_scores: {} })
    // a part of them, the same
    const part = changed((raw) => {
      existing(raw).state.function_scores = [1, 2]
      alternative(raw).state.metric_scores = 'none'
    })
    const two = open(part).got
    expect(two.notes).toEqual([`Open could not read the function scores of ${EC} and the metric entries of Reconnected reach, so those parts are shown with nothing entered.`, SAVE])
    expect(entries(two.scenarios, 'existing').function_scores).toEqual({})
    expect(entries(two.scenarios, 's2').metric_scores).toEqual({})
    // a scenario with no entries at all is one with nothing entered: nothing to say
    const none = changed((raw) => { alternative(raw).state = null })
    expect(open(none).got.notes).toEqual([])
  })
})

describe('desktop evidence that cannot be read', () => {
  const held = Object.keys(JSON.parse(textOf(MAIN)).toolData.evidence)
  const [E1, E2, E3] = held

  it('is left out and named: what is no record, and a record that holds something else where SFARI writes text', () => {
    const text = changed((raw) => {
      const ev = raw.toolData.evidence
      ev[E1] = 'x'
      ev[E2].value_text = { onmouseover: 'window.x=1' }
      ev[E3].note = 5
    })
    const { st, got } = open(text)
    expect(got.notes).toEqual([`Open left out desktop evidence that cannot be read (${metric(E1)}, ${metric(E2)} and ${metric(E3)}). Those metrics show no desktop evidence.`, SAVE])
    expect([E1, E2, E3].map((m) => m in got.evidence)).toEqual([false, false, false])
    expect(Object.keys(got.evidence)).toEqual(held.slice(3))
    // the reader's own is not touched
    expect(Object.keys(st.evidence)).toEqual(held)
    const one = changed((raw) => { raw.toolData.evidence[E1] = [1] })
    expect(open(one).got.notes).toEqual([`Open left out desktop evidence that cannot be read (${metric(E1)}). That metric shows no desktop evidence.`, SAVE])
    // nothing at all where a record goes is not spoken of
    const none = changed((raw) => { raw.toolData.evidence[E1] = null })
    expect(open(none).got.notes).toEqual([])
    expect(E1 in open(none).got.evidence).toBe(false)
  })

  it('that leaves no record at all is pulled again, and that is what is said', () => {
    // (nothing is promised: with no reach known for the site, nothing is pulled)
    const AGAIN = "Open could not read the file's desktop evidence, and left it out. Where the file holds the site's StreamCat reach, SFARI pulls it again."
    // every record unreadable: with none left, the worksheet pulls the site's evidence as for a file that holds none
    const every = open(changed((raw) => { for (const k of Object.keys(raw.toolData.evidence)) raw.toolData.evidence[k] = 'x' }))
    expect(every.got.notes).toEqual([AGAIN, SAVE])
    expect(every.got.evidence).toEqual({})
    // the evidence is no set of records: the reader hands on none
    for (const bad of [['x'], 'lost', 5]) {
      const got = open(changed((raw) => { raw.toolData.evidence = bad })).got
      expect(got.notes, JSON.stringify(bad)).toEqual([AGAIN, SAVE])
      expect(got.evidence).toEqual({})
    }
    // a file that holds none says nothing: the evidence is pulled, as when the site was first assessed
    for (const none of [{}, null]) expect(open(changed((raw) => { raw.toolData.evidence = none })).got.notes).toEqual([])
  })

  it('a record for a metric SFARI does not have is left out and named', () => {
    const text = changed((raw) => { raw.toolData.evidence['no-such-metric'] = { status: 'ok', value_text: '5' } })
    const { got } = open(text)
    expect(got.notes).toEqual(['Open left out desktop evidence for a metric SFARI does not have ("no-such-metric").', SAVE])
    expect(Object.keys(got.evidence)).toEqual(held)
  })

  it('a suggested rating that is none of the five SFARI suggests is not offered, and the rest of the record stays', () => {
    const text = changed((raw) => {
      raw.toolData.evidence[E1].suggested_likert = 'Maybe'
      raw.toolData.evidence[E2].suggested_likert = LIKERT_NA
      raw.toolData.evidence[E3].suggested_likert = ''
    })
    const { st, got } = open(text)
    // (Not Applicable is a rating an assessor gives and SFARI never suggests: the line does not call it no rating)
    expect(got.notes).toEqual([`Open left out 2 suggested ratings that are none of the five SFARI suggests ("Maybe" for ${metric(E1)} and "Not Applicable" for ${metric(E2)}).`, SAVE])
    expect(got.evidence[E1].suggested_likert).toBeNull()
    expect(got.evidence[E1].value_text).toBe(st.evidence[E1].value_text)
    expect(st.evidence[E1].suggested_likert).toBe('Maybe')
    expect(Object.keys(got.evidence)).toEqual(held)
    // the others are the reader's own records
    expect(got.evidence[held[5]]).toBe(st.evidence[held[5]])
  })

  it('knows a record from what is not one', () => {
    expect(readableEvidence({ status: 'ok', value_text: '5', value: { any: 'thing' }, suggested_likert: null })).toBe(true)
    expect(readableEvidence({ status: 'ok', value_text: null })).toBe(true)
    expect([null, 'x', 5, [], { value_text: 5 }, { status: {} }, { source: ['a'] }, { anchor_label: true }].some(readableEvidence)).toBe(false)
  })
})

describe('a site SFARI cannot read', () => {
  const REAL = readFileSync(fileURLToPath(new URL('./fixtures/sfari/mink-brook.json', import.meta.url)), 'utf8')
  /** The real saved file's site with one change; "@@X@@" goes into the text as the bare token X. */
  const site = (change: (d: any) => void): unknown => {
    const raw = JSON.parse(REAL)
    change(raw.delineation)
    return sfari.load(JSON.stringify(raw).replace(/"@@([^@"]+)@@"/g, '$1')).delineation
  }

  it('is not the site of any file the tools wrote', () => {
    expect(siteUnreadable(sfari.load(REAL).delineation)).toBeNull()
    for (const name of Object.keys(R.files)) expect(siteUnreadable(sfari.load(textOf(name)).delineation), name).toBeNull()
    for (const l of S.legacy.filter((x: any) => x.tool === 'sfari')) expect(siteUnreadable(sfari.load(l.text).delineation), 'an older file').toBeNull()
    expect(siteUnreadable({})).toBeNull()
    // a reach's COMID as text, and a code as a number, are the reader's to take
    expect(siteUnreadable(site((d) => { d.siteAnchor.scoredReach.comid = '9327034'; d.delineation.huc8 = 1080104 }))).toBeNull()
    // a number that is no number where SFARI reads none (the reader takes it, as Python's does: a tool
    // may write one where a value could not be worked out)
    expect(siteUnreadable(site((d) => { d.siteEngine.site.sinuosity = '@@NaN@@'; d.siteEngine.site.eromQamaCfs = '@@-Infinity@@'; d.input = { reachLengthFt: '@@Infinity@@' } }))).toBeNull()
  })

  it('is named by what it is', () => {
    const cases: [(d: any) => void, string][] = [
      [(d) => { d.delineation.snapped_lat = '43.68913' }, 'its point is not two numbers'],
      [(d) => { delete d.delineation.snapped_lon }, 'its point is not two numbers'],
      [(d) => { d.delineation.snapped_lat = '@@NaN@@' }, 'its point is not two numbers'],
      [(d) => { d.delineation.snapped_lon = '@@-Infinity@@' }, 'its point is not two numbers'],
      [(d) => { d.delineation.reach_length_ft = '@@NaN@@' }, 'its reach length is not a number'],
      [(d) => { d.siteAnchor.scoredReach.snapLat = '@@NaN@@' }, 'a point of its StreamCat reach is not two numbers'],
      [(d) => { d.delineation.drainage_area_sqkm = '37.9' }, 'its drainage area is not a number'],
      [(d) => { d.delineation.watershed_area_sqkm = [1] }, 'its watershed area is not a number'],
      [(d) => { d.delineation.reach_length_ft = { ft: 1000 } }, 'its reach length is not a number'],
      [(d) => { d.delineation.slope = true }, 'its slope is not a number'],
      [(d) => { d.delineation.stream_order = 'third' }, 'its stream order is not a number'],
      [(d) => { d.delineation.gnis_name = 5 }, "its stream's name is not text"],
      [(d) => { d.delineation.huc8 = ['01080104'] }, 'its HUC8 code is not a number or text'],
      [(d) => { d.delineation.nhdplus_id = { id: 1 } }, 'its NHDPlus id is not a number or text'],
      [(d) => { d.delineation.comid = [9327034] }, 'its COMID is not a number or text'],
      [(d) => { d.siteEngine.engineVersion = { v: '0.5.0' } }, "the site engine's record of it is not text where text goes"],
      [(d) => { d.siteEngine.reason = 5 }, "the site engine's record of it is not text where text goes"],
      [(d) => { d.siteEngine.site.ecoregionL3.code = ['58'] }, 'its ecoregion is not a code and a name'],
      [(d) => { d.siteAnchor.anchorKind = 5 }, 'the kind of its StreamCat reach is not text'],
      [(d) => { d.siteAnchor.scoredReach.snapLat = 'north' }, 'a point of its StreamCat reach is not two numbers'],
      [(d) => { d.ctx_inputs.siteAnchor.scoredReach.snapLon = null }, 'a point of its StreamCat reach is not two numbers'],
      [(d) => { d.siteAnchor.scoredReach.gnisName = ['Mink Brook'] }, 'the name of its StreamCat reach is not text'],
      [(d) => { d.siteAnchor.scoredReach.comid = { id: 9327034 } }, 'an id of its StreamCat reach is not a number or text'],
      [(d) => { d.siteAnchor.scoredReach.drainageAreaSqkm = '40' }, 'a number of its StreamCat reach is not a number'],
      [(d) => { d.siteAnchor.routing = { routedDistanceFt: '199 ft' } }, 'the route to its StreamCat reach is not in numbers'],
      [(d) => { d.siteAnchor.scoredReach.gnisName = { toString: 1 } }, 'it holds a name no tool writes'],
      [(d) => { d.siteEngine.metrics = { valueOf: 'x' } }, 'it holds a name no tool writes'],
      [(d) => { d.input = { constructor: { prototype: 1 } } }, 'it holds a name no tool writes'],
    ]
    for (const [change, why] of cases) expect(siteUnreadable(site(change)), why).toBe(why)
  })

  it('leaves the outlines to the map, which draws them or says it cannot', () => {
    // a number that is no number inside an outline is the map check's to find (app/basin.ts drawable)
    expect(siteUnreadable(site((d) => { d.watershed_geojson = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: ['@@NaN@@', 1] } }] } }))).toBeNull()
  })

  it('knows a file of entries from one that holds none', () => {
    expect(hasEntries(sfari.load(REAL).scenarios)).toBe(true)
    expect(hasEntries(null)).toBe(false)
    expect(hasEntries({ items: [{ id: 'existing', state: null }, { id: 's2', state: { metric_scores: {}, function_scores: {} } }] })).toBe(false)
    expect(hasEntries({ items: [{ id: 'existing', state: null }, { id: 's2', state: { metric_scores: {}, function_scores: { [FN_IDS[0]]: { note: 'x' } } } }] })).toBe(true)
    expect(hasEntries({ items: 'none' })).toBe(false)
  })
})

describe('a file that can be shown whole', () => {
  // the worksheet registers its downloads and writes the page's outputs: a page that holds nothing
  const leaf = (): Obj => ({ addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {}, querySelector: () => null, querySelectorAll: () => [],
    setAttribute() {}, classList: { add() {}, remove() {}, contains: () => false }, style: {}, innerHTML: '', textContent: '' })
  const el = (): Obj => ({ ...leaf(), querySelector: () => leaf() })
  const page = { addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null,
    querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el() }
  let drawCheck: (delin: Obj | null, evidence: Obj, xsGeom: unknown, scenarios: Obj | null) => void
  let SfariWorksheet: any

  beforeAll(async () => {
    vi.stubGlobal('document', page)
    vi.stubGlobal('addEventListener', () => {})
    vi.stubGlobal('removeEventListener', () => {})
    vi.stubGlobal('window', globalThis)
    ;({ drawCheck, SfariWorksheet } = await import('../src/tools/sfari/worksheet') as any)
  }, 120_000)
  afterAll(() => vi.unstubAllGlobals())

  const host = (delin: Obj | null): Obj => ({ root: null, data: null, step: () => 'review', delin: () => delin, engineState: () => null, engineLine: () => '',
    lookupStatus: () => '', sourceReady: () => false, setStep: () => {}, lookupBusy: () => false, engineProgress: () => null })
  /** A worksheet holding an opened file, off the page. */
  const sheet = (text: string) => {
    const { st, got } = open(text)
    const d = Object.keys(st.delineation).length ? st.delineation : null
    const ws = new SfariWorksheet(host(d), true)
    ws.restore(got.evidence, st.cross_section, got.scenarios)
    return { ws, d, st, got }
  }
  const check = (text: string, own = false) => {
    const { st, got } = open(text)
    drawCheck(st.delineation, own ? st.evidence : got.evidence, st.cross_section, own ? st.scenarios : got.scenarios)
  }

  it('is every file the tools wrote', () => {
    for (const name of Object.keys(R.files)) expect(() => check(textOf(name)), name).not.toThrow()
    for (const d of S.dumps.filter((x: any) => x.tool === 'sfari')) expect(() => check(d.text), 'a saved file').not.toThrow()
    for (const l of S.legacy.filter((x: any) => x.tool === 'sfari')) expect(() => check(l.text), 'an older file').not.toThrow()
    // and an empty one
    expect(() => drawCheck(null, {}, null, null)).not.toThrow()
    expect(() => drawCheck({}, {}, null, null)).not.toThrow()
  })

  it('is checked without writing its photos out: the check takes each image\'s first bytes, and the file\'s own are untouched', () => {
    const big = IMG + 'A'.repeat(1_500_000)
    const text = changed((raw) => {
      const ms = existing(raw).state.metric_scores
      for (const mid of [A, B, C, D]) ms[mid].photos = [0, 1, 2].map((i) => ({ id: `p${mid}${i}`, uri: big }))
      alternative(raw).state.metric_scores[A].photos = [{ id: 'q1', uri: big }, { id: 'q2', uri: 'https://example.org/' + 'x'.repeat(600) }]
    })
    const { st, got } = open(text)
    const began = performance.now()
    expect(() => drawCheck(st.delineation, got.evidence, st.cross_section, got.scenarios)).not.toThrow()
    const took = performance.now() - began
    // the file's own photos are as they were, for the page to draw
    expect(entries(got.scenarios, 'existing').metric_scores[A].photos.map((p: Obj) => p.uri.length)).toEqual([big.length, big.length, big.length])
    expect(entries(got.scenarios, 's2').metric_scores[A].photos[1].uri.length).toBe(620)
    // (thirteen images of 1.5 MB: written out whole, the check takes seconds, where the file with no
    // photo takes a fraction of one)
    const plain = open(textOf(MAIN))
    const t0 = performance.now()
    drawCheck(plain.st.delineation, plain.got.evidence, plain.st.cross_section, plain.got.scenarios)
    const base = performance.now() - t0
    expect(took).toBeLessThan(Math.max(base * 6, 700))
  })

  it('is a file once Open has left out what SFARI could not have written, where the file as the reader took it would have stopped a page', () => {
    const cases: [string, (raw: any) => void][] = [
      ['a note that is a number, on a function\'s page Open does not show first', (raw) => { existing(raw).state.metric_scores[LATE].note = 5 }],
      ['a function\'s note that is a list', (raw) => { existing(raw).state.function_scores[FN_IDS[5]].note = ['x'] }],
      ['photos that are a word', (raw) => { existing(raw).state.metric_scores[A].photos = 'p1' }],
    ]
    for (const [what, change] of cases) {
      const text = changed(change)
      expect(open(text).got.notes.length, what).toBe(2)
      expect(open(text).got.notes[1], what).toBe(SAVE)
      expect(() => check(text, true), what).toThrow()
      expect(() => check(text), what).not.toThrow()
    }
  })

  it('is not a file whose site holds text where the report reads a number: Open refuses it', () => {
    const text = changed((raw) => {
      raw.delineation.delineation.snapped_lat = '43.68913'
      raw.delineation.delineation.snapped_lon = -72.255669
    })
    expect(open(text).got.notes).toEqual([])
    expect(() => check(text)).toThrow()
    // the same site as numbers is fine
    const fine = changed((raw) => {
      raw.delineation.delineation.snapped_lat = 43.68913
      raw.delineation.delineation.snapped_lon = -72.255669
    })
    expect(() => check(fine)).not.toThrow()
  })

  it('says what it left out once: the file Save then writes opens with nothing more to say, and can be shown', () => {
    const held = Object.keys(JSON.parse(textOf(MAIN)).toolData.evidence)
    const text = changed((raw) => {
      const ex = existing(raw).state
      ex.metric_scores[A].likert = 'Maybe'
      ex.metric_scores[B].note = 5
      ex.metric_scores[C].photos = {}
      ex.metric_scores[D] = 'Agree'
      ex.metric_scores['no-such-metric'] = { likert: 'Agree' }
      ex.function_scores['no-such-function'] = { score: 12 }
      ex.function_scores[FN_IDS[2]].score = 7.5
      ex.function_scores[FN_IDS[3]].note = { a: 1 }
      alternative(raw).state = 'lost'
      raw.toolData.evidence[held[0]] = 'x'
      raw.toolData.evidence[held[1]].suggested_likert = 'Maybe'
      raw.toolData.evidence['no-such-metric'] = {}
    })
    const first = sheet(text)
    expect(first.got.notes.length).toBe(12)
    expect(first.got.notes[11]).toBe(SAVE)
    const again = first.ws.saveText(first.d)
    const second = open(again)
    expect(second.got.notes).toEqual([])
    expect(second.got.scenarios).toBe(second.st.scenarios)
    expect(second.got.evidence).toBe(second.st.evidence)
    expect(() => check(again)).not.toThrow()
    // what was left out is not in that file
    const raw = JSON.parse(again)
    expect('no-such-function' in existing(raw).state.function_scores).toBe(false)
    expect('no-such-metric' in existing(raw).state.metric_scores).toBe(false)
    expect(alternative(raw).state).toEqual({ metric_scores: {}, function_scores: {} })
    expect(Object.keys(raw.toolData.evidence)).toEqual(held.slice(1))
  })

  describe('the score card\'s Clear', () => {
    const rail = (ws: any): string => outputHtml(ws.rail())

    it('takes a score back: the function has no entry again, and the count, the index and the work to save are as before', () => {
      const { ws, d } = sheet(textOf(MAIN))
      ws.input('staf_scenario_evt', { action: 'select', id: 'existing' })
      const blank = FN_IDS.find((id) => !(id in ws.functionScores))!
      const before = { scores: JSON.stringify(ws.functionScores), rail: rail(ws), work: ws.workFingerprint(d) }
      expect(before.rail).toContain('19 / 20 functions scored')
      expect(ws.input('fnscore_set', { fid: blank, score: 11 })).toBe(true)
      expect(ws.functionScores[blank]).toEqual({ score: 11 })
      expect(rail(ws)).toContain('20 / 20 functions scored')
      expect(ws.workFingerprint(d)).not.toBe(before.work)
      expect(ws.input('fnscore_clear', { fid: blank })).toBe(true)
      expect(blank in ws.functionScores).toBe(false)
      expect(JSON.stringify(ws.functionScores)).toBe(before.scores)
      expect(rail(ws)).toBe(before.rail)
      expect(ws.workFingerprint(d)).toBe(before.work)
    })

    it('keeps the function\'s note, and does nothing for a function that has no entry', () => {
      const { ws } = sheet(textOf(MAIN))
      ws.input('staf_scenario_evt', { action: 'select', id: 'existing' })
      const fid = FN_IDS[0]
      ws.input('fn_note_set', { fid, note: 'Armored on the left bank.' })
      const score = ws.functionScores[fid].score
      expect(typeof score).toBe('number')
      ws.input('fnscore_clear', { fid })
      expect(ws.functionScores[fid]).toEqual({ note: 'Armored on the left bank.' })
      expect(rail(ws)).toContain('18 / 20 functions scored')
      const now = JSON.stringify(ws.functionScores)
      ws.input('fnscore_clear', { fid: 'no-such-function' })
      ws.input('fnscore_clear', {})
      expect(JSON.stringify(ws.functionScores)).toBe(now)
      // scored again, it is as it was, note and all
      ws.input('fnscore_set', { fid, score })
      expect(ws.functionScores[fid]).toEqual({ note: 'Armored on the left bank.', score })
    })

    it('leaves no entry behind for a note that was typed and taken out again', () => {
      const { ws, d } = sheet(textOf(MAIN))
      ws.input('staf_scenario_evt', { action: 'select', id: 'existing' })
      const blank = FN_IDS.find((id) => !(id in ws.functionScores))!
      const before = { scores: JSON.stringify(ws.functionScores), work: ws.workFingerprint(d) }
      ws.input('fnscore_set', { fid: blank, score: 4 })
      ws.input('fn_note_set', { fid: blank, note: 'Bank ' })
      ws.input('fn_note_set', { fid: blank, note: '' })
      // a note taken out again is no note
      expect(ws.functionScores[blank]).toEqual({ score: 4 })
      ws.input('fnscore_clear', { fid: blank })
      expect(blank in ws.functionScores).toBe(false)
      expect(JSON.stringify(ws.functionScores)).toBe(before.scores)
      expect(ws.workFingerprint(d)).toBe(before.work)
      // a record as an earlier build saved it, its note emptied and kept: Clear leaves nothing of it
      ws.functionScores = { ...ws.functionScores, [blank]: { score: 4, note: '' } }
      ws.input('fnscore_clear', { fid: blank })
      expect(blank in ws.functionScores).toBe(false)
      expect(ws.workFingerprint(d)).toBe(before.work)
      // a note alone, typed and taken out: no record is left for the function, or for a metric
      ws.input('fn_note_set', { fid: blank, note: 'Bank ' })
      expect(ws.functionScores[blank]).toEqual({ note: 'Bank ' })
      ws.input('fn_note_set', { fid: blank, note: '' })
      expect(blank in ws.functionScores).toBe(false)
      const unrated = [...METRICS_BY_ID.keys()].find((id) => !(id in ws.metricScores))!
      ws.input('metric_note_set', { mid: unrated, note: 'Seen from the bridge.' })
      expect(ws.metricScores[unrated]).toEqual({ note: 'Seen from the bridge.' })
      ws.input('metric_note_set', { mid: unrated, note: '' })
      expect(unrated in ws.metricScores).toBe(false)
      expect(ws.workFingerprint(d)).toBe(before.work)
    })

    it('leaves the page with nothing to ask once the work is what was saved, however it came to be', () => {
      const { ws, d } = sheet(textOf(MAIN))
      ws.input('staf_scenario_evt', { action: 'select', id: 'existing' })
      const saved = ws.workFingerprint(d)
      // a score taken back and given again (the entry is then the last of the list, where it was not)
      const fid = FN_IDS.find((id) => ws.functionScores[id]?.score !== undefined && ws.functionScores[id]?.score !== null)!
      const score = ws.functionScores[fid].score
      ws.input('fnscore_clear', { fid })
      expect(ws.workFingerprint(d)).not.toBe(saved)
      ws.input('fnscore_set', { fid, score })
      expect(Object.keys(ws.functionScores).pop()).toBe(fid)
      expect(ws.workFingerprint(d)).toBe(saved)
      // what a file can hold in place of no entry at all: an empty note, an empty record (an older file's
      // Not Applicable mark leaves one), a rating taken back, a list of no photos
      const blank = FN_IDS.find((id) => !(id in ws.functionScores))!
      const unrated = [...METRICS_BY_ID.keys()].find((id) => !(id in ws.metricScores))!
      for (const rec of [{ note: '' }, {}, { score: null }]) {
        ws.functionScores = { ...ws.functionScores, [blank]: rec }
        expect(ws.workFingerprint(d), JSON.stringify(rec)).toBe(saved)
      }
      for (const rec of [{ likert: null }, { note: '', photos: [] }, {}]) {
        ws.metricScores = { ...ws.metricScores, [unrated]: rec }
        expect(ws.workFingerprint(d), JSON.stringify(rec)).toBe(saved)
      }
      // a score of zero is a score, and every real entry is told
      for (const rec of [{ score: 0 }, { note: 'x' }]) {
        ws.functionScores = { ...ws.functionScores, [blank]: rec }
        expect(ws.workFingerprint(d), JSON.stringify(rec)).not.toBe(saved)
      }
      ws.functionScores = { ...ws.functionScores, [blank]: {} }
      for (const rec of [{ likert: 'Agree' }, { note: 'x' }, { photos: [{ id: 'p1', uri: IMG }] }]) {
        ws.metricScores = { ...ws.metricScores, [unrated]: rec }
        expect(ws.workFingerprint(d), JSON.stringify(rec)).not.toBe(saved)
      }
      // a photo is told by its id and its size, whatever its image holds: one more, one fewer and another
      // are each told, and the images are not read through
      const one = ws.workFingerprint(d)
      ws.metricScores = { ...ws.metricScores, [unrated]: { photos: [{ id: 'p1', uri: IMG }, { id: 'p2', uri: IMG }] } }
      expect(ws.workFingerprint(d)).not.toBe(one)
      ws.metricScores = { ...ws.metricScores, [unrated]: { photos: [{ id: 'p2', uri: IMG }] } }
      expect(ws.workFingerprint(d)).not.toBe(one)
      ws.metricScores = { ...ws.metricScores, [unrated]: { photos: [{ id: 'p1', uri: IMG + 'AAAA' }] } }
      expect(ws.workFingerprint(d)).not.toBe(one)
      const big = { id: 'p1', uri: 'data:image/jpeg;base64,' + 'A'.repeat(6_000_000) }
      ws.metricScores = { ...ws.metricScores, [unrated]: { photos: [big, { ...big, id: 'p2' }, { ...big, id: 'p3' }] } }
      const t0 = performance.now()
      for (let i = 0; i < 20; i++) ws.workFingerprint(d)
      expect(performance.now() - t0).toBeLessThan(1500)
    })

    it('counts what the cross-section tool attached as work to save, and never the evidence the page pulls by itself', () => {
      const { ws, d } = sheet(textOf(MAIN))
      const saved = ws.workFingerprint(d)
      const [mid, other] = Object.keys(ws.evidence)
      // evidence the page pulled: pulled again with another value, or gone, the work is the same
      ws.evidence = { ...ws.evidence, [mid]: { ...ws.evidence[mid], value_text: 'pulled again' } }
      expect(ws.workFingerprint(d)).toBe(saved)
      const { [mid]: _one, [other]: _two, ...rest } = ws.evidence
      ws.evidence = rest
      expect(ws.workFingerprint(d)).toBe(saved)
      // a result the assessor attached from the cross-section tool is work, told by its metric and by what it says
      const attached = (metric: string, text: string): Obj => ({ metric_id: metric, value_text: text, source: XS_MANNING_SOURCE })
      ws.evidence = { ...rest, [mid]: attached(mid, 'modeled max depth 1.2 ft') }
      const one = ws.workFingerprint(d)
      expect(one).not.toBe(saved)
      ws.evidence = { ...rest, [mid]: attached(mid, 'modeled max depth 1.4 ft') }
      expect(ws.workFingerprint(d)).not.toBe(one)
      ws.evidence = { ...rest, [other]: attached(other, 'modeled max depth 1.2 ft') }
      expect(ws.workFingerprint(d)).not.toBe(one)
      // the same results are the same work whatever order they are held in
      ws.evidence = { ...rest, [mid]: attached(mid, 'a'), [other]: attached(other, 'b') }
      const two = ws.workFingerprint(d)
      ws.evidence = { [other]: attached(other, 'b'), ...rest, [mid]: attached(mid, 'a') }
      expect(ws.workFingerprint(d)).toBe(two)
      // taken away again, the work is what was saved
      ws.evidence = rest
      expect(ws.workFingerprint(d)).toBe(saved)
      // and on a page that holds a site and no entry at all, they are work just the same
      const bare = sheet(changed((raw) => {
        for (const s of raw.scenarios.items) s.state = { metric_scores: {}, function_scores: {} }
        raw.scenarios.items = raw.scenarios.items.slice(0, 1)
        raw.scenarios.active = raw.scenarios.items[0].id
      }))
      expect(bare.ws.hasEntries()).toBe(false)
      const empty = bare.ws.workFingerprint(bare.d)
      bare.ws.evidence = { ...bare.ws.evidence, [mid]: attached(mid, 'modeled max depth 1.2 ft') }
      expect(bare.ws.workFingerprint(bare.d)).not.toBe(empty)
    })

    it('is in the head line of every function\'s card, hidden while there is no score with its place kept', () => {
      for (const fid of FN_IDS) {
        const f = FN_BY_ID.get(fid)!
        const button = `<button type="button" data-fid="${f.id}" title="Take this score back, so that the function has no score" aria-label="Clear the score of ${f.name}" `
          + 'class="sfari-fscore-clear">Clear score</button>'
        const scored = outputHtml(scoreCard(f, f.id, { score: 7 }, null))
        const unset = outputHtml(scoreCard(f, f.id, {}, null))
        for (const html of [scored, unset]) {
          expect(html.split(button).length, fid).toBe(2)
          // in the head line, before the function's statement: the slider's row is as it was
          expect(html.indexOf(button), fid).toBeGreaterThan(html.indexOf('class="sfari-fscore-head"'))
          expect(html.indexOf(button), fid).toBeLessThan(html.indexOf('class="sfari-fn-statement"'))
          expect(/class="sfari-fscore-row">\s*<input[^>]*class="sfari-fscore"[^>]*>\s*<span class="sfari-fscore-num">[^<]*<\/span>\s*<span[^>]*class="sfari-fscore-band"[^>]*>[^<]*<\/span>\s*<\/div>/.test(html), fid).toBe(true)
        }
        expect(scored, fid).toContain('class="sfari-scorecard"')
        expect(unset, fid).toContain('class="sfari-scorecard unset"')
      }
      // the stylesheet hides it on a card with no score, and keeps its place
      const css = readFileSync(fileURLToPath(new URL('../page/css/sfari/styles.css', import.meta.url)), 'utf8')
      expect(css).toContain('.sfari-scorecard.unset .sfari-fscore-clear { visibility: hidden; }')
      expect(/\.sfari-fscore-clear \{ margin-left: auto;/.test(css)).toBe(true)
      // and the page script gives the slider the keyboard only when Clear was pressed from the keyboard
      const js = readFileSync(fileURLToPath(new URL('../page/js/sfari/field-review.js', import.meta.url)), 'utf8')
      expect(js).toContain('byKeys = clr.matches(":focus-visible")')
      expect(js).toContain('if (csl && byKeys) csl.focus(); else clr.blur();')
      // and Clear forgets what the worksheet had of the slider, so that the same score given again is sent
      expect(js).toContain('if (csl) { csl.value = 8; csl._sent = ""; }')
    })

    it('scores an unscored slider by a press only on its handle, where it rests', () => {
      // (the page script's own rule, run here on a slider that is a stand-in: 300 px wide, from 0 to 15)
      const js = readFileSync(fileURLToPath(new URL('../page/js/sfari/field-review.js', import.meta.url)), 'utf8')
      const src = /function onHandle\(sl, x\) \{[\s\S]*?\n  \}/.exec(js)?.[0]
      expect(src).toBeTruthy()
      const onHandle = new Function(`${src}; return onHandle`)() as (sl: unknown, x: unknown) => boolean
      const slider = (value: string) => ({ min: '0', max: '15', value, getBoundingClientRect: () => ({ left: 100, width: 300 }) })
      // at 8 of 15 the middle of the 16 px handle is 108 + 284 * 8 / 15 = 259.5 px along the page
      expect([259, 250, 270, 244, 275].map((x) => onHandle(slider('8'), x))).toEqual([true, true, true, true, true])
      // a tap elsewhere on the track scores nothing by this rule (where a tap moves the handle, the browser reports the score there)
      expect([100, 180, 240, 280, 330, 400].map((x) => onHandle(slider('8'), x))).toEqual([false, false, false, false, false, false])
      // the ends of the track: the handle stops half its width short of each
      expect([onHandle(slider('0'), 108), onHandle(slider('0'), 124), onHandle(slider('0'), 130)]).toEqual([true, true, false])
      expect([onHandle(slider('15'), 392), onHandle(slider('15'), 376), onHandle(slider('15'), 370)]).toEqual([true, true, false])
      // a wide slider (812 px, as on a wide window): a press beside the handle that the browser rounds to
      // the score it rests at moves nothing, so it counts as on the handle (half a score's width, 26.5 px)
      const wide = (value: string) => ({ min: '0', max: '15', value, getBoundingClientRect: () => ({ left: 100, width: 812 }) })
      // (the handle's middle at 8 of 15: 108 + 796 * 8 / 15 = 532.5)
      expect([532, 515, 550, 507, 558, 506.5, 559].map((x) => onHandle(wide('8'), x))).toEqual([true, true, true, true, true, true, true])
      expect([505, 560, 480, 590].map((x) => onHandle(wide('8'), x))).toEqual([false, false, false, false])
      // no place for the press, or a slider with no value: nothing
      expect([onHandle(slider('8'), undefined), onHandle(slider(''), 259)]).toEqual([false, false])
      // and the rule is the one the end of a press asks
      expect(js).toContain('if (card && card.classList.contains("unset") && onHandle(sl, e.clientX)) showScore(sl, card);')
    })
  })

  describe('the count of scored functions', () => {
    const scoresOf = (fs: Obj) => scoreAssessment(Object.fromEntries(Object.entries(fs).map(([k, v]: [string, any]) => [k, v.score ?? null])))

    it('takes in SFARI\'s own functions and no other entry, so a partly scored scenario never reads as complete', () => {
      const fs: Obj = Object.fromEntries(FN_IDS.slice(0, 2).map((id) => [id, { score: 9 }]))
      for (let k = 0; k < 18; k++) fs[`no-such-function-${k}`] = { score: 10 }
      const html = outputHtml(rollupRail(scoresOf(fs), fs))
      expect(html).toContain('2 / 20 functions scored')
      expect(html).toContain('class="sfari-btn sfari-rollup-report"')
      // twenty of SFARI's own, and it is complete
      const all: Obj = Object.fromEntries(FN_IDS.map((id) => [id, { score: 9 }]))
      const whole = outputHtml(rollupRail(scoresOf(all), all))
      expect(whole).toContain('20 / 20 functions scored')
      expect(whole).toContain('class="sfari-btn sfari-rollup-report primary"')
    })

    it('opens no report for a scenario whose only score is under a name SFARI does not have', () => {
      const ws = new SfariWorksheet(host(null), true)
      ws.functionScores = { 'no-such-function': { score: 12 } }
      expect(ws.anyScored()).toBe(false)
      ws.functionScores = { [FN_IDS[4]]: { score: 0 } }
      expect(ws.anyScored()).toBe(true)
    })
  })
})
