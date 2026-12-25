// SFARI's Open with a real site under it (app/tool.ts openSfari): the real Tool method with the real
// Basin, Identify, worksheet, guard and Leaflet's own layers, over a stand-in map and page
// (sfari-page-harness.ts), on a real saved assessment.
//
// sfari-open-page.test.ts holds Open's wiring with a site that never refuses. This holds what a site can
// do to it: a file whose site SFARI cannot read, or the map cannot draw, is refused before the page
// changes, with the reason in a dialog that stays up; and should a file still stop while it is put on
// the page, the assessment that was on the page is put back as it was, unsaved work included.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ state: { current: null as any, log: [] as string[], sent: [] as [string, any][] } }))

vi.mock('../src/shared/modal', async () => {
  const { outputHtml } = await import('../src/app/htm')
  // (what a person reads: the dialog's own script is not part of it)
  const text = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return {
    showModal(tag: any) {
      const html = outputHtml(tag)
      const listeners: { type: string, fn: () => void }[] = []
      const el: any = { html, text: text(html), title: text(/<h4 class="modal-title">([\s\S]*?)<\/h4>/.exec(html)?.[1] ?? ''), isConnected: true,
        addEventListener(type: string, fn: () => void) { listeners.push({ type, fn }) },
        close() {
          page.state.current = null
          for (const l of listeners.splice(0)) if (l.type === 'hidden.bs.modal') l.fn()
        } }
      page.state.current = el
      page.state.log.push(`dialog: ${el.title} :: ${el.text}`)
      return el
    },
    removeModal() { page.state.current?.close() },
    whenModalClosed(fn: () => void) { fn() },
  }
})
vi.mock('../src/app/notify', () => ({
  notify(text: string, opts: any = {}) { page.state.log.push(`notice (${opts.type ?? 'message'}): ${text}`); return 'n' },
  removeNotification() {},
}))
vi.mock('../src/app/warm', () => ({ warmFiles() {}, WARM: {} }))
vi.mock('../src/app/shim', () => ({
  send(type: string, message: unknown) { page.state.sent.push([type, message]); return true },
  install() {}, onInput() {}, connect() {},
}))

import { changedText, holds, makePage, makeTool, type Obj, SAVED } from './sfari-page-harness'

let mods: any
const NOT_OPENED = 'Nothing was opened, and the file itself is unchanged.'
const unsaved = (): boolean | null => {
  const told = page.state.sent.filter(([type]) => type === 'staf-unsaved')
  return told.length ? told[told.length - 1][1].dirty : null
}

beforeAll(async () => {
  const p = makePage(() => page.state.current?.html ?? '')
  vi.stubGlobal('document', p.doc)
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('screen', { deviceXDPI: 96, logicalXDPI: 96 })
  // the page's own files (the calculator's template) are read from page/; everything else is out of reach
  vi.stubGlobal('fetch', async (input: unknown) => {
    const url = String(input)
    if (url.startsWith('forms/')) {
      const bytes = readFileSync(fileURLToPath(new URL('../page/' + decodeURIComponent(url), import.meta.url)))
      return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
    }
    return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) }
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const [{ Tool }, { Identify }, { Basin }, { UnsavedGuard }, leaflet] = await Promise.all([import('../src/app/tool'), import('../src/app/identify'),
    import('../src/app/basin'), import('../src/session/guard'), import('leaflet')])
  mods = { Tool, Identify, Basin, UnsavedGuard, L: (leaflet as any).default ?? leaflet }
}, 300_000)
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const changed = (change: (raw: any) => void) => changedText(SAVED, change)
/** The site of the saved file routed to a reach downstream, as a small stream's is. */
const routed = (raw: any, more: (a: any) => void = () => {}) => {
  const a = raw.delineation.siteAnchor
  a.anchorKind = 'hrSurrogate'
  a.clickedStream = { network: 'nhdplus-hr', nhdplusId: 10000900015471, snapLat: 43.68913, snapLon: -72.255669, snapDistFt: 3.0, gnisName: 'Mink Brook' }
  a.routing = { routedDistanceFt: 199.0, daRatio: 1.06 }
  more(a)
  raw.delineation.ctx_inputs.siteAnchor = JSON.parse(JSON.stringify(a))
}

