// EASI's Open as the page runs it (app/tool.ts openEasi): the real Tool method with the real EASI
// worksheet, guard, reader and scoring method (the library's own files, easiMethod.ts), on a screening the
// Shiny EASI made (fixtures/easi_pdf), over Bootstrap's own Modal and the app's own shared/modal.ts on a
// stand-in page (fake-dom.ts). The map is a stand-in.
//
// * Open asks only over unsaved work: Cancel leaves the page as it was, "Open the file" opens, a file
//   that is refused asks nothing, and saved work is not asked about.
// * A file chosen while a screening runs: the screening's report, which opens by itself when the
//   screening ends, takes the question's place; the question comes back when the report is closed.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { domErrors, type FakeDocument, type FakeElement, installPage } from './fake-dom'

const log = vi.hoisted(() => ({ notes: [] as string[] }))
vi.mock('../src/app/notify', () => ({
  notify(text: string, opts: any = {}) { log.notes.push(`${opts.type ?? 'message'}: ${text}`); return 'n' },
  removeNotification() {},
}))
vi.mock('../src/app/shim', () => ({ send() { return true }, install() {}, onInput() {}, connect() {} }))

type Obj = Record<string, any>
const IMPERVIOUS = 'catchment-hydrology-impervious-surface-cover'
const QUESTION = /^Open this file\?$/
let Tool: any
let UnsavedGuard: any
let EasiWorksheet: any
let easiSession: any
let scoringMethod: any
let haveMethod = false
let doc: FakeDocument
let BsModal: any
const tools: Record<string, any> = {}

beforeAll(async () => {
  doc = installPage((n, v) => vi.stubGlobal(n, v))
  // (nothing here reads the network: the report's basin map asks for its tiles, and gets none)
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const method = await import('./easiMethod')
  haveMethod = method.haveMethod
  if (!haveMethod) return
  await method.loadLibraryMethod()
  ;({ Tool } = await import('../src/app/tool'))
  BsModal = ((await import('bootstrap/js/dist/modal')) as any).default
  ;({ UnsavedGuard } = await import('../src/session/guard'))
  ;({ EasiWorksheet } = await import('../src/tools/easi/worksheet'))
  easiSession = await import('../src/session/easi')
  ;({ scoringMethod } = await import('../src/tools/easi/identity'))
  // the page's own click listener for the dialogs' buttons (src/app/main.ts), with its pattern as it stands
  const main = readFileSync(fileURLToPath(new URL('../src/app/main.ts', import.meta.url)), 'utf8')
  const ACTIONS = new RegExp(/const ACTIONS = \/(.+)\/\r?\n/.exec(main)![1])
  doc.addEventListener('click', (e: any) => {
    const el: FakeElement | null = e.target?.closest?.('button[id], a[id]') ?? null
    const m = el && ACTIONS.exec(el.id)
    if (m) tools[m[1]]?.input(m[2], Date.now())
  })
}, 300_000)
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
afterEach(async () => {
  // every dialog closed and every fade over, so the next test starts on an empty page
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 900))
    const open = doc.querySelectorAll('#shiny-modal')
    if (!open.length) break
    for (const m of open) m.querySelector('[data-bs-dismiss="modal"]')?.click()
  }
  expect(domErrors.splice(0)).toEqual([])
})

const FIX = fileURLToPath(new URL('./fixtures/easi_pdf/f0s0.json', import.meta.url))
/** The screening of the fixture's first site, as the page holds one. */
function screening(): { delin: Obj, report: Obj } {
  const k = JSON.parse(readFileSync(FIX, 'utf8'))
  const report: Obj = k.result.report
  for (const r of report.metricRows) delete r.userNote
  return { delin: { delineation: k.result.delineation }, report }
}
const blank = (): Obj => ({ overrides: {}, observed: {}, geomOwned: [], geomText: {}, geomScoring: {}, geomReason: 'edited', xsSel: null, xsHeights: null })
/** The file EASI's Save writes for the screening, its stream named ``name``. */
function fileText(name = 'First Brook'): string {
  const { delin, report } = screening()
  delin.delineation.gnis_name = name
  const scenarios = { version: 1, active: 'existing', next: 2, items: [{ id: 'existing', name: 'Existing Conditions', description: '', state: blank() }] }
  return easiSession.dump(delin, { delineation: { huc12: delin.delineation.huc12 ?? null }, report }, {}, scoringMethod(), scenarios)
}

