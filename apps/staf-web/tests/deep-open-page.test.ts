// DEEP's Open as the page runs it (app/tool.ts openDeep, restoreDeep, the Draft's notice, the lookup of
// the assessments that cover a site, Change, a link, Clear), without a page: the real methods on a Tool
// made without its constructor (no map), with the dialogs and notices recorded in place of Bootstrap's.
//
// * a file whose assessment is not what it says is not opened: the reason is a dialog, the page is as it was;
// * a Draft's file waits on its notice; Cancel opens nothing;
// * a file's Draft notice is not taken over by the page's own lookup landing late;
// * a later Open, or Clear, ends an Open under way before it reaches the page;
// * a choice of assessment still being read for the page as it was (Change, a link, the page's own Draft
//   notice) does not land on a file opened meanwhile, and so never empties its values.
//
// The assessments are the library's own files (apps/library), read as the app reads the release's.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => {
  const state: any = { current: null, log: [] as string[], timers: [] as (() => void)[] }
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const makeEl = (html: string) => {
    const listeners: { type: string, fn: () => void, once: boolean }[] = []
    const el: any = {
      html, title: text(/<h4 class="modal-title">([\s\S]*?)<\/h4>/.exec(html)?.[1] ?? ''), text: text(html), isConnected: true,
      addEventListener(type: string, fn: () => void, opts?: any) { listeners.push({ type, fn, once: !!(opts && opts.once) }) },
      fire(type: string) {
        for (const l of [...listeners]) {
          if (l.type !== type) continue
          if (l.once) listeners.splice(listeners.indexOf(l), 1)
          l.fn()
        }
      },
    }
    return el
  }
  return { state, makeEl }
})

// shared/modal.ts without Bootstrap: a dialog shown over an open one replaces it, and the old one's
// "hidden" never fires; removeModal hides the open one, whose "hidden" fires once its fade is over (settle)
vi.mock('../src/shared/modal', async () => {
  const { outputHtml } = await import('../src/app/htm')
  return {
    showModal(tag: any) {
      const s = page.state
      if (s.current) {
        s.current.isConnected = false
        s.current = null
      }
      const el = page.makeEl(outputHtml(tag))
      s.current = el
      el.addEventListener('hidden.bs.modal', () => {
        if (s.current === el) {
          s.current = null
          el.isConnected = false
        }
      })
      s.log.push(`dialog: ${el.title}`)
      return el
    },
    removeModal() {
      const el = page.state.current
      if (el) page.state.timers.push(() => { if (el.isConnected) el.fire('hidden.bs.modal') })
    },
    whenModalClosed(fn: () => void) {
      const el = page.state.current
      if (!el) fn()
      else el.addEventListener('hidden.bs.modal', () => fn(), { once: true })
    },
  }
})
vi.mock('../src/app/notify', () => ({
  notify(text: string, opts: any = {}) { page.state.log.push(`notice (${opts.type ?? 'message'}): ${text}`); return 'n' },
  removeNotification() {},
}))

import { resetCatalog } from '../src/app/deepAssess'
import { parseJson, pyCopy, pyDumps, pySet } from '../src/app/pyjson'
import { dump } from '../src/session/deep'

type Obj = Record<string, any>
const LIB = join(__dirname, '..', '..', 'library', 'assessments')
const NEH = 'northeastern-highlands'
const DRAFT_ONLY = 'acadian-plains-and-hills'
const have = existsSync(join(LIB, NEH, 'v10', 'assessment.deep.json')) && existsSync(join(LIB, DRAFT_ONLY, 'v1', 'assessment.deep.json'))

const statusOf = (id: string, version: number): string =>
  ((JSON.parse(readFileSync(join(LIB, id, 'status.json'), 'utf8')).history ?? []) as Obj[]).filter((h) => h.version === version).pop()?.status ?? 'preliminary'

/** The data source over the library's own files: the catalog as the release lists it, and each version's
 * bundle. Reads of a name ``held`` matches wait until release(). */
