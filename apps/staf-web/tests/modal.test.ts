// The app's dialogs on the dialog a browser runs: Bootstrap 5.3.8's own Modal (node_modules, unchanged)
// with the app's own src/shared/modal.ts, src/session/dialogs.ts and Tool.confirmReplace / input / clear,
// on a stand-in page (fake-dom.ts) whose fades last what the page's stylesheet says (0.15 s the backdrop,
// 0.3 s the dialog), timed by the test's clock.
//
// The other page tests stand in for src/shared/modal.ts with a dialog that closes the moment it is told
// to. Bootstrap's does not: while a dialog is still appearing, hide() does nothing (modal.js: "if
// (!this._isShown || this._isTransitioning) return"), and a dialog shown in another's place never tells
// that one it is hidden. What depends on either is held here:
//
// * Open's question (tool.ts confirmReplace): each answer is taken as given, also when it is pressed
//   while the question is still fading in; Cancel wins over an "Open the file" pressed in the same
//   moment; only a press answers it, so a dialog that takes its place, or code that closes whatever
//   dialog is open, does not leave the Open unanswered (a report, "Watershed not available" from the
//   real Basin, src/app/basin.ts, About or Help reached by the keyboard, another tool's Clear); it
//   waits for About or Help to close;
// * a Draft's notice and "Opened with changes" (tool.ts throughDraftNotice, sayOpened) come back the
//   same way when another dialog took their place;
// * shared/modal.ts: a dialog's own button closes it when pressed during the fade (New's, a Draft's
//   notice, the basin's choice), every dialog of the app is shown through it (About and Help too), and
//   what waits for "no dialog open" follows the dialog that takes the open one's place.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { domErrors, type FakeDocument, type FakeElement, FakeEvent, installPage } from './fake-dom'

vi.mock('../src/app/notify', () => ({ notify() { return 'n' }, removeNotification() {} }))
// the site engine: a run that ends when the test says, with the record the test gives
const engine = vi.hoisted(() => ({ settle: null as null | ((rec: any) => void), calls: 0 }))
vi.mock('../src/engine/site', async (original) => {
  const m = await original<typeof import('../src/engine/site')>()
  return { ...m, computeSite: () => new Promise((resolve) => {
    engine.calls += 1
    engine.settle = resolve
  }) }
})

let Tool: any
let Basin: any
let modalMod: typeof import('../src/shared/modal')
let dialogs: typeof import('../src/session/dialogs')
let appDialogs: typeof import('../src/app/dialogs')
let doc: FakeDocument
let motion = true
const tools: Record<string, any> = {}

beforeAll(async () => {
  doc = installPage((n, v) => vi.stubGlobal(n, v), () => motion)
  ;({ Tool } = await import('../src/app/tool'))
  ;({ Basin } = await import('../src/app/basin'))
  modalMod = await import('../src/shared/modal')
  dialogs = await import('../src/session/dialogs')
  appDialogs = await import('../src/app/dialogs')
  // the page's own click listener for the panes' and dialogs' buttons (src/app/main.ts), with the pattern
  // read out of that file as it stands
  const main = readFileSync(fileURLToPath(new URL('../src/app/main.ts', import.meta.url)), 'utf8')
  const ACTIONS = new RegExp(/const ACTIONS = \/(.+)\/\r?\n/.exec(main)![1])
  doc.addEventListener('click', (e: FakeEvent) => {
    const el: FakeElement | null = e.target?.closest?.('button[id], a[id]') ?? null
    const m = el && ACTIONS.exec(el.id)
    if (m) tools[m[1]]?.input(m[2], Date.now())
  })
}, 120_000)
afterAll(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.useFakeTimers()
  motion = true
})
afterEach(async () => {
  // every dialog closed and every fade over (a question that waited behind another comes up as that one
  // closes), so the next test starts on an empty page
  motion = true
  for (let i = 0; i < 8; i++) {
    await vi.advanceTimersByTimeAsync(2000)
    const open = doc.querySelectorAll('#shiny-modal')
    if (!open.length) break
    for (const m of open) m.querySelector('[data-bs-dismiss="modal"]')?.click()
  }
  doc.getElementById('shiny-modal-wrapper')?.remove()
  for (const b of doc.querySelectorAll('.modal-backdrop')) b.remove()
  vi.useRealTimers()
  // nothing a listener threw on the way (a browser would report it and go on)
  expect(domErrors.splice(0)).toEqual([])
})

/** A tool with unsaved work on its page, without the page (as deep-open-page.test.ts makes one). */
function makeTool(key = 'easi'): any {
  const t: any = Object.create(Tool.prototype)
  Object.assign(t, { key, step: 'assess', data: { src: {} }, covering: [], selectedRef: null, loaded: null, draftAccepted: false, draftPending: null,
    draftAskedFor: null, resolveGen: 0, openGen: 0, pageEpoch: 0, draftsShown: false, regions: null, regionSource: null, coveringShown: [], focusOnce: false,
    linkRead: false, linkedAssessment: null, easi: null, sfari: null, deep: null })
  t.basin = { delin: { delineation: { gnis_name: 'Page Brook' } }, invalidate() { this.delin = null } }
  t.identify = { clear() {} }
  t.unsaved = true
  t.guard = { markSaved() { t.unsaved = false }, soon() {}, dirty: () => t.unsaved }
  t.setStep = (step: string) => { t.step = step }
  tools[key] = t
  return t
}