/** EASI's Tool without its map: the real worksheet and guard; the basin and the pick record what was done. */
function makeTool(): any {
  const t: any = Object.create(Tool.prototype)
  Object.assign(t, { key: 'easi', step: 'identify', data: { src: {} }, covering: [], selectedRef: null, loaded: null, draftAccepted: false, draftPending: null,
    draftAskedFor: null, resolveGen: 0, openGen: 0, pageEpoch: 0, draftsShown: false, regions: null, regionSource: null, coveringShown: [], focusOnce: false,
    linkRead: false, linkedAssessment: null, easi: null, sfari: null, deep: null })
  t.basin = { delin: null as Obj | null, drawable: () => true, invalidate() { this.delin = null }, restore(d: Obj) { this.delin = d; return true } }
  t.identify = { snapped: null as any, restore(point: any) { this.snapped = point }, ready: () => true, clear() { this.snapped = null } }
  t.guard = new UnsavedGuard('easi', () => t.workFingerprint())
  t.setStep = (step: string) => { t.step = step }
  t.easi = new EasiWorksheet({ data: {}, step: () => t.step, delin: () => t.basin.delin, setStep: (s: string) => t.setStep(s) })
  t.loadEasi = async () => t.easi
  tools.easi = t
  return t
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
function shownDialog(): { el: FakeElement, title: string, body: string } | null {
  const el = doc.querySelector('#shiny-modal')
  if (!el) return null
  const flat = (e: FakeElement | null) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '')
  return { el, title: flat(el.querySelector('.modal-title')), body: flat(el.querySelector('.modal-body')) }
}
/** The open dialog's title (null: none). */
const up = (): string | null => shownDialog()?.title ?? null
/** A wait that says where it stopped, should what it waits on never come. */
function within<T>(p: Promise<T>, what: string, ms = 8000): Promise<T> {
  return Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(`never came: ${what}; dialog: ${up() ?? 'none'}; page errors: ${JSON.stringify(domErrors)}`)), ms))])
}
/** The dialog with this title is on the page and has finished appearing (Bootstrap takes no Cancel or
 * Escape before that, and a busy machine stretches the wait). */
