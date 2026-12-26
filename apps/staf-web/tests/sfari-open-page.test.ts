// SFARI's Open, and Save in all three tools, as the page runs them (app/tool.ts openSfari, saveText),
// without a page: the real methods on a Tool made without its constructor (no map), a real SFARI
// worksheet that is off the page, a real leave-page guard, and the dialogs, notices and guard messages
// recorded in place of the page's own.
//
// * a file SFARI saved goes on the page with nothing said, and nothing is unsaved;
// * a file with entries SFARI could not have written goes on the page without them, and the dialog
//   names them;
// * a file that cannot be shown whole is refused before the page changes: the assessment that was open
//   stays, down to the objects it holds, and the reason stays up in a dialog;
// * entries that could not be checked are not opened on trust;
// * an Open that still stops part way puts back the assessment that was on the page, and when it cannot,
//   clears the page and says so;
// * Save hands on its file with what to tell the guard, and the guard hears it only once the file is
//   with the browser, as the work the file holds.
//
// sfari-reopen.test.ts holds each part on its own; this holds that the page's own paths carry them. The
// map's parts are stand-ins that never refuse here: sfari-open-site.test.ts runs Open with a real site.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => {
  const state: any = { current: null, log: [] as string[], timers: [] as (() => void)[], sent: [] as [string, any][] }
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const makeEl = (html: string) => {
    const listeners: { type: string, fn: (e?: unknown) => void, once: boolean }[] = []
    const el: any = {
      html, title: text(/<h4 class="modal-title">([\s\S]*?)<\/h4>/.exec(html)?.[1] ?? ''), text: text(html), isConnected: true,
      addEventListener(type: string, fn: (e?: unknown) => void, opts?: any) { listeners.push({ type, fn, once: !!(opts && opts.once) }) },
      fire(type: string, event?: unknown) {
        for (const l of [...listeners]) {
          if (l.type !== type) continue
          if (l.once) listeners.splice(listeners.indexOf(l), 1)
          l.fn(event)
        }
      },
      /** the dialog's own Cancel pressed (a click on the button Bootstrap closes it with) */
      cancel() { el.fire('click', { target: { closest: (s: string) => (s === '[data-bs-dismiss="modal"]' ? {} : null) } }) },
    }
    return el
  }
  return { state, makeEl }
})

// shared/modal.ts without Bootstrap, as deep-open-page.test.ts has it
vi.mock('../src/shared/modal', async () => {
  const { outputHtml } = await import('../src/app/htm')
  const REPLACED = 'replaced.staf.modal'
  const whenModalClosed = (fn: () => void): void => {
    const el = page.state.current
    if (!el) {
      fn()
      return
    }
    let done = false
    const then = (again: boolean) => () => {
      if (done) return
      done = true
      if (again) whenModalClosed(fn)
      else fn()
    }
    el.addEventListener('hidden.bs.modal', then(false), { once: true })
    el.addEventListener(REPLACED, then(true), { once: true })
  }
  const show = (html: string): any => {
      const s = page.state
      const old = s.current
      if (old) {
        old.isConnected = false
        s.current = null
      }
      const el = page.makeEl(html)
      s.current = el
      el.addEventListener('hidden.bs.modal', () => {
        if (s.current === el) {
          s.current = null
          el.isConnected = false
        }
      })
      s.log.push(`dialog: ${el.title}`)
      old?.fire(REPLACED)
      return el
  }
  return {
    REPLACED,
    showModal: (tag: any) => show(outputHtml(tag)),
    showModalHtml: show,
    removeModal() {
      const el = page.state.current
      if (!el) return
      // (closing, then closed once its fade is over)
      el.fire('hide.bs.modal')
      page.state.timers.push(() => { if (el.isConnected) el.fire('hidden.bs.modal') })
    },
    whenModalClosed,
  }
})
vi.mock('../src/app/notify', () => ({
  notify(text: string, opts: any = {}) { page.state.log.push(`notice (${opts.type ?? 'message'}): ${text}`); return 'n' },
  removeNotification() {},
}))
// the page scripts' side of the bridge: what the tool tells the page is kept
vi.mock('../src/app/shim', () => ({
  send(type: string, message: unknown) { page.state.sent.push([type, message]); return true },
  install() {}, onInput() {}, connect() {},
}))
// Open's check of the entries and the report's dialog, each still the real one, so that a test can make
// one fail
vi.mock('../src/session/sfariOpened', async (original) => {
  const m = await original<typeof import('../src/session/sfariOpened')>()
  return { ...m, sfariOpened: vi.fn(m.sfariOpened) }
})
vi.mock('../src/tools/sfari/worksheet', async (original) => {
  const m = await original<typeof import('../src/tools/sfari/worksheet')>()
  return { ...m, drawCheck: vi.fn(m.drawCheck) }
})
vi.mock('../src/tools/sfari/report', async (original) => {
  const m = await original<typeof import('../src/tools/sfari/report')>()
  return { ...m, reportModal: vi.fn(m.reportModal) }
})
// the text of a dialog as a person reads it (its own script is not part of it)
const read = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