/** SFARI's or DEEP's tool with a site on its page, unsaved, and the real Basin over the engine above. */
function toolWithBasin(key: 'sfari' | 'deep'): any {
  const t = makeTool(key)
  const identify = { anchor: { anchorKind: 'v2', scoredReach: { comid: 4321 } }, snapped: [43.7, -72.25, 3.2, 4321], ready: () => true,
    reachText: () => 'COMID 4321', clear() {} }
  t.identify = identify
  t.step = 'identify'
  t.basin = new Basin({ key, map: {}, layers: {}, identify, data: {}, reachFt: () => 1000, render: () => t.setStep('basin'), busy() {} })
  t.basin.delin = { delineation: { gnis_name: 'Page Brook' } }
  return t
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** the page held still under a dialog ('hidden'), or not ('') */
const locked = (): string => doc.body.style.getPropertyValue('overflow')
/** The dialog on the page as a person reads it (null: none). */
function shownDialog(): { el: FakeElement, title: string, body: string, buttons: string[] } | null {
  const el = doc.querySelector('#shiny-modal')
  if (!el) return null
  const flat = (e: FakeElement | null) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '')
  return { el, title: flat(el.querySelector('.modal-title')), body: flat(el.querySelector('.modal-body')), buttons: el.querySelectorAll('.modal-footer button').map(flat) }
}
/** The open dialog's title (null: none): what the checks compare, a page element being no value to print. */
const up = (): string | null => shownDialog()?.title ?? null
const backdrops = (): number => doc.querySelectorAll('.modal-backdrop').length
const button = (label: string): FakeElement => shownDialog()!.el.querySelectorAll('.modal-footer button').find((b) => b.textContent.trim() === label)!
/** Open's question asked for a file; ``state()`` is what its Open was told so far. */
function ask(t: any, name: string): { state: () => string } {
  let state = 'waiting'
  void t.confirmReplace(name).then((yes: boolean) => { state = yes ? 'open the file' : 'do not open' })
  return { state: () => state }
}
const escape = (): void => { shownDialog()!.el.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) }
const beside = (): void => {
  const el = shownDialog()!.el
  el.dispatchEvent(new FakeEvent('mousedown', { bubbles: true, cancelable: true }))
  el.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
}
const QUESTION = 'Open this file?'
/** the three ways a person says no to the question */
const DISMISSALS: [string, () => void][] = [['Cancel', () => button('Cancel').click()], ['Escape', () => escape()], ['a click beside', () => beside()]]
/** A Draft, as the library marks one (deepStatus.ts lifecycleStatus). */
const DRAFT = { lifecycle: 'draft', assessmentId: 'north-plan', assessmentName: 'North plan', version: 3 }