/** Open as the header's Open runs it: what Open throws is said as the page says it. */
async function open(t: any, text: string): Promise<void> {
  try {
    await t.openSfari(text)
  } catch (err) {
    t.sayNotOpened(err)
  }
  t.guard.check()
}

interface Over { t: any, map: Obj, before: string, parts: Obj, log: string[] }
/** The saved file opened, one score changed so that there is unsaved work, and the worksheet on its
 * third function; then ``text`` opened over it. */
async function over(text: string, prepare: (made: { t: any, map: Obj }) => void = () => {}): Promise<Over> {
  const made = makeTool(mods)
  const { t, map } = made
  Object.assign(page.state, { current: null, log: [], sent: [] })
  await open(t, SAVED)
  t.sfari.input('fnscore_set', { fid: 'catchment-hydrology', score: 2 })
  t.sfari.input('nav_jump', { i: 2 })
  t.guard.check()
  expect(unsaved()).toBe(true)
  const before = holds(t)
  expect(before).toMatch(/^review \| Mink Brook \| 3 scenario\(s\), shown Reconnected reach, function 3, /)
  const parts = { delin: t.basin.delin, scenarios: t.sfari.scenarios, evidence: t.sfari.evidence, scores: t.sfari.functionScores }
  page.state.log = []
  prepare(made)
  await open(t, text)
  return { t, map, before, parts, log: page.state.log }
}
/** The page is the very page it was: the same objects, the same step, the same unsaved work. */
const untouched = (o: Over): void => {
  expect(holds(o.t)).toBe(o.before)
  expect(o.t.basin.delin).toBe(o.parts.delin)
  expect(o.t.sfari.scenarios).toBe(o.parts.scenarios)
  expect(o.t.sfari.evidence).toBe(o.parts.evidence)
  expect(o.t.sfari.functionScores).toBe(o.parts.scores)
  expect(unsaved()).toBe(true)
}