function source(held: RegExp | null = null) {
  const assessments: Obj[] = []
  for (const id of readdirSync(LIB)) {
    const manifest = JSON.parse(readFileSync(join(LIB, id, 'manifest.json'), 'utf8'))
    if (String(manifest.assessmentType || 'deep') !== 'deep') continue
    assessments.push({ id, versions: (manifest.versions as Obj[]).map((v) => ({ version: v.version, status: statusOf(id, v.version),
      contentDigest: v.contentDigest, assets: { bundle: { name: `${id}-v${v.version}.deep.json` } } })) })
  }
  const doc = new TextEncoder().encode(JSON.stringify({ schema: 1, assessments })).buffer
  const waiting: (() => void)[] = []
  const src = {
    ready: async () => {}, has: () => true,
    bytesOf: async (logical: string) => {
      if (held?.test(logical)) await new Promise<void>((r) => waiting.push(r))
      if (logical === 'library/library.json') return doc
      const m = /^library\/(.+)-v(\d+)\.deep\.json$/.exec(logical)
      if (!m) throw new TypeError('Failed to fetch')
      return new Uint8Array(readFileSync(join(LIB, m[1], `v${m[2]}`, 'assessment.deep.json'))).buffer
    },
  }
  return { src, release: () => waiting.splice(0).forEach((r) => r()), waiting }
}

/** A version as DEEP loads it, and the file DEEP saves for it with a value for every metric. */
function saved(id: string, version: number, change: (doc: Obj) => void = () => {}): string {
  const b = pyCopy(parseJson(readFileSync(join(LIB, id, `v${version}`, 'assessment.deep.json'), 'utf8')))
  pySet(b, 'version', version)
  b.lifecycle = statusOf(id, version)
  b.assessmentRef = `${id}@v${version}`
  const measured: Obj = {}
  for (const fn of b.metricsByFunction) {
    for (const m of fn.metrics ?? []) {
      const xs = ((m.curveLayers?.[0]?.points ?? m.curve?.points ?? []) as Obj[]).map((p) => p.x).filter((x) => typeof x === 'number')
      const rec: Obj = { origin: 'field' }
      pySet(rec, 'value', Number((Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * 0.4).toPrecision(4)), true)
      measured[m.metricId] = rec
    }
  }
  const delin = parseJson('{"delineation":{"gnis_name":"Mink Brook","snapped_lat":43.68913,"snapped_lon":-72.255669,"comid":9327034,"reach_length_ft":1000.0}}')
  const text = dump(delin, b, { version: 1, active: 'existing', next: 2, items: [{ id: 'existing', name: 'Existing Conditions', description: '', state: { measured_values: measured } }] },
    { level3: { code: '58', name: 'Northeastern Highlands' }, state: null })
  const doc = parseJson(text)
  change(doc)
  return pyDumps(doc, { ensureAscii: false, separators: [',', ':'] })
}

let Tool: any

/** DEEP's Tool without its page: the fields its declarations set, and stand-ins for the map, the
 * worksheet and the step that record what was done to them. */
function makeTool(src: any): any {
  const t: any = Object.create(Tool.prototype)
  Object.assign(t, { key: 'deep', step: 'identify', data: { src }, covering: [], selectedRef: null, loaded: null, draftAccepted: false, draftPending: null,
    draftAskedFor: null, resolveGen: 0, openGen: 0, pageEpoch: 0, draftsShown: false, regions: null, regionSource: null, coveringShown: [], focusOnce: false,
    linkRead: false, linkedAssessment: null, easi: null, sfari: null })
  const ws: any = {
    values: null as null | number, emptied: 0,
    restore(sc: Obj | null) { this.values = Object.keys((sc?.items ?? [])[0]?.state?.measured_values ?? {}).length },
    assessmentLoaded() { this.values = 0; this.emptied += 1 },
    reset() { this.values = 0 }, cancelReport() {}, seedAutoStrata() {}, computeAhead() {}, render() {}, maybeCompute() {}, hasValues() { return !!this.values },
  }
  t.deep = ws
  t.loadDeep = async () => ws
  t.basin = { delin: null as Obj | null, drawable: () => true, invalidate() { this.delin = null }, restore(d: Obj) { this.delin = d; return true } }
  t.identify = { snapped: null as any, restore(point: any) { this.snapped = point }, resnap() {}, ready: () => true, clear() { this.snapped = null } }
  t.guard = { markSaved() {}, soon() {} }
  t.setStep = (step: string) => { t.step = step }
  t.sendCoverageCurrent = () => {}
  t.maybe = () => null
  t.assessmentChanged = () => {}
  return t
}