describe("Open's question on the browser's own dialog", () => {
  it('the pattern of the page\'s buttons takes "Open the file" in the three tools', () => {
    const main = readFileSync(fileURLToPath(new URL('../src/app/main.ts', import.meta.url)), 'utf8')
    const ACTIONS = new RegExp(/const ACTIONS = \/(.+)\/\r?\n/.exec(main)![1])
    for (const key of ['easi', 'sfari', 'deep']) expect(ACTIONS.exec(`${key}-confirm_open`)?.[2]).toBe('confirm_open')
  })

  it('says which tool, which file and what goes, in each tool', async () => {
    const wanted: Record<string, string> = {
      easi: 'EASI holds work that is not saved. Opening plan.json replaces the delineation, the screening and every rating, note and observation. To keep that work, cancel and use Save first.',
      sfari: 'SFARI holds work that is not saved. Opening plan.json replaces the delineation and every score, note and photo. To keep that work, cancel and use Save first.',
      deep: 'DEEP holds work that is not saved. Opening plan.json replaces the delineation, the chosen assessment and every measured value. To keep that work, cancel and use Save first.',
    }
    for (const key of ['easi', 'sfari', 'deep']) {
      const a = ask(makeTool(key), 'plan.json')
      await pass(600)
      const d = shownDialog()!
      expect([d.title, d.body, d.buttons], key).toEqual([QUESTION, wanted[key], ['Cancel', 'Open the file']])
      // (the button is the tool's own: the page's listener finds the tool by it)
      expect(button('Open the file').id).toBe(`${key}-confirm_open`)
      button('Cancel').click()
      await pass(600)
      expect(a.state()).toBe('do not open')
    }
    // a file with no name to give (the page's tests): "the file"
    ask(makeTool('sfari'), '')
    await pass(600)
    expect(shownDialog()!.body).toContain('Opening the file replaces the delineation')
    button('Cancel').click()
    await pass(600)
    // a long name with nothing to break it at is marked to break inside the dialog (the page's own
    // stylesheet has the class: page/css/shiny/bootstrap.min.css ".text-break")
    const long = `${'Site_survey_'.repeat(14)}final.json`
    ask(makeTool('sfari'), long)
    await pass(600)
    const name = shownDialog()!.el.querySelector('.modal-body strong')!
    expect([name.textContent, name.classList.contains('text-break')]).toEqual([long, true])
    expect(readFileSync(fileURLToPath(new URL('../page/css/shiny/bootstrap.min.css', import.meta.url)), 'utf8')).toMatch(/\.text-break\{[^}]*word-break:break-word/)
  })

  it('once the question has appeared, each answer is taken as given', async () => {
    for (const [answer, wanted] of [[() => button('Open the file').click(), 'open the file'], [() => button('Cancel').click(), 'do not open'],
      [escape, 'do not open'], [beside, 'do not open']] as const) {
      const t = makeTool()
      const a = ask(t, '<b>plan</b> & "x".json')
      await pass(600)
      const d = shownDialog()!
      // (the name is on the page as its letters)
      expect(d.body).toContain('Opening <b>plan</b> & "x".json replaces the delineation')
      expect(d.el.querySelectorAll('b')).toHaveLength(0)
      answer()
      await pass(100)
      expect(a.state()).toBe('waiting')                 // told only once the question has closed, not on the press
      await pass(600)
      expect(a.state()).toBe(wanted)
      expect([up(), backdrops(), t.replaceAsked]).toEqual([null, 0, null])
    }
    // Clear (New confirmed) while the question is up
    const t = makeTool()
    const a = ask(t, 'a.json')
    await pass(600)
    t.clear()
    await pass(600)
    expect([a.state(), up()]).toEqual(['do not open', null])
    // nothing unsaved: nothing asked
    const clean = makeTool()
    clean.unsaved = false
    const b = ask(clean, 'a.json')
    await pass(0)
    expect([b.state(), up()]).toEqual(['open the file', null])
  })

  it('takes "Open the file" pressed while the question is still fading in', async () => {
    // (Bootstrap ignores a hide during the fade: before, the press did nothing, and a Cancel after it
    // opened the file)
    for (const at of [0, 100, 200, 300, 400, 450, 470, 500, 600]) {
      const t = makeTool()
      const a = ask(t, 'saved.json')
      await pass(at)
      button('Open the file').click()
      await pass(1500)
      expect([a.state(), up(), backdrops()], `pressed at ${at} ms`).toEqual(['open the file', null, 0])
    }
    // Cancel, Escape and a click beside it count in that half second too (Bootstrap takes none of them
    // while a dialog fades in: before, nothing happened and they were pressed again). The question
    // closes once it has appeared, and the file is not opened
    for (const [how, dismiss] of DISMISSALS) {
      for (const at of [0, 100, 200, 300, 450, 470]) {
        const t = makeTool()
        const a = ask(t, 'saved.json')
        await pass(at)
        dismiss()
        await pass(1500)
        expect([up(), a.state(), backdrops()], `${how} at ${at} ms`).toEqual([null, 'do not open', 0])
      }
    }
    // a browser told to reduce motion has no fade: there the press is taken at once
    motion = false
    const a = ask(makeTool(), 'saved.json')
    await pass(20)
    button('Open the file').click()
    await pass(100)
    expect(a.state()).toBe('open the file')
  })

  it("comes back when a dialog the page raised by itself took its place, and can then be answered", async () => {
    // (as EASI's report at the end of a screening, a report that was being prepared, DEEP's Draft notice
    // for the page's own site: each is shown with nothing asked of what is open. Before, the Open was
    // never answered, and nothing said so)
    for (const [answer, wanted] of [['Open the file', 'open the file'], ['Cancel', 'do not open']] as const) {
      const t = makeTool()
      const a = ask(t, 'saved.json')
      await pass(600)
      expect(up()).toBe(QUESTION)
      modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
      await pass(60_000)
      // the other dialog is up, the question is not, and it cannot be answered meanwhile
      expect([up(), a.state(), t.replaceAsked?.shown, backdrops()]).toEqual(['Opened with changes', 'waiting', false, 1])
      t.input('confirm_open', 1)
      await pass(1000)
      expect([up(), a.state()]).toEqual(['Opened with changes', 'waiting'])
      // closed: the question is back
      button('OK').click()
      await pass(1000)
      expect([up(), a.state(), t.replaceAsked?.shown]).toEqual([QUESTION, 'waiting', true])
      button(answer).click()
      await pass(1000)
      expect([up(), a.state(), backdrops()]).toEqual([null, wanted, 0])
    }
    // a second dialog of the page's own over the first: the question waits for the last of them
    const t = makeTool()
    const a = ask(t, 'saved.json')
    await pass(600)
    modalMod.showModal(dialogs.openedDialog(['The first.']))
    await pass(600)
    modalMod.showModal(dialogs.notOpenedDialog(['The second.']))
    await pass(600)
    expect([up(), a.state()]).toEqual(['File not opened', 'waiting'])
    button('OK').click()
    await pass(1000)
    expect(up()).toBe(QUESTION)
    button('Cancel').click()
    await pass(1000)
    expect([up(), a.state()]).toEqual([null, 'do not open'])
    // "Open the file" pressed, and the question replaced before it has finished closing: it was not
    // answered, so it is asked again, and Cancel then is Cancel
    const v = makeTool()
    const c = ask(v, 'saved.json')
    await pass(600)
    button('Open the file').click()
    await pass(100)
    modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
    await pass(1000)
    expect([up(), c.state()]).toEqual(['Opened with changes', 'waiting'])
    button('OK').click()
    await pass(1000)
    expect(up()).toBe(QUESTION)
    button('Cancel').click()
    await pass(1000)
    expect([up(), c.state(), backdrops()]).toEqual([null, 'do not open', 0])
    // and Clear while the other dialog is up ends the Open: the question does not come back
    const u = makeTool('sfari')
    const b = ask(u, 'saved.json')
    await pass(600)
    modalMod.showModal(dialogs.openedDialog(['Another.']))
    await pass(600)
    u.clear()
    await pass(2000)
    expect([b.state(), up()]).toEqual(['do not open', null])
  })

  it('comes back when "Watershed not available" came up over it, which the page raises by itself (SFARI, DEEP)', async () => {
    // (before: that dialog made a wrapper of its own, the question under it heard nothing, the Open was
    // never answered, and the question's backdrop stayed over the page and the header)
    const CHOICE = 'Watershed not available'
    for (const key of ['sfari', 'deep'] as const) {
      const t = toolWithBasin(key)
      // Delineate pressed again on the page's site: the engine runs, and the site, unsaved, stays meanwhile
      t.input('delineate', 1)
      await pass(50)
      expect([engine.calls > 0, t.basin.running, !!t.basin.delin, t.guard.dirty()], key).toEqual([true, true, true, true])
      // a file is chosen meanwhile and passes its checks
      const a = ask(t, 'saved.json')
      await pass(600)
      expect(up()).toBe(QUESTION)
      // the engine ends: it cannot compute the watershed
      engine.settle!({ status: 'refused', reason: 'watershed exceeds the reach limit' })
      await pass(1000)
      expect([up(), a.state(), backdrops(), t.replaceAsked?.shown, doc.querySelectorAll('.modal').length], key).toEqual([CHOICE, 'waiting', 1, false, 1])
      button('Cancel').click()
      await pass(1000)
      expect([up(), a.state(), backdrops()], key).toEqual([QUESTION, 'waiting', 1])
      button('Cancel').click()
      await pass(1000)
      expect([up(), a.state(), backdrops(), locked()], key).toEqual([null, 'do not open', 0, ''])
    }
    // raised while the question waits behind About: the question comes once it is closed (before: never)
    const t = toolWithBasin('sfari')
    t.input('delineate', 1)
    await pass(50)
    appDialogs.showInfo('sfari', 'about')
    await pass(600)
    const about = up()
    const a = ask(t, 'saved.json')
    await pass(600)
    expect([up(), a.state()]).toEqual([about, 'waiting'])
    engine.settle!({ status: 'failed', reason: 'engine error: Failed to fetch' })
    await pass(1000)
    expect([up(), a.state(), backdrops()]).toEqual([CHOICE, 'waiting', 1])
    // its own button closes it, and the question is back
    t.basin.draw = () => false                          // (the map is a stand-in: nothing is drawn)
    button('Continue with StreamCat values').click()
    await pass(1500)
    expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
    button('Open the file').click()
    await pass(1000)
    expect([up(), a.state(), backdrops(), locked()]).toEqual([null, 'open the file', 0, ''])
    // that button pressed while its dialog is still fading in closes it, as New's does (before: it did
    // its work and the dialog stayed up)
    for (const at of [0, 100, 200, 300, 450]) {
      const u = toolWithBasin('deep')
      u.basin.draw = () => false
      u.input('delineate', 1)
      await pass(50)
      engine.settle!({ status: 'refused', reason: 'watershed exceeds the reach limit' })
      await pass(at)
      button('Continue with StreamCat values').click()
      await pass(1500)
      expect([up(), backdrops(), locked()], `pressed ${at} ms in`).toEqual([null, 0, ''])
    }
  })

  it('comes back when About or Help was opened over it, at any moment of its life', async () => {
    // (the header's About and Help can be reached by the keyboard until the question holds the focus.
    // Before: About made a wrapper of its own, and the question was orphaned with its backdrop)
    for (const which of ['about', 'help'] as const) {
      for (const at of [0, 100, 154, 156, 200, 460, 600, 5000]) {
        const t = makeTool()
        const a = ask(t, 'saved.json')
        await pass(at)
        appDialogs.showInfo('easi', which)
        await pass(1000)
        const info = up()
        expect([info !== QUESTION && !!info, a.state(), backdrops(), doc.querySelectorAll('.modal').length], `${which} ${at} ms after`).toEqual([true, 'waiting', 1, 1])
        button('Close').click()
        await pass(1000)
        expect([up(), a.state()], `${which} ${at} ms after`).toEqual([QUESTION, 'waiting'])
        button('Cancel').click()
        await pass(1000)
        expect([up(), a.state(), backdrops(), locked()], `${which} ${at} ms after`).toEqual([null, 'do not open', 0, ''])
      }
    }
  })

  it("comes once a dialog of the page that took About's place is closed, where it had been waiting behind About", async () => {
    // (before: the page's dialog dropped About and told nobody, and the question never came)
    for (const which of ['about', 'help'] as const) {
      const t = makeTool()
      appDialogs.showInfo('easi', which)
      await pass(600)
      const info = up()
      const a = ask(t, 'saved.json')                    // a file chosen just before, whose checks end now
      await pass(600)
      expect([up(), a.state()]).toEqual([info, 'waiting'])
      modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
      await pass(1000)
      expect([up(), backdrops(), a.state()]).toEqual(['Opened with changes', 1, 'waiting'])
      button('OK').click()
      await pass(1000)
      expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
      button('Cancel').click()
      await pass(1000)
      expect([up(), a.state(), backdrops()]).toEqual([null, 'do not open', 0])
    }
    // and About opened while it is still appearing or closing is waited for as well
    for (const [phase, at] of [['appearing', 50], ['appearing', 150], ['closing', 0], ['closing', 200]] as const) {
      const t = makeTool()
      appDialogs.showInfo('easi', 'about')
      if (phase === 'closing') {
        await pass(600)
        button('Close').click()
      }
      await pass(at)
      const info = up()
      const a = ask(t, 'saved.json')
      await pass(20)
      expect([up(), a.state()], `${phase}, ${at} ms in`).toEqual([info, 'waiting'])
      await pass(1500)
      if (phase === 'appearing') {
        expect(up(), `${phase}, ${at} ms in`).toBe(info)
        button('Close').click()
        await pass(1000)
      }
      expect([up(), a.state(), backdrops()], `${phase}, ${at} ms in`).toEqual([QUESTION, 'waiting', 1])
      button('Cancel').click()
      await pass(1000)
      expect([up(), a.state(), backdrops()], `${phase}, ${at} ms in`).toEqual([null, 'do not open', 0])
    }
  })

  it('was answered by Cancel even where a dialog of the page lands while it is closing, and is not asked again', async () => {
    for (const [how, dismiss] of [['Cancel', () => button('Cancel').click()], ['Escape', escape], ['a click beside', beside]] as const) {
      for (const at of [0, 100, 309]) {
        const t = makeTool()
        const a = ask(t, 'saved.json')
        await pass(600)
        dismiss()
        await pass(at)
        modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
        await pass(1000)
        expect([up(), a.state(), t.replaceAsked], `${how}, ${at} ms before`).toEqual(['Opened with changes', 'do not open', null])
        button('OK').click()
        await pass(1500)
        expect([up(), backdrops()], `${how}, ${at} ms before`).toEqual([null, 0])
      }
    }
  })

  it('lets Cancel win over an "Open the file" pressed in the same moment, whichever came first', async () => {
    for (const [how, dismiss] of DISMISSALS) {
      // "Open the file" in the question's first half second, then the dismissal before it has appeared
      // (before: Bootstrap took no notice of the second press, and the file was opened)
      for (const [first, then] of [[0, 50], [50, 100], [100, 250], [200, 200], [400, 40]]) {
        const a = ask(makeTool(), 'saved.json')
        await pass(first)
        button('Open the file').click()
        await pass(then)
        dismiss()
        await pass(1500)
        expect([up(), a.state()], `Open the file at ${first} ms, ${how} ${then} ms later`).toEqual([null, 'do not open'])
      }
      // the dismissal first, then "Open the file" before the question has appeared: it stands
      for (const [first, then] of [[0, 100], [100, 200], [300, 100]]) {
        const a = ask(makeTool(), 'saved.json')
        await pass(first)
        dismiss()
        await pass(then)
        button('Open the file').click()
        await pass(1500)
        expect([up(), a.state()], `${how} at ${first} ms, Open the file ${then} ms later`).toEqual([null, 'do not open'])
      }
      // once the question has appeared: the dismissal, and "Open the file" while it fades out
      // (before: that press opened the file, the button being still under the mouse)
      for (const at of [0, 10, 70, 140, 300]) {
        const a = ask(makeTool(), 'saved.json')
        await pass(600)
        dismiss()
        await pass(at)
        button('Open the file').click()
        await pass(1500)
        expect([up(), a.state()], `${how}, Open the file ${at} ms later`).toEqual([null, 'do not open'])
      }
      // and "Open the file", then the dismissal while it fades out
      for (const at of [0, 70, 300]) {
        const a = ask(makeTool(), 'saved.json')
        await pass(600)
        button('Open the file').click()
        await pass(at)
        dismiss()
        await pass(1500)
        expect([up(), a.state()], `Open the file, ${how} ${at} ms later`).toEqual([null, 'do not open'])
      }
    }
    // a click that begins inside the question and ends beside it is no click beside it (Bootstrap's rule)
    const a = ask(makeTool(), 'saved.json')
    await pass(600)
    const el = shownDialog()!.el
    el.querySelector('.modal-body')!.dispatchEvent(new FakeEvent('mousedown', { bubbles: true, cancelable: true }))
    el.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
    await pass(1500)
    expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
    // and a key that is not Escape is no answer (Tab moves between the two buttons)
    for (const key of ['Tab', 'Enter', ' ', 'a']) el.dispatchEvent(new FakeEvent('keydown', { key, bubbles: true, cancelable: true }))
    await pass(1500)
    expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
  })

  it('is answered only by a press: closed by code that closes whatever dialog is open, it is asked again', async () => {
    // another tool's Clear (its New on a page with nothing to lose, reached by the keyboard) closes
    // whatever dialog is open. Before: the question went away by itself, its Open told "do not open"
    for (const at of [0, 100, 300, 600, 2000]) {
      const t = makeTool('sfari')
      const other = makeTool('easi')
      other.basin.delin = null
      const a = ask(t, 'saved.json')
      await pass(at)
      other.input('nav_new', 1)
      await pass(250)
      expect(a.state(), `Clear ${at} ms after`).toBe('waiting')
      await pass(2000)
      expect([up(), a.state(), t.replaceAsked?.shown], `Clear ${at} ms after`).toEqual([QUESTION, 'waiting', true])
      button('Open the file').click()
      await pass(1000)
      expect([up(), a.state()], `Clear ${at} ms after`).toEqual([null, 'open the file'])
    }
    // "Open the file" pressed while the question is being closed that way is too late for that
    // question; it is asked again, and answered then
    const t = makeTool('sfari')
    const other = makeTool('easi')
    other.basin.delin = null
    const a = ask(t, 'saved.json')
    await pass(600)
    other.input('nav_new', 1)
    await pass(100)
    button('Open the file').click()
    await pass(1500)
    expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
    button('Cancel').click()
    await pass(1000)
    expect([up(), a.state()]).toEqual([null, 'do not open'])
    // the tool's own Clear ends its Open, as before: the question does not come back
    const u = makeTool('sfari')
    const b = ask(u, 'saved.json')
    await pass(600)
    u.input('clear_basin', 1)
    await pass(2000)
    expect([up(), b.state()]).toEqual([null, 'do not open'])
  })

  it('keeps nothing of an answer it did not take: asked again, it is answered afresh', async () => {
    // "Open the file" pressed, a dialog of the page during the closing, the question back; then a
    // second dialog of the page in its place with nothing pressed: still to be answered
    const t = makeTool()
    const a = ask(t, 'saved.json')
    await pass(600)
    button('Open the file').click()
    await pass(100)
    modalMod.showModal(dialogs.openedDialog(['The first.']))
    await pass(1000)
    button('OK').click()
    await pass(1000)
    expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
    modalMod.showModal(dialogs.openedDialog(['The second.']))
    await pass(1000)
    expect([up(), a.state()]).toEqual(['Opened with changes', 'waiting'])
    button('OK').click()
    await pass(1000)
    expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
    // closed now by code that closes whatever dialog is open (another tool's Clear): the "Open the file"
    // of its first showing is not what answers it. It is asked again
    const other = makeTool('sfari')
    other.basin.delin = null
    other.input('nav_new', 1)
    await pass(2000)
    expect([up(), a.state()]).toEqual([QUESTION, 'waiting'])
    button('Open the file').click()
    await pass(1000)
    expect([up(), a.state()]).toEqual([null, 'open the file'])
  })

  it('ends a report that was being prepared, as New\'s question does, and only when it asks', async () => {
    const t = makeTool('sfari')
    let ended = 0
    t.sfari = { cancelReport() { ended += 1 }, reset() {} }
    const a = ask(t, 'saved.json')
    await pass(600)
    expect([up(), ended]).toEqual([QUESTION, 1])
    button('Cancel').click()
    await pass(600)
    expect([a.state(), ended]).toEqual(['do not open', 1])
    // nothing unsaved: nothing is asked, and the report is Open's own to end when the file goes on the page
    t.unsaved = false
    ask(t, 'saved.json')
    await pass(600)
    expect([up(), ended]).toEqual([null, 1])
  })

  it('of two Opens that reach it together, the first is ended and the second asks', async () => {
    const t = makeTool()
    const a = ask(t, 'first.json')
    const b = ask(t, 'second.json')
    await pass(300)
    button('Open the file').click()                     // pressed on the ended question, which is the one on the page
    await pass(100)
    expect([a.state(), b.state()]).toEqual(['do not open', 'waiting'])
    await pass(1500)
    expect(shownDialog()?.body).toContain('Opening second.json replaces')
    button('Open the file').click()
    await pass(1500)
    expect([b.state(), up()]).toEqual(['open the file', null])
    // a second file's question while a dialog of the page stands in the first one's place: the first is
    // ended, the page's dialog is left alone, and the second asks once it is closed
    const u = makeTool()
    const c = ask(u, 'first.json')
    await pass(600)
    modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
    await pass(600)
    const d = ask(u, 'second.json')
    await pass(1500)
    expect([up(), c.state(), d.state()]).toEqual(['Opened with changes', 'do not open', 'waiting'])
    button('OK').click()
    await pass(1000)
    expect(shownDialog()?.body).toContain('Opening second.json replaces')
    button('Cancel').click()
    await pass(1000)
    expect([up(), d.state(), backdrops()]).toEqual([null, 'do not open', 0])
  })

  it('waits for About or Help to close, and leaves no backdrop over the page', async () => {
    const t = makeTool()
    appDialogs.showInfo('easi', 'about')                // the header's About (src/app/dialogs.ts)
    await pass(600)
    expect(backdrops()).toBe(1)
    const about = shownDialog()!.title
    const a = ask(t, 'saved.json')                      // a file chosen just before About was pressed has now passed its checks
    await pass(600)
    // About is still what is on the page
    expect([up(), a.state(), backdrops()]).toEqual([about, 'waiting', 1])
    button('Close').click()
    await pass(1000)
    expect([up(), backdrops()]).toEqual([QUESTION, 1])
    button('Cancel').click()
    await pass(1000)
    expect([up(), a.state(), backdrops()]).toEqual([null, 'do not open', 0])
  })
})