import { UnsavedGuard } from '../src/session/guard'
import * as opened from '../src/session/sfariOpened'
import { FN_IDS, METRICS_BY_FN } from '../src/tools/sfari/method'
import * as report from '../src/tools/sfari/report'

type Obj = Record<string, any>
const DIR = fileURLToPath(new URL('./fixtures/review/', import.meta.url))
const MAIN = readFileSync(DIR + 'cedar-run-reach-04.json', 'utf8')
function changed(change: (raw: any) => void): string {
  const raw = JSON.parse(MAIN)
  change(raw)
  return JSON.stringify(raw)
}
const existing = (raw: any) => raw.scenarios.items.find((s: any) => s.id === 'existing')
const A = METRICS_BY_FN.get(FN_IDS[0])![0].metricId
const E1 = Object.keys(JSON.parse(MAIN).toolData.evidence)[0]

let Tool: any
let SfariWorksheet: any

/** SFARI's Tool without its page: the fields its declarations set, stand-ins for the map's parts, a real
 * worksheet off the page and a real guard. */
function makeTool(key = 'sfari'): any {
  const t: any = Object.create(Tool.prototype)
  Object.assign(t, { key, step: 'identify', data: { src: {} }, easi: null, sfari: null, deep: null, loaded: null, selectedRef: null, covering: [],
    resolveGen: 0, openGen: 0, pageEpoch: 0, draftPending: null })
  t.basin = { delin: null as Obj | null, refuse: 0, drawable: () => true, invalidate() { this.delin = null },
    restore(d: Obj) {
      if (this.refuse > 0) {
        this.refuse -= 1
        return false
      }
      this.delin = d
      return true
    } }
  t.identify = { restored: 0, snapped: null as unknown, anchor: null as unknown, pin: null as unknown, pinAt() { return this.pin },
    restore(point: unknown, anchor: unknown, pin: unknown) { this.restored += 1; this.snapped = point; this.anchor = anchor; this.pin = pin },
    resnap() {}, clear() { this.snapped = null; this.anchor = null } }
  t.setStep = (step: string) => { t.step = step }
  const ws = new SfariWorksheet({ root: null, data: null, step: () => t.step, delin: () => t.basin.delin, engineState: () => null, engineLine: () => '',
    lookupStatus: () => '', sourceReady: () => false, setStep: () => {}, lookupBusy: () => false, engineProgress: () => null }, true)
  if (key === 'sfari') {
    t.sfari = ws
    t.loadSfari = async () => ws
  }
  t.guard = new UnsavedGuard(key, () => t.workFingerprint())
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

/** Open, as the header's Open runs it: what Open throws is said as the page says it. Where Open asks
 * whether the file may replace unsaved work, the answer is "Open the file" (sfari-open-site.test.ts holds
 * the question itself, and Cancel). */
async function open(t: any, text: string): Promise<void> {
  let done = false
  const run = (async () => {
    try {
      await t.openSfari(text)
    } catch (err) {
      t.sayNotOpened(err)
    }
  })().finally(() => { done = true })
  for (let i = 0; i < 400 && !done; i++) {
    await new Promise((r) => setTimeout(r, 0))
    const cur = page.state.current
    if (cur?.title === 'Open this file?' && !cur.answered) {
      cur.answered = true
      t.input('confirm_open', 1)
      for (const fade of page.state.timers.splice(0)) fade()      // (the question's fade over)
    }
  }
  await run
  t.guard.check()
}
const NOT_OPENED = 'Nothing was opened, and the file itself is unchanged.'

const start = (): void => { Object.assign(page.state, { current: null, log: [], timers: [], sent: [] }) }
/** What the page was last told of unsaved work (null before it was told anything). */
const unsaved = (): boolean | null => {
  const told = page.state.sent.filter(([type]: [string]) => type === 'staf-unsaved')
  return told.length ? told[told.length - 1][1].dirty : null
}

describe("SFARI's Open and Save on the page", () => {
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
    ;({ SfariWorksheet } = await import('../src/tools/sfari/worksheet') as any)
  }, 120_000)
  afterAll(() => vi.unstubAllGlobals())

  it('a file SFARI saved goes on the page with nothing said, and nothing is unsaved', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.'])
    expect([t.step, t.sfari.scenarios.items.map((s: Obj) => s.name), t.sfari.scenarios.active, Object.keys(t.sfari.evidence).length, t.identify.restored])
      .toEqual(['review', ['Existing Conditions', 'Reconnected reach'], 's2', 22, 1])
    expect(t.basin.delin.delineation.gnis_name).toBe('Cedar Run (Reach 04)')
    expect(unsaved()).toBe(false)
  })

  it('a file with entries SFARI could not have written goes on the page without them, and the dialog names them', async () => {
    start()
    const t = makeTool()
    await open(t, changed((raw) => {
      existing(raw).state.function_scores['no-such-function'] = { score: 12 }
      existing(raw).state.metric_scores[A].likert = 'Maybe'
      raw.toolData.evidence[E1] = 'x'
    }))
    await settle()
    expect(page.state.log).toEqual(['notice (message): Assessment loaded. Resuming.', 'dialog: Opened with changes'])
    const said: string = page.state.current.text
    expect(said).toContain('Open left a rating blank.')
    expect(said).toContain('Open left out an entry for a function SFARI does not have ("no-such-function" in Existing Conditions).')
    expect(said).toContain('Open left out desktop evidence that cannot be read')
    expect(said).toContain('Saving writes the file without what Open left out or left blank.')
    expect(said).toContain('The file itself is unchanged.')
    // the worksheet on the page holds none of them
    t.sfari.input('staf_scenario_evt', { action: 'select', id: 'existing' })
    expect('no-such-function' in t.sfari.functionScores).toBe(false)
    expect('likert' in t.sfari.metricScores[A]).toBe(false)
    expect(E1 in t.sfari.evidence).toBe(false)
    expect(Object.keys(t.sfari.evidence).length).toBe(21)
  })

  it('a file that cannot be shown whole is refused before the page changes: the assessment that was open stays as it was', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    t.sfari.input('fnscore_set', { fid: FN_IDS[0], score: 2 })                 // unsaved work on the page
    t.guard.check()
    const before = { delin: t.basin.delin, scenarios: t.sfari.scenarios, evidence: t.sfari.evidence, scores: t.sfari.functionScores, step: t.step,
      restored: t.identify.restored, unsaved: unsaved() }
    expect(before.unsaved).toBe(true)
    page.state.log = []
    const same = (): void => {
      expect(t.basin.delin).toBe(before.delin)
      expect(t.sfari.scenarios).toBe(before.scenarios)
      expect(t.sfari.evidence).toBe(before.evidence)
      expect(t.sfari.functionScores).toBe(before.scores)
      expect([t.step, t.identify.restored, unsaved()]).toEqual([before.step, before.restored, true])
    }
    // the site's latitude is text: the report reads a number there
    await open(t, changed((raw) => {
      raw.delineation.delineation.snapped_lat = '43.68913'
      raw.delineation.delineation.snapped_lon = -72.255669
      existing(raw).state.function_scores[FN_IDS[1]].score = 1
    }))
    await settle()
    // the reason stays up in a dialog: the page goes on showing the assessment it showed
    expect(page.state.log).toEqual(['dialog: File not opened'])
    expect(read(page.state.current.html)).toBe(`File not opened The file's site cannot be read: its point is not two numbers. ${NOT_OPENED} OK`)
    same()
    // and a file the worksheet's own check cannot draw, whatever the reason
    page.state.log = []
    // (the worksheet's module is read once the page's stand-ins are up: its check is the app's own, wrapped)
    const sheet = await import('../src/tools/sfari/worksheet')
    vi.mocked(sheet.drawCheck).mockImplementationOnce(() => { throw new TypeError('x.toFixed is not a function') })
    await open(t, changed((raw) => { existing(raw).state.function_scores[FN_IDS[1]].score = 1 }))
    await settle()
    expect(page.state.log).toEqual(['dialog: File not opened'])
    expect(read(page.state.current.html)).toBe(`File not opened SFARI cannot show part of this file. ${NOT_OPENED} OK`)
    same()
    // a file the reader itself refuses says why in the same dialog, as a whole sentence
    const refused: [string, string][] = [
      ['{"tool":"EASI","format":"staf-assessment","formatVersion":1}', 'This is an EASI assessment. Open it in EASI.'],
      ['{"measured_values": {}}', 'This is a DEEP assessment. Open it in DEEP.'],
      ['not json', 'This is not a STAF assessment file.'],
      ['{"format":"staf-assessment","tool":"SFARI","formatVersion":2}', 'It was saved by a newer version of STAF. Update this app to open it.'],
      ['{"format":"staf-assessment","tool":"SFARI","formatVersion":1,"delineation":[]}', 'The saved delineation must be an object.'],
      // and a file that is no assessment at all is not opened as an empty one in place of what is open
      ['{}', 'This is not a SFARI assessment file.'],
      ['{"hello": 1}', 'This is not a SFARI assessment file.'],
      ['{"type":"FeatureCollection","features":[]}', 'This is not a SFARI assessment file.'],
      ['{"schemaVersion":"1.2","tier":"detailed","assessmentId":"x","metricsByFunction":{}}', 'This is not a SFARI assessment file.'],
    ]
    for (const [text, why] of refused) {
      page.state.log = []
      await open(t, text)
      await settle()
      expect(page.state.log, text).toEqual(['dialog: File not opened'])
      expect(read(page.state.current.html), text).toBe(`File not opened ${why} ${NOT_OPENED} OK`)
      same()
    }
  })

  it('entries that could not be checked are not opened on trust', async () => {
    start()
    const t = makeTool()
    vi.mocked(opened.sfariOpened).mockImplementationOnce(() => { throw new Error('the check itself failed') })
    await open(t, MAIN)
    await settle()
    expect(page.state.log).toEqual(['dialog: File not opened'])
    expect(read(page.state.current.html)).toBe(`File not opened The file's entries could not be checked. ${NOT_OPENED} OK`)
    expect([t.step, t.basin.delin, t.sfari.scenarios.items.length, Object.keys(t.sfari.evidence).length]).toEqual(['identify', null, 1, 0])
  })

  it('an Open that still stops part way puts back the assessment that was on the page, unsaved work and all', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    t.sfari.input('staf_scenario_evt', { action: 'select', id: 'existing' })
    t.sfari.input('fnscore_set', { fid: FN_IDS[0], score: 2 })                 // unsaved work on the page
    t.sfari.input('nav_jump', { i: 4 })
    t.guard.check()
    expect(unsaved()).toBe(true)
    const before = { delin: t.basin.delin, evidence: t.sfari.evidence, work: t.workFingerprint(), saved: t.sfari.saveText(t.basin.delin) }
    page.state.log = []
    // the map refuses the file's site once, after every check has passed
    t.basin.refuse = 1
    await open(t, changed((raw) => { raw.delineation.delineation.gnis_name = 'Another reach' }))
    await settle()
    // (the page held unsaved work, so Open asked first, and was told to open the file)
    expect(page.state.log).toEqual(['dialog: Open this file?', 'dialog: File not opened'])
    expect(read(page.state.current.html)).toBe(`File not opened SFARI cannot show part of this file. ${NOT_OPENED} OK`)
    expect(t.basin.delin).toBe(before.delin)
    expect(t.sfari.evidence).toBe(before.evidence)
    expect([t.step, t.sfari.currentFn, t.sfari.scenarios.active, t.sfari.functionScores[FN_IDS[0]].score]).toEqual(['review', 4, 'existing', 2])
    // the work is the work it was, and as unsaved as it was
    expect(t.workFingerprint()).toBe(before.work)
    expect(unsaved()).toBe(true)
    // (the file but for the time it was saved at)
    const strip = (text: string) => text.replace(/"savedAt":\s*"[^"]*"/, '"savedAt": ""')
    expect(strip(before.saved)).not.toBe(before.saved)
    expect(strip(t.sfari.saveText(t.basin.delin))).toBe(strip(before.saved))
  })

  it('and clears the page, and says so, when that cannot be put back either', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    page.state.log = []
    t.basin.refuse = 99
    await open(t, MAIN)
    await settle()
    // (said in the dialog that stays up, as every refusal of SFARI's Open is: it is the worst one)
    expect(page.state.log).toEqual(['dialog: File not opened'])
    expect(read(page.state.current.html)).toBe(`File not opened The file could not be shown, and the page was cleared (the saved site could not be drawn on the map). The assessment that was on the page could not be put back. ${NOT_OPENED} OK`)
    expect([t.step, t.basin.delin, t.sfari.scenarios.items.length, Object.keys(t.sfari.evidence).length]).toEqual(['identify', null, 1, 0])
    // the same when the put-back stops part way (the site back on the map, then the pick refused): no
    // half of the earlier assessment is left on the page
    start()
    const u = makeTool()
    await open(u, MAIN)
    await settle()
    page.state.log = []
    u.basin.refuse = 1
    u.identify.restore = () => { throw new Error('the pick cannot be drawn') }
    await open(u, changed((raw) => { raw.delineation.delineation.gnis_name = 'Another reach' }))
    await settle()
    expect(page.state.log).toEqual(['dialog: File not opened'])
    expect(read(page.state.current.html)).toBe(`File not opened The file could not be shown, and the page was cleared (the saved site could not be drawn on the map). The assessment that was on the page could not be put back. ${NOT_OPENED} OK`)
    expect([u.step, u.basin.delin, u.sfari.scenarios.items.length, Object.keys(u.sfari.evidence).length]).toEqual(['identify', null, 1, 0])
  })

  it('a report that cannot be drawn says so, and the next request is answered', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    page.state.log = []
    const states = () => page.state.sent.filter(([type]: [string]) => type === 'staf-report-state').map(([, m]: [string, Obj]) => [m.busy, m.opened])
    vi.mocked(report.reportModal).mockImplementationOnce(() => { throw new TypeError('x.toFixed is not a function') })
    t.sfari.requestReport()
    await settle()
    expect(page.state.log).toEqual(['notice (error): The report could not be shown.'])
    // the request settled: busy, then not busy and not opened
    expect(states()).toEqual([[true, false], [false, false]])
    t.sfari.requestReport()
    await settle()
    expect(page.state.log[1]).toBe('dialog: SFARI Report · Reconnected reach')
    expect(states().slice(2)).toEqual([[true, false], [false, true]])
  })

  it('Save hands on its file with what to tell the guard, and the guard hears it once the file is with the browser, as the work the file holds', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    t.sfari.input('staf_scenario_evt', { action: 'select', id: 'existing' })
    t.sfari.input('fnscore_set', { fid: FN_IDS[0], score: 3 })
    t.guard.check()
    expect(unsaved()).toBe(true)
    const built = await t.saveText()
    expect(typeof built.data).toBe('string')
    expect(JSON.parse(built.data).scenarios.items[0].state.function_scores[FN_IDS[0]].score).toBe(3)
    // made, and not with the browser yet: the page still asks before it is left
    t.guard.check()
    expect(unsaved()).toBe(true)
    // an entry made while the file is on its way is not in it
    t.sfari.input('fnscore_set', { fid: FN_IDS[1], score: 4 })
    built.delivered()
    expect(unsaved()).toBe(true)
    const again = await t.saveText()
    again.delivered()
    expect(unsaved()).toBe(false)
    // the next entry is unsaved work again
    t.sfari.input('fnscore_clear', { fid: FN_IDS[1] })
    t.guard.check()
    expect(unsaved()).toBe(true)
  })

  it('Save takes the site together with the work, after its wait: a site picked meanwhile is the one in the file', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    const first = t.basin.delin
    const other = { ...first, delineation: { ...first.delineation, gnis_name: 'Another reach', snapped_lat: 44.0, snapped_lon: -72.0 } }
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const ws = t.sfari
    t.loadSfari = async () => {
      await gate
      return ws
    }
    const pending = t.saveText()
    t.basin.delin = other                           // the site changes while Save waits
    release()
    const built = await pending
    expect(JSON.parse(built.data).delineation.delineation.gnis_name).toBe('Another reach')
    // what the guard is told is that file's work: nothing is unsaved once it is with the browser
    t.guard.check()
    expect(unsaved()).toBe(true)
    built.delivered()
    expect(unsaved()).toBe(false)
  })

  it('a Save whose file never reaches the browser leaves the page asking', async () => {
    start()
    const t = makeTool()
    await open(t, MAIN)
    await settle()
    t.sfari.input('fnscore_set', { fid: FN_IDS[0], score: 3 })
    t.guard.check()
    await t.saveText()                              // made; its tab is closed before the file reaches it
    t.guard.check()
    expect(unsaved()).toBe(true)
  })

  it('Save tells the guard the same way in EASI and in DEEP', async () => {
    for (const key of ['easi', 'deep']) {
      start()
      const t = makeTool(key)
      let work = 'one'
      const ws = { saveText: () => `{"tool":"${key}"}`, workFingerprint: () => work, cancelReport() {}, reset() {} }
      t[key] = ws
      t[key === 'easi' ? 'loadEasi' : 'loadDeep'] = async () => ws
      t.guard.markSaved()
      work = 'two'
      t.guard.check()
      expect(unsaved(), key).toBe(true)
      const built = await t.saveText()
      expect(built.data, key).toBe(`{"tool":"${key}"}`)
      t.guard.check()
      expect(unsaved(), key).toBe(true)
      built.delivered()
      expect(unsaved(), key).toBe(false)
    }
  })
})