async function dialogUp(title: RegExp): Promise<void> {
  for (let i = 0; i < 400; i++) {
    await wait(25)
    const d = shownDialog()
    const m = d && title.test(d.title) ? BsModal.getInstance(d.el) : null
    if (m && m._isShown && !m._isTransitioning) return
  }
  throw new Error(`no dialog ${title}: on the page: ${up() ?? 'none'}; page errors: ${JSON.stringify(domErrors)}`)
}
/** No dialog is on the page any more, its fade over. */
async function dialogGone(): Promise<void> {
  for (let i = 0; i < 400 && (shownDialog() || doc.querySelectorAll('.modal-backdrop').length); i++) await wait(25)
}
const button = (label: string): FakeElement => shownDialog()!.el.querySelectorAll('button').find((b) => b.textContent.trim() === label)!
/** A file chosen in the header's Open (tool.ts openFile, which reads it, opens it, and says what Open throws). */
function open(t: any, text: string, name: string): { done: () => boolean, p: Promise<void> } {
  let done = false
  const bytes = new TextEncoder().encode(text)
  const file = { name, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
  const p = (t.openFile({ value: '', closest: () => null }, file) as Promise<void>).then(() => { done = true })
  return { done: () => done, p }
}
const holds = (t: any): string => `${t.step} | ${t.easi.base ? t.easi.base.delineation.gnis_name : t.basin.delin ? `${t.basin.delin.delineation.gnis_name} (not screened)` : 'no site'}`
  + ` | notes: ${JSON.stringify(t.easi.notes)}`

describe("EASI's Open on the page", () => {
  it('asks only over unsaved work: Cancel leaves the page, Open the file opens, a refused file asks nothing', async (ctx) => {
    if (!haveMethod) return ctx.skip()
    const t = makeTool()
    // nothing on the page: nothing asked
    log.notes.length = 0
    let o = open(t, fileText('First Brook'), 'first.json')
    await within(o.p, 'the first Open')
    expect([up(), holds(t), t.guard.dirty()]).toEqual([null, 'assess | First Brook | notes: {}', false])
    expect(log.notes).toEqual(['message: Assessment loaded. Resuming.'])
    // a note typed: unsaved work. Another file chosen
    t.easi.input('note_set', { mid: IMPERVIOUS, text: 'Mapped from the 2024 imagery.' })
    expect(t.guard.dirty()).toBe(true)
    const before = { text: holds(t), base: t.easi.base, delin: t.basin.delin, scenarios: t.easi.scenarios }
    log.notes.length = 0
    o = open(t, fileText('Other Brook'), 'other.json')
    await dialogUp(QUESTION)
    expect(shownDialog()?.body).toBe('EASI holds work that is not saved. Opening other.json replaces the delineation, the screening and every rating, note and observation. '
      + 'To keep that work, cancel and use Save first.')
    // while it is up, and after Cancel: the page is the very page it was
    expect([holds(t), t.easi.base === before.base, t.basin.delin === before.delin, o.done()]).toEqual([before.text, true, true, false])
    button('Cancel').click()
    await within(o.p, 'the Open that was cancelled')
    expect([up(), holds(t), t.easi.base === before.base, t.basin.delin === before.delin, t.easi.scenarios === before.scenarios, t.guard.dirty(), log.notes])
      .toEqual([null, before.text, true, true, true, true, []])
    // chosen again, and "Open the file"
    o = open(t, fileText('Other Brook'), 'other.json')
    await dialogUp(QUESTION)
    button('Open the file').click()
    await within(o.p, 'the Open that was told to open')
    expect([up(), holds(t), t.guard.dirty(), log.notes]).toEqual([null, 'assess | Other Brook | notes: {}', false, ['message: Assessment loaded. Resuming.']])
    // unsaved work again, and a file EASI refuses: no question, its notice as before
    t.easi.input('note_set', { mid: IMPERVIOUS, text: 'A second note.' })
    const held = holds(t)
    log.notes.length = 0
    o = open(t, '{"schemaVersion": 3, "tool": "SFARI", "delineation": {}, "toolData": {}, "scenarios": null}', 'sfari-assessment.json')
    await within(o.p, 'the Open of a file EASI refuses')
    await wait(50)
    expect([up(), holds(t), t.guard.dirty()]).toEqual([null, held, true])
    expect(log.notes).toHaveLength(1)
    expect(log.notes[0]).toMatch(/^error: Could not load assessment: /)
    // saved (the browser has the file), then Open: nothing asked
    const built = await within(t.saveText(), 'Save')
    ;(built as Obj).delivered()
    expect(t.guard.dirty()).toBe(false)
    o = open(t, fileText('First Brook'), 'first.json')
    await within(o.p, 'the Open after Save')
    expect([up(), holds(t)]).toEqual([null, 'assess | First Brook | notes: {}'])
  }, 60_000)

  it("asks again once the screening's report, which opened in the question's place, is closed", async (ctx) => {
    if (!haveMethod) return ctx.skip()
    const t = makeTool()
    // the page: a site delineated and its screening running (the Assessment step, "Computing metrics...")
    const { delin, report } = screening()
    delin.delineation.gnis_name = 'Page Brook'
    t.basin.delin = delin
    t.step = 'assess'
    t.easi.status = 'running'
    expect(t.guard.dirty()).toBe(true)                  // the site is unsaved work, as the leave-page guard has it
    log.notes.length = 0
    // a saved file is chosen meanwhile, and Open asks
    const o = open(t, fileText('Saved Brook'), 'saved.json')
    await dialogUp(QUESTION)
    // the screening ends under the question, as its run ends it (worksheet.ts launch: this.done(d, res)),
    // and its report opens by itself in the question's place
    t.easi.done(delin, { status: 'ok', report, huc12: delin.delineation.huc12 ?? null })
    await dialogUp(/^EASI Report/)
    expect([o.done(), t.replaceAsked?.shown]).toEqual([false, false])
    // the report closed with its own button: the question is back (before: the Open was never answered,
    // and nothing said that the chosen file was not opened)
    button('\u2715').click()
    await dialogUp(QUESTION)
    expect([holds(t), o.done()]).toEqual(['assess | Page Brook | notes: {}', false])
    button('Open the file').click()
    await within(o.p, 'the Open that was told to open')
    await dialogGone()
    expect([up(), holds(t)]).toEqual([null, 'assess | Saved Brook | notes: {}'])
    expect(log.notes.filter((n) => /loaded|Could not/.test(n))).toEqual(['message: Assessment loaded. Resuming.'])
  }, 60_000)
})