describe("an Open's other dialogs, when another dialog takes their place", () => {
  it("brings a Draft's notice back, and what waited on it runs only when the Draft is accepted", async () => {
    // (before: nothing heard that the notice was replaced. A file's Open ended there, with nothing said)
    const NOTICE = 'Draft assessment'
    for (const open of [true, false]) {
      const t = makeTool('deep')
      let ran = 0
      t.throughDraftNotice(DRAFT, () => { ran += 1 }, open)
      await pass(600)
      expect(up()).toBe(NOTICE)
      modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
      await pass(1000)
      expect([up(), ran, !!t.draftPending], `a file's: ${open}`).toEqual(['Opened with changes', 0, true])
      button('OK').click()
      await pass(1000)
      expect([up(), ran], `a file's: ${open}`).toEqual([NOTICE, 0])
      // replaced a second time, and back again
      appDialogs.showInfo('deep', 'about')
      await pass(1000)
      button('Close').click()
      await pass(1000)
      expect([up(), ran], `a file's: ${open}`).toEqual([NOTICE, 0])
      button('Use the Draft').click()
      await pass(1000)
      expect([up(), ran, t.draftPending, backdrops()], `a file's: ${open}`).toEqual([null, 1, null, 0])
    }
    // Cancel pressed, and a dialog during its closing: the notice was answered, and does not come back
    let t = makeTool('deep')
    let ran = 0
    t.throughDraftNotice(DRAFT, () => { ran += 1 }, true)
    await pass(600)
    button('Cancel').click()
    await pass(100)
    modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
    await pass(1000)
    button('OK').click()
    await pass(1500)
    expect([up(), ran, t.draftPending]).toEqual([null, 0, null])
    // a cleared page while the notice waits to come back: it does not
    t = makeTool('deep')
    t.throughDraftNotice(DRAFT, () => { ran += 1 }, true)
    await pass(600)
    modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
    await pass(600)
    t.input('clear_basin', 1)
    await pass(2000)
    expect([up(), ran, t.draftPending]).toEqual([null, 0, null])
    // a file's notice that waits to come back is not taken over by the page's own (it would take the
    // page's Draft, and the file would never open)
    t = makeTool('deep')
    let file = 0
    let own = 0
    t.throughDraftNotice(DRAFT, () => { file += 1 }, true)
    await pass(600)
    modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
    await pass(600)
    expect(t.throughDraftNotice({ ...DRAFT, assessmentName: 'Another' }, () => { own += 1 })).toBe(false)
    await pass(600)
    expect(up()).toBe('Opened with changes')
    button('OK').click()
    await pass(1000)
    expect([up(), shownDialog()!.body.includes('North plan')]).toEqual([NOTICE, true])
    button('Use the Draft').click()
    await pass(1000)
    expect([file, own, up()]).toEqual([1, 0, null])
  })

  it('shows "Opened with changes" again, and what follows it runs once it was read', async () => {
    // (before: another tool's question that had waited for the same dialog took its place for good. What
    // Open left out was never said, and in DEEP the assessments that cover the site were never asked for)
    const t = makeTool('sfari')
    let then = 0
    t.sayOpened(['Open left a rating blank.'], () => { then += 1 })
    await pass(600)
    expect(up()).toBe('Opened with changes')
    const other = makeTool('easi')
    const a = ask(other, 'saved.json')                  // (it waits for the open dialog)
    await pass(600)
    expect(up()).toBe('Opened with changes')
    modalMod.showModal(dialogs.notOpenedDialog(['A dialog shown in its place.']))
    await pass(1000)
    expect([up(), then]).toEqual(['File not opened', 0])
    button('OK').click()
    await pass(1000)
    // both had waited for that dialog: each is shown, and each is read
    const seen: (string | null)[] = []
    for (let i = 0; i < 4 && up(); i++) {
      seen.push(up())
      button(up() === QUESTION ? 'Cancel' : 'OK').click()
      await pass(1000)
    }
    expect(seen.sort()).toEqual([QUESTION, 'Opened with changes'].sort())
    expect([then, a.state(), up(), backdrops()]).toEqual([1, 'do not open', null, 0])
    // OK pressed, and a dialog during its closing: it had been read, and what follows it runs
    then = 0
    t.sayOpened(['Open left a rating blank.'], () => { then += 1 })
    await pass(600)
    button('OK').click()
    await pass(100)
    modalMod.showModal(dialogs.notOpenedDialog(['A dialog shown in its place.']))
    await pass(1000)
    expect(then).toBe(1)
    button('OK').click()
    await pass(1500)
    expect([up(), then]).toEqual([null, 1])
    // the page holds another file since (tool.ts putOnPage), or none: it is not said again
    for (const change of [(u: any) => u.putOnPage(() => {}), (u: any) => u.input('clear_basin', 1)]) {
      then = 0
      t.sayOpened(['Open left a rating blank.'], () => { then += 1 })
      await pass(600)
      modalMod.showModal(dialogs.notOpenedDialog(['A dialog shown in its place.']))
      await pass(600)
      change(t)
      await pass(600)
      if (up()) button('OK').click()
      await pass(1500)
      expect([up(), then]).toEqual([null, 0])
    }
  })
})