describe("SFARI's Open with a real site", () => {
  it('opens the file SFARI saved with nothing said, over itself too', async () => {
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    await open(t, SAVED)
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect(holds(t)).toMatch(/^review \| Mink Brook \| 3 scenario\(s\), shown Reconnected reach, function 1, 17 scored, 64 metric entries, 22 evidence records$/)
    expect(t.identify.ready()).toBe(true)
    expect(unsaved()).toBe(false)
    page.state.log = []
    await open(t, SAVED)
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    // a site routed to a reach downstream, with its dashed route
    page.state.log = []
    await open(t, changed((raw) => routed(raw)))
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect(t.identify.route).toBe(true)
  })

  const unreadable: [string, (raw: any) => void, string][] = [
    ["the point's latitude is no number (NaN)", (raw) => { raw.delineation.delineation.snapped_lat = '@@NaN@@' }, 'its point is not two numbers'],
    ["the point's longitude is no number (Infinity)", (raw) => { raw.delineation.delineation.snapped_lon = '@@Infinity@@' }, 'its point is not two numbers'],
    ['the reach length is no number (NaN)', (raw) => { raw.delineation.delineation.reach_length_ft = '@@NaN@@' }, 'its reach length is not a number'],
    ['the point has a latitude and no longitude', (raw) => { delete raw.delineation.delineation.snapped_lon }, 'its point is not two numbers'],
    ["the point's longitude is empty", (raw) => { raw.delineation.delineation.snapped_lon = null }, 'its point is not two numbers'],
    ["the point's latitude is text", (raw) => { raw.delineation.delineation.snapped_lat = '43.68913' }, 'its point is not two numbers'],
    ['the drainage area is text', (raw) => { raw.delineation.delineation.drainage_area_sqkm = '37.9' }, 'its drainage area is not a number'],
    ['the reach length is an object', (raw) => { raw.delineation.delineation.reach_length_ft = { ft: 1000 } }, 'its reach length is not a number'],
    ["the stream's name is a number", (raw) => { raw.delineation.delineation.gnis_name = 5 }, "its stream's name is not text"],
    ['the NHDPlus id is an object', (raw) => { raw.delineation.delineation.nhdplus_id = { id: 1 } }, 'its NHDPlus id is not a number or text'],
    ["the engine's version is an object", (raw) => { raw.delineation.siteEngine.engineVersion = { v: 1 } }, "the site engine's record of it is not text where text goes"],
    ["the ecoregion's code is a list", (raw) => { raw.delineation.siteEngine.site.ecoregionL3.code = ['58'] }, 'its ecoregion is not a code and a name'],
    ['a routed site whose reach has a latitude and no longitude', (raw) => routed(raw, (a) => { delete a.scoredReach.snapLon }), 'a point of its StreamCat reach is not two numbers'],
    ['a routed site whose clicked point is text', (raw) => routed(raw, (a) => { a.clickedStream.snapLat = 'north' }), 'a point of its StreamCat reach is not two numbers'],
    ['a routed site whose route is told in words', (raw) => routed(raw, (a) => { a.routing.daRatio = 'about one' }), 'the route to its StreamCat reach is not in numbers'],
    ["the reach's name is an object that cannot be written as text", (raw) => { raw.delineation.siteAnchor.scoredReach.gnisName = { toString: 1 } }, 'it holds a name no tool writes'],
    ["the reach's COMID is an object that cannot be read as a number", (raw) => { raw.delineation.siteAnchor.scoredReach.comid = { valueOf: 1 } }, 'it holds a name no tool writes'],
    ["the engine's reason is such an object", (raw) => { raw.delineation.siteEngine.status = 'failed'; raw.delineation.siteEngine.reason = { toString: 1 } }, 'it holds a name no tool writes'],
  ]
  for (const [what, change, why] of unreadable) {
    it(`refuses a site it cannot read before the page changes, and the reason stays up: ${what}`, async () => {
      const o = await over(changed(change))
      expect(o.log).toEqual([`dialog: File not opened :: File not opened The file's site cannot be read: ${why}. ${NOT_OPENED} OK`])
      untouched(o)
    })
  }

  it('opens a file that holds a number that is no number where SFARI reads none, and Save writes it as it was', async () => {
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    await open(t, changed((raw) => { raw.delineation.siteEngine.site.sinuosity = '@@NaN@@' }))
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect(holds(t)).toMatch(/^review \| Mink Brook \| 3 scenario/)
    expect(Number.isNaN(t.basin.delin.siteEngine.site.sinuosity)).toBe(true)
    expect(t.sfari.saveText(t.basin.delin)).toContain('"sinuosity":NaN')
  })

  it('refuses a site the map cannot draw, its outline or its pick, with the page as it was', async () => {
    const NOT_DRAWN = `dialog: File not opened :: File not opened The file's site cannot be drawn on the map. ${NOT_OPENED} OK`
    // an outline Leaflet cannot make a layer of
    const outline = await over(changed((raw) => { raw.delineation.watershed_geojson.features[0].geometry.coordinates = 'a line' }))
    expect(outline.log).toEqual([NOT_DRAWN])
    untouched(outline)
    // the pick: whatever its check finds, Open asks it before the page changes
    const spy = vi.spyOn(mods.Identify, 'drawable')
    const pick = await over(SAVED.replace('Mink Brook', 'Other Brook'), () => { spy.mockClear(); spy.mockReturnValueOnce(false) })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0][0]).toBe('sfari')
    expect(spy.mock.calls[0][3]).toEqual([43.68913, -72.255669])
    expect(pick.log).toEqual([NOT_DRAWN])
    untouched(pick)
    spy.mockRestore()
  })

  it("says in the page's own words that a file cannot be read, where the reader stops on it", async () => {
    // an older file (Existing Conditions' entries at the top) whose other scenario has a name that
    // cannot be written as text: the reader stops in the engine's words, which stay in the console
    const raw = JSON.parse(SAVED)
    const ex = raw.scenarios.items[0].state
    const older: Obj = { schemaVersion: 1, delineation: raw.delineation, evidence: raw.toolData.evidence, cross_section: null, metric_scores: ex.metric_scores,
      function_scores: ex.function_scores, scenarios: JSON.parse(JSON.stringify(raw.scenarios)) }
    older.scenarios.items = older.scenarios.items.filter((s: Obj) => s.id !== 'existing')
    // (as SFARI wrote such a file, it opens)
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    await open(t, JSON.stringify(older))
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    older.scenarios.items[0].name = { toString: 1 }
    const o = await over(JSON.stringify(older))
    expect(o.log).toEqual([`dialog: File not opened :: File not opened The file cannot be read as a SFARI assessment. ${NOT_OPENED} OK`])
    untouched(o)
  })

  it('refuses a file that is no assessment at all, which it took as an empty one in place of what was open', async () => {
    const NOT_ONE = `dialog: File not opened :: File not opened This is not a SFARI assessment file. ${NOT_OPENED} OK`
    // (the last two: the library's EASI project file holds "evidence", and a DEEP test record a site)
    for (const text of ['{}', '{"hello": 1}', '{"type":"FeatureCollection","features":[]}', '{"schemaVersion":"1.2","assessmentId":"x","metricsByFunction":{}}',
      '{"schemaVersion":2,"project":{"name":"x"},"evidence":[]}', JSON.stringify({ case: 12, delineation: JSON.parse(SAVED).delineation })]) {
      const o = await over(text)
      expect(o.log, text.slice(0, 60)).toEqual([NOT_ONE])
      untouched(o)
    }
    // an older SFARI file with nothing in it is still one: it opens, as an empty page
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    await open(t, '{"schemaVersion": 1, "method": "SFARI", "delineation": {}, "metric_scores": {}, "function_scores": {}, "evidence": {}, "cross_section": null}')
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
  })

  it('refuses a point that is two numbers and no place on the map', async () => {
    const cases: [(raw: any) => void, string][] = [
      [(raw) => { raw.delineation.delineation.snapped_lon = 1e305 }, 'its point is not a place on the map'],
      [(raw) => { raw.delineation.delineation.snapped_lat = 91 }, 'its point is not a place on the map'],
      [(raw) => routed(raw, (a) => { a.scoredReach.snapLon = -181 }), 'a point of its StreamCat reach is not a place on the map'],
    ]
    for (const [change, why] of cases) {
      const o = await over(changed(change))
      expect(o.log).toEqual([`dialog: File not opened :: File not opened The file's site cannot be read: ${why}. ${NOT_OPENED} OK`])
      untouched(o)
    }
  })

  /** A file from before the reach was saved with the site: no reach, so Open finds it again from the point. */
  const older = (more: (raw: any) => void = () => {}) => changed((raw) => {
    const d = raw.delineation
    delete d.siteAnchor
    delete d.ctx_inputs.siteAnchor
    delete d.ctx_inputs.comid
    d.delineation.comid = null
    more(raw)
  })
  const LINE = { id: 10000900015471, name: 'Mink Brook', parts: [[[-72.2560, 43.6890], [-72.2553, 43.6893]]], region: { vpu: '0108' }, row: 0 }
  const ticks = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)) }
  const lookupLine = (): string => String((document.getElementById('sfari-streamcat_lookup_status_ws') as any)?.innerHTML ?? '(not on the page)')

  it("keeps the site when the worksheet's Retry runs the lookup again, and its line follows the lookup", async () => {
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    // the stream lines answer and the StreamCat reaches do not: the lookup fails
    t.nets.hr.inBox = async () => [LINE]
    t.nets.v2.inBox = async () => { throw new Error('Failed to fetch') }
    await open(t, older())
    await ticks()
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect(t.step).toBe('review')
    // the worksheet's own line says what the lookup came to, with its Retry, and no step was changed for it
    expect(lookupLine()).toContain('Could not reach the StreamCat routing service. Retry the lookup to continue.')
    expect(lookupLine()).toContain('id="sfari-retry_streamcat_ws"')
    t.sfari.input('fnscore_set', { fid: 'catchment-hydrology', score: 3 })
    const site = t.basin.delin
    for (const retry of ['retry_streamcat_ws', 'retry_streamcat']) {
      t.input(retry, 1)
      await ticks()
      // the site is the site it was: the worksheet under it still has one, and so has the file Save writes
      expect(t.basin.delin, retry).toBe(site)
      expect(t.step, retry).toBe('review')
    }
    const built = await t.saveText()
    const raw = JSON.parse(built.data)
    expect(raw.delineation.delineation.gnis_name).toBe('Mink Brook')
    expect(raw.scenarios.items.find((s: Obj) => s.id === raw.scenarios.active).state.function_scores['catchment-hydrology'].score).toBe(3)
    // while the lookup runs again the line says so, and offers no Retry: it follows the lookup
    t.nets.v2.inBox = () => new Promise(() => {})
    t.input('retry_streamcat_ws', 1)
    await ticks()
    expect(lookupLine()).toContain('Finding the nearest StreamCat reach')
    expect(lookupLine()).not.toContain('sfari-retry_streamcat_ws')
    expect(t.basin.delin).toBe(site)
    // and SFARI opens what it wrote (on a page of its own: the two would share this one's)
    const again = makeTool(mods).t
    page.state.log = []
    await open(again, built.data)
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect(holds(again)).toMatch(/^review \| Mink Brook \| 3 scenario/)
  })

  it('does not send the assessor to choose a stream again from the worksheet, and Retry finds the stream again from the same point', async () => {
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    // an older file, opened where the stream lines do not answer: the stream at the saved point is not found
    t.nets.hr.inBox = async () => { throw new Error('Failed to fetch') }
    await open(t, older())
    await ticks()
    expect(t.step).toBe('review')
    expect([t.identify.snapped, t.identify.busy()]).toEqual([null, false])
    // the Identify pane's own line says to choose the stream again: on the worksheet that would clear the
    // site and every entry with nothing asked
    expect(t.identify.lookupStatus()).toContain('Could not locate the selected stream. Choose the stream again.')
    expect(lookupLine()).toContain("The stream at this site's point could not be found again, so its StreamCat reach is not known. Retry the lookup when the connection is back.")
    expect(lookupLine()).not.toMatch(/[Cc]hoose/)
    expect(lookupLine()).toContain('id="sfari-retry_streamcat_ws"')
    const site = t.basin.delin
    t.sfari.input('fnscore_set', { fid: 'catchment-hydrology', score: 3 })
    // the lines answer again, the reaches still do not: Retry finds the stream from the saved point, and
    // the lookup then says what it came to
    t.nets.hr.inBox = async () => [LINE]
    t.nets.v2.inBox = async () => { throw new Error('Failed to fetch') }
    t.input('retry_streamcat_ws', 1)
    await ticks()
    expect(t.identify.snapped).not.toBe(null)
    expect(lookupLine()).toContain('Could not reach the StreamCat routing service. Retry the lookup to continue.')
    expect(t.basin.delin).toBe(site)
    expect(t.sfari.functionScores['catchment-hydrology'].score).toBe(3)
    // no stream at the saved point at all: said for the site, with no advice that costs the work
    const far = makeTool(mods).t
    far.nets.hr.inBox = async () => []
    await open(far, older())
    await ticks()
    expect(lookupLine()).toContain("No stream was found at this site's point, so its StreamCat reach is not known.")
    expect(lookupLine()).not.toMatch(/[Cc]hoose/)
    expect(lookupLine()).toContain('id="sfari-retry_streamcat_ws"')
  })

  it('says in the dialog that a file is not text, where it cannot be read at all', async () => {
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    await open(t, SAVED)
    const before = holds(t)
    page.state.log = []
    // (a workbook picked by mistake, or the assessment saved again in another encoding: bytes that are no UTF-8)
    const file = { name: 'sfari-assessment.xlsx', arrayBuffer: async () => new Uint8Array([0xff, 0xfe, 0x7b, 0x00]).buffer }
    await t.openFile({ value: '', closest: () => null }, file)
    expect(page.state.log).toEqual([`dialog: File not opened :: File not opened The file cannot be read: it is not saved as text the way STAF assessment files are. ${NOT_OPENED} OK`])
    expect(holds(t)).toBe(before)
  })

  it("puts back the pin where it stood, and finds the saved site's reach again when its lookup had still to end", async () => {
    // the pin: put back where it stood on the page, which need not be the saved point
    const o = await over(SAVED.replace('Mink Brook', 'Other Brook'), ({ t, map }) => {
      expect(t.identify.pinAt()).toEqual([43.68913, -72.255669])
      t.identify.marker.setLatLng([43.7, -72.3])
      map.refuse = 1
    })
    expect(o.log).toEqual([`dialog: File not opened :: File not opened SFARI cannot show part of this file. ${NOT_OPENED} OK`])
    expect(o.t.identify.pinAt()).toEqual([43.7, -72.3])
    // an older file whose point was still being found (the stream lines never answer) when the next Open
    // stops: the page holds no point of its own yet, and the lookup runs again from the saved site's
    const { t, map } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    t.nets.hr.inBox = () => new Promise(() => {})
    await open(t, older())
    await ticks()
    expect([t.identify.snapped, t.identify.busy()]).toEqual([null, true])
    page.state.log = []
    map.refuse = 1
    await open(t, SAVED.replace('Mink Brook', 'Other Brook'))
    await ticks()
    expect(page.state.log).toEqual([`dialog: File not opened :: File not opened SFARI cannot show part of this file. ${NOT_OPENED} OK`])
    expect(holds(t)).toMatch(/^review \| Mink Brook \| 3 scenario/)
    // (before: the pick was put back with no point, and nothing ran)
    expect(t.identify.busy()).toBe(true)
    expect(t.identify.lookupStatus()).toContain('Finding the selected stream')
  })

  it('puts back scenarios named and described on a page with no site', async () => {
    const { t, map } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    const ws = await t.loadSfari()
    ws.scenarios.describe('existing', 'Before the culvert is replaced.')
    ws.scenarios.add('Culvert replaced', 'A plan.', { state: { metric_scores: {}, function_scores: {} } })
    t.guard.check()
    expect(unsaved()).toBe(true)
    map.refuse = 1
    await open(t, SAVED)
    expect(page.state.log).toEqual([`dialog: File not opened :: File not opened SFARI cannot show part of this file. ${NOT_OPENED} OK`])
    expect(t.basin.delin).toBe(null)
    expect(t.step).toBe('identify')
    expect(t.sfari.scenarios.items.map((s: Obj) => [s.name, s.description])).toEqual([['Existing Conditions', 'Before the culvert is replaced.'], ['Culvert replaced', 'A plan.']])
    expect(unsaved()).toBe(true)
  })

  it('refuses a file of entries and no site, which it could not show', async () => {
    const o = await over(changed((raw) => { raw.delineation = {} }))
    expect(o.log).toEqual([`dialog: File not opened :: File not opened The file holds entries and no site to show them for. ${NOT_OPENED} OK`])
    untouched(o)
    // with nothing entered, a file with no site is an empty page: it opens
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    await open(t, changed((raw) => {
      raw.delineation = {}
      raw.toolData.evidence = {}
      for (const s of raw.scenarios.items) s.state = { metric_scores: {}, function_scores: {} }
    }))
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect(holds(t)).toMatch(/\| no site \|/)
  })

  it("takes a reach's COMID written as text, and the pick is ready as it is for the number", async () => {
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    await open(t, changed((raw) => {
      raw.delineation.siteAnchor.scoredReach.comid = '9327034'
      raw.delineation.ctx_inputs.siteAnchor.scoredReach.comid = '9327034'
    }))
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect(t.identify.ready()).toBe(true)
    expect(t.identify.lookupStatus()).toBe('')
    expect(t.identify.anchor.scoredReach.comid).toBe(9327034)
    expect(t.basin.delin.siteAnchor.scoredReach.comid).toBe(9327034)
  })

  it('puts the assessment that was on the page back, unsaved work and all, when a file still stops while it is put on the page', async () => {
    // (the map refuses the file's outline once: nothing Open checks beforehand can know)
    const o = await over(SAVED.replace('Mink Brook', 'Other Brook'), ({ map }) => { map.refuse = 1 })
    expect(o.log).toEqual([`dialog: File not opened :: File not opened SFARI cannot show part of this file. ${NOT_OPENED} OK`])
    // what a person reads is as it was: the site, the scenario shown, the function shown, the changed score
    expect(holds(o.t)).toBe(o.before)
    expect(o.t.sfari.functionScores['catchment-hydrology'].score).toBe(2)
    expect(o.t.basin.delin).toBe(o.parts.delin)
    expect(o.t.sfari.evidence).toBe(o.parts.evidence)
    expect(o.t.sfari.scenarios.items.map((s: Obj) => [s.id, s.name])).toEqual(o.parts.scenarios.items.map((s: Obj) => [s.id, s.name]))
    // and so is what counts as saved: the page still asks before it is left
    expect(unsaved()).toBe(true)
    // the file Save writes holds the work that was on the page
    const saved = JSON.parse(o.t.sfari.saveText(o.t.basin.delin))
    expect(saved.delineation.delineation.gnis_name).toBe('Mink Brook')
    expect(saved.scenarios.active).toBe('s2')
    expect(saved.scenarios.items[1].state.function_scores['catchment-hydrology'].score).toBe(2)
  })

  it('says the page was cleared when what was on it cannot be put back either', async () => {
    const o = await over(SAVED.replace('Mink Brook', 'Other Brook'), ({ map }) => { map.refuse = 99 })
    expect(o.log).toEqual(['dialog: File not opened :: File not opened The file could not be shown, and the page was cleared (the saved site could not be drawn on the map). '
      + `The assessment that was on the page could not be put back. ${NOT_OPENED} OK`])
    expect(holds(o.t)).toMatch(/^identify \| no site \| 1 scenario\(s\), shown Existing Conditions, function 1, 0 scored, 0 metric entries, 0 evidence records$/)
    expect(unsaved()).toBe(false)
  })

  it('says so when the workbook cannot hold every scenario, and when the cross-section tool cannot open', async () => {
    const { t } = makeTool(mods)
    Object.assign(page.state, { current: null, log: [], sent: [] })
    // a scenario named as one of the calculator's own sheets: the scenario dialog takes the name, and the
    // scenario workbook cannot be put together
    await open(t, changed((raw) => { raw.scenarios.items[1].name = 'Instructions' }))
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    page.state.log = []
    const bytes: Uint8Array = await t.sfari.workbookBytes()
    expect(page.state.log).toEqual(['notice (warning): The workbook could not be made with every scenario. This one holds Existing Conditions only, with no Summary.'])
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b])                         // a workbook all the same: the single calculator
    // the cross-section tool opens for the site
    page.state.log = []
    t.sfari.input('xs_open_evt', {})
    await new Promise((r) => setTimeout(r, 50))
    expect(page.state.log.length).toBe(1)
    expect(page.state.log[0]).toMatch(/^dialog: Cross-section hydraulics :: /)
    page.state.current?.close()
    // and where it cannot (a drainage area that is no number, which Open would have refused), it says so:
    // before, the button did nothing
    const d = t.basin.delin
    t.basin.delin = { ...d, delineation: { ...d.delineation, drainage_area_sqkm: 'wide' } }
    page.state.log = []
    t.sfari.input('xs_open_evt', {})
    await new Promise((r) => setTimeout(r, 50))
    expect(page.state.log).toEqual(['notice (error): The cross-section tool could not be opened.'])
  })

  it('knows a pick that can be shown from one that cannot, off the map and off the page', () => {
    const { Identify } = mods
    const raw = JSON.parse(SAVED).delineation
    const anchor = raw.siteAnchor
    const point = [43.68913, -72.255669, 0, 10000900015471]
    expect(Identify.drawable('sfari', point, anchor, [43.68913, -72.255669])).toBe(true)
    expect(Identify.drawable('sfari', null, null, null)).toBe(true)
    expect(Identify.drawable('easi', [43.68913, -72.255669, 12, 9327034], anchor, [43.68913, -72.255669])).toBe(true)
    // a pin that is no pair of numbers
    for (const pin of [[43.68913, undefined], [Number.NaN, -72.2], ['43.6', -72.2], [43.6]]) expect(Identify.drawable('sfari', point, anchor, pin), String(pin)).toBe(false)
    // a route that cannot be drawn, and one that can
    const route = (more: (a: any) => void) => {
      const r = JSON.parse(SAVED)
      routed(r, more)
      return r.delineation.siteAnchor
    }
    expect(Identify.drawable('sfari', point, route(() => {}), [43.68913, -72.255669])).toBe(true)
    expect(Identify.drawable('sfari', point, route((a) => { delete a.scoredReach.snapLon }), [43.68913, -72.255669])).toBe(false)
    expect(Identify.drawable('easi', [43.68913, -72.255669, 12, 9327034], route((a) => { a.clickedStream.snapLon = 'west' }), [43.68913, -72.255669])).toBe(false)
  })
})