/** Every pending fade over (the "hidden" of each dialog removed), then the page's waits. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 0))
    const fades = page.state.timers.splice(0)
    for (const f of fades) f()
    if (!fades.length && i > 3) break
  }
}

/** Open, as the header's Open runs it (its own notice for a file that is refused). */
async function open(t: any, text: string): Promise<void> {
  try {
    await t.openDeep(text)
  } catch (err) {
    page.state.log.push(`notice (error): Could not load assessment: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const start = (): void => {
  resetCatalog()
  Object.assign(page.state, { current: null, log: [], timers: [] })
}
const holds = (t: any): string => (t.loaded ? `${t.loaded.assessmentId}@v${t.loaded.version}` : 'nothing')

/** A site of the page's own that only a Draft covers, with Draft on in the legend. */
function withDraftSite(t: any): void {
  t.draftsShown = true
  t.basin.delin = { delineation: { gnis_name: 'Page Site Brook', snapped_lat: 45.0, snapped_lon: -68.5 } }
  t.regionSource = async () => [{ assessmentId: DRAFT_ONLY, version: 1, assessmentName: 'Acadian Plains and Hills reference assessment', regionName: 'Acadian Plains and Hills',
    geometry: { type: 'Polygon', coordinates: [[[-70, 44], [-67, 44], [-67, 46], [-70, 46], [-70, 44]]] } }]
}

describe.skipIf(!have)("DEEP's Open on the page", () => {
  beforeAll(async () => {
    const leaf = (): Obj => ({ addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {}, querySelector: () => null, querySelectorAll: () => [],
      setAttribute() {}, classList: { add() {}, remove() {}, contains: () => false }, style: {}, innerHTML: '', textContent: '' })
    const el = (): Obj => ({ ...leaf(), querySelector: () => leaf() })
    vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => el(), body: el(), documentElement: el() })
    vi.stubGlobal('addEventListener', () => {})
    vi.stubGlobal('removeEventListener', () => {})
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('devicePixelRatio', 1)
    vi.stubGlobal('screen', { deviceXDPI: 96, logicalXDPI: 96 })
    ;({ Tool } = await import('../src/app/tool'))
  }, 120_000)
  afterAll(() => vi.unstubAllGlobals())

  it('a file DEEP saved goes on the page; one whose curve was changed does not, and the reason is a dialog', async () => {
    start()
    let t = makeTool(source().src)
    await open(t, saved(NEH, 10))
    await settle()
    expect(holds(t)).toBe(`${NEH}@v10`)
    expect([t.step, t.selectedRef, t.deep.values > 20, t.basin.delin !== null]).toEqual(['measure', `${NEH}@v10`, true, true])
    expect(page.state.log.filter((l: string) => l.startsWith('dialog'))).toEqual([])
    expect(page.state.log).toContain('notice (message): Assessment loaded. Resuming.')

    start()
    t = makeTool(source().src)
    await open(t, saved(NEH, 10, (doc) => {
      const m = doc.toolData.assessment.metricsByFunction.flatMap((fn: Obj) => fn.metrics ?? []).find((x: Obj) => x.curve?.points?.length)
      for (const p of m.curve.points) pySet(p, 'y', Number((1 - p.y).toFixed(6)), true)
    }))
    await settle()
    expect(page.state.log).toEqual(['dialog: File not opened'])
    expect(page.state.current.text).toMatch(/is not the one its digest names/)
    expect(page.state.current.text).toMatch(/Nothing was opened, and the file itself is unchanged\./)
    // the page is as it was
    expect([holds(t), t.step, t.deep.values, t.basin.delin, t.selectedRef]).toEqual(['nothing', 'identify', null, null, null])
  })

  it("a Draft's file waits on its notice: Use the Draft opens it, Cancel opens nothing", async () => {
    expect(statusOf(NEH, 5)).toBe('draft')
    start()
    let t = makeTool(source().src)
    await open(t, saved(NEH, 5))
    expect(page.state.current.title).toBe('Draft assessment')
    expect([holds(t), t.deep.values]).toEqual(['nothing', null])
    t.input('draft_accept', 1)
    await settle()
    expect([holds(t), t.step, t.loaded.lifecycle]).toEqual([`${NEH}@v5`, 'measure', 'draft'])

    start()
    t = makeTool(source().src)
    await open(t, saved(NEH, 5))
    page.state.current.fire('hidden.bs.modal')          // Cancel
    await settle()
    expect([holds(t), t.step, t.draftPending, page.state.current]).toEqual(['nothing', 'identify', null, null])
  })

  it("a file's Draft notice is not taken over by the page's own lookup landing late", async () => {
    start()
    const slow = source(new RegExp(`${DRAFT_ONLY}-v1\\.deep\\.json$`))
    const t = makeTool(slow.src)
    withDraftSite(t)
    const lookup = t.resolveAssessment()                // the page looks up its own site: a Draft only
    await open(t, saved(NEH, 5))
    expect(page.state.current.text).toMatch(/Northeastern Highlands reference assessment/)
    slow.release()                                      // and its lookup lands under the file's notice
    await lookup
    await settle()
    expect(page.state.current.text).toMatch(/Northeastern Highlands reference assessment/)
    t.input('draft_accept', 1)
    await settle()
    expect([holds(t), t.step, t.basin.delin.delineation.gnis_name]).toEqual([`${NEH}@v5`, 'measure', 'Mink Brook'])
  })

  it('a later Open ends an Open under way, and so does Clear', async () => {
    // two files chosen one after the other, the first one's check slower: the page ends on the second
    start()
    let slow = source(new RegExp(`${NEH}-v1\\.deep\\.json$`))
    let t = makeTool(slow.src)
    const first = open(t, saved(NEH, 1))
    await settle()
    await open(t, saved(NEH, 10))
    await settle()
    expect(holds(t)).toBe(`${NEH}@v10`)
    slow.release()
    await first
    await settle()
    expect(holds(t)).toBe(`${NEH}@v10`)

    // Clear while a file is being checked: the page stays clear
    start()
    slow = source(new RegExp(`${NEH}-v10\\.deep\\.json$`))
    t = makeTool(slow.src)
    const opening = open(t, saved(NEH, 10))
    await settle()
    t.clear()
    slow.release()
    await opening
    await settle()
    expect([holds(t), t.step, t.deep.values, t.basin.delin]).toEqual(['nothing', 'identify', 0, null])

    // a second file under the first one's Draft notice: Use the Draft is no longer there to press
    start()
    t = makeTool(source().src)
    await open(t, saved(NEH, 5))
    expect(page.state.current.title).toBe('Draft assessment')
    await open(t, saved(NEH, 10))
    await settle()
    expect([holds(t), page.state.current, t.draftPending]).toEqual([`${NEH}@v10`, null, null])
    t.input('draft_accept', 1)
    await settle()
    expect(holds(t)).toBe(`${NEH}@v10`)
  })

  it('a choice of assessment still being read does not land on a file opened meanwhile', async () => {
    // Change: version 9 picked, its bundle slow, a file opened before it lands
    start()
    let slow = source(new RegExp(`${NEH}-v9\\.deep\\.json$`))
    let t = makeTool(slow.src)
    const pick = t.loadRefIntoState(`${NEH}@v9`)
    await settle()
    await open(t, saved(NEH, 10))
    await settle()
    const values = t.deep.values
    slow.release()
    expect(await pick).toBe(false)
    await settle()
    expect([holds(t), t.deep.values, t.deep.emptied, t.selectedRef]).toEqual([`${NEH}@v10`, values, 0, `${NEH}@v10`])

    // a link (?assessment=): the same
    start()
    slow = source(new RegExp(`${NEH}-v9\\.deep\\.json$`))
    t = makeTool(slow.src)
    t.linkedAssessment = `${NEH}@9`
    const link = t.ingestLink()
    await settle()
    await open(t, saved(NEH, 10))
    await settle()
    slow.release()
    await link
    await settle()
    expect([holds(t), t.step, t.deep.emptied]).toEqual([`${NEH}@v10`, 'measure', 0])

    // Change, then Clear before the version lands: the page stays clear
    start()
    slow = source(new RegExp(`${NEH}-v9\\.deep\\.json$`))
    t = makeTool(slow.src)
    const late = t.loadRefIntoState(`${NEH}@v9`)
    await settle()
    t.clear()
    slow.release()
    await late
    await settle()
    expect([holds(t), t.selectedRef]).toEqual(['nothing', null])
  })

  it("the page's own Draft notice goes when a file opens under it", async () => {
    start()
    const slow = source(new RegExp(`${NEH}-v10\\.deep\\.json$`))
    const t = makeTool(slow.src)
    withDraftSite(t)
    const opening = open(t, saved(NEH, 10))             // the file is being checked
    await t.resolveAssessment()                         // when the page's lookup raises its Draft notice
    await settle()
    expect(page.state.current.title).toBe('Draft assessment')
    expect(page.state.current.text).toMatch(/Acadian Plains and Hills/)
    slow.release()
    await opening
    await settle()
    // the file is on the page, and the notice raised for the page before it is gone
    expect([holds(t), page.state.current, t.draftPending]).toEqual([`${NEH}@v10`, null, null])
    const values = t.deep.values
    t.input('draft_accept', 1)
    await settle()
    expect([holds(t), t.deep.values, t.deep.emptied]).toEqual([`${NEH}@v10`, values, 0])
  })
})