describe('the dialog wrapper', () => {
  it("closes a dialog whose own button was pressed while it was still fading in (New's)", async () => {
    // (before: New's "Clear & start new" pressed at once cleared the page and left its dialog up)
    for (const at of [0, 100, 300, 450]) {
      modalMod.showModal(dialogs.newDialog('easi', 'the delineation'))
      await pass(at)
      modalMod.removeModal()
      await pass(1500)
      expect([up(), backdrops()], `told to close at ${at} ms`).toEqual([null, 0])
    }
    // told twice, it closes once; told with nothing open, nothing happens
    modalMod.showModal(dialogs.newDialog('easi', 'the delineation'))
    modalMod.removeModal()
    modalMod.removeModal()
    await pass(1500)
    expect(up()).toBe(null)
    expect(() => modalMod.removeModal()).not.toThrow()
  })

  it('leaves a later dialog alone when the one it was told to close was replaced meanwhile', async () => {
    modalMod.showModal(dialogs.newDialog('easi', 'the first'))
    await pass(100)
    modalMod.removeModal()                              // (pressed while the first fades in)
    modalMod.showModal(dialogs.notOpenedDialog(['The second.']))
    await pass(3000)
    expect([up(), backdrops()]).toEqual(['File not opened', 1])
  })

  it('shows a dialog in place of one at any moment of its fade, in or out, with nothing left of the old one', async () => {
    // (Bootstrap times its own next step for a dialog with the fade. For a dialog that is gone that step
    // wrote the word "null" into the page, or stopped on an error)
    // (the room Bootstrap makes on the page's right for the scroll bar it takes away: with the old
    // dialog's left on the page, the new one would take it for the page's own and put it back for good)
    const room = (): string => doc.body.style.getPropertyValue('padding-right')
    const settled = async (what: string): Promise<void> => {
      await pass(3000)
      expect([up(), backdrops(), locked(), doc.body.textContent.includes('null'), domErrors.splice(0)], what).toEqual(['File not opened', 1, 'hidden', false, []])
      button('OK').click()
      await pass(1500)
      expect([up(), backdrops(), locked(), room(), doc.body.classList.contains('modal-open')], what).toEqual([null, 0, '', '', false])
    }
    for (const at of [0, 50, 100, 149, 160, 200, 300, 400, 449, 460, 600]) {
      modalMod.showModal(dialogs.newDialog('easi', 'the first'))
      await pass(at)
      modalMod.showModal(dialogs.notOpenedDialog(['The second.']))
      await settled(`shown over one ${at} ms into its fade in`)
    }
    for (const at of [0, 100, 200, 299, 310, 350, 400, 449, 460]) {
      modalMod.showModal(dialogs.newDialog('easi', 'the first'))
      await pass(600)
      modalMod.removeModal()
      await pass(at)
      modalMod.showModal(dialogs.notOpenedDialog(['The second.']))
      await settled(`shown over one ${at} ms into its fade out`)
    }
  })

  it("leaves no error behind when a dialog that shakes is replaced in the middle of its shake (a Draft's notice)", async () => {
    // (a dialog that does not close on a click beside it or on Escape shakes for 0.6 s: Bootstrap's two
    // timed steps for that stopped on an error for a dialog replaced meanwhile)
    for (const [how, nudge] of [['a click beside', beside], ['Escape', escape]] as const) {
      for (const at of [0, 100, 250, 290, 310, 400, 590, 700]) {
        const t = makeTool('deep')
        t.throughDraftNotice(DRAFT, () => {})
        await pass(600)
        nudge()
        await pass(at)
        modalMod.showModal(dialogs.notOpenedDialog(['A dialog shown in its place.']))
        await pass(2000)
        expect([up(), domErrors.splice(0)], `${how}, replaced ${at} ms later`).toEqual(['File not opened', []])
        button('OK').click()
        await pass(1000)
        // (the notice was not answered: it is back, and is cancelled here)
        expect(up(), `${how}, replaced ${at} ms later`).toBe('Draft assessment')
        button('Cancel').click()
        await pass(1000)
        expect([up(), backdrops(), locked(), domErrors.splice(0)], `${how}, replaced ${at} ms later`).toEqual([null, 0, '', []])
      }
      // and the same for one that is closed by its own button in the middle of its shake
      for (const [label, at] of [['Cancel', 0], ['Cancel', 150], ['Cancel', 320], ['Use the Draft', 100], ['Use the Draft', 400]] as const) {
        const t = makeTool('deep')
        t.throughDraftNotice(DRAFT, () => {})
        await pass(600)
        nudge()
        await pass(at)
        button(label).click()
        await pass(2500)
        expect([up(), backdrops(), locked(), domErrors.splice(0)], `${how}, ${label} ${at} ms later`).toEqual([null, 0, '', []])
      }
    }
  })

  it('tells a dialog that another took its place, and never that it was hidden', async () => {
    const first = modalMod.showModal(dialogs.openedDialog(['The first.'])) as unknown as FakeElement
    const heard: string[] = []
    first.addEventListener('hidden.bs.modal', () => heard.push('hidden'))
    first.addEventListener(modalMod.REPLACED, () => heard.push('replaced'))
    await pass(600)
    modalMod.showModal(dialogs.openedDialog(['The second.']))
    await pass(2000)
    expect(heard).toEqual(['replaced'])
    expect(backdrops()).toBe(1)
  })

  it('runs what waits for no dialog once the dialog that took the open one\'s place has closed', async () => {
    let ran = 0
    modalMod.whenModalClosed(() => { ran += 1 })
    expect(ran).toBe(1)                                 // nothing open: at once
    modalMod.showModal(dialogs.openedDialog(['The first.']))
    await pass(600)
    modalMod.whenModalClosed(() => { ran += 1 })
    modalMod.showModal(dialogs.openedDialog(['The second.']))
    await pass(2000)
    expect(ran).toBe(1)                                 // the first never closed: the second took its place
    button('OK').click()
    await pass(1000)
    expect([ran, up()]).toEqual([2, null])
  })

  it("takes About's backdrop with it when a dialog is shown over About, and the page is let go when it closes", async () => {
    appDialogs.showInfo('sfari', 'help')
    await pass(600)
    expect(backdrops()).toBe(1)
    modalMod.showModal(dialogs.notOpenedDialog(['This is an EASI assessment. Open it in EASI.']))
    await pass(1000)
    expect([up(), backdrops(), locked()]).toEqual(['File not opened', 1, 'hidden'])
    button('OK').click()
    await pass(1000)
    // (before: About's backdrop stayed over the page and the header, with no dialog to close)
    expect([up(), backdrops(), locked(), doc.querySelectorAll('.modal').length]).toEqual([null, 0, '', 0])
  })

  it('shows About and Help as any other dialog: one over the other, and over a dialog that is open', async () => {
    modalMod.showModal(dialogs.newDialog('easi', 'the delineation'))
    await pass(100)
    appDialogs.showInfo('easi', 'about')
    await pass(1000)
    const about = up()
    expect([about !== 'Start a new assessment?' && !!about, backdrops(), doc.querySelectorAll('.modal').length]).toEqual([true, 1, 1])
    appDialogs.showInfo('easi', 'help')
    await pass(1000)
    expect([up() !== about && !!up(), backdrops(), doc.querySelectorAll('.modal').length]).toEqual([true, 1, 1])
    button('Close').click()
    await pass(1000)
    expect([up(), backdrops(), locked()]).toEqual([null, 0, ''])
  })
})
