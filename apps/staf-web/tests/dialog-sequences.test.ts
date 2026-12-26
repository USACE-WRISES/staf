// The app's dialogs over sequences drawn at random, on Bootstrap 5.3.8's own Modal (fake-dom.ts) with the
// app's own shared/modal.ts, session/dialogs.ts, app/dialogs.ts (About, Help) and Tool's own
// confirmReplace / input / clear: files that pass their checks at any moment in two tools, every button a
// person can press on the dialog that is up, Escape, a click beside, dialogs the page raises by itself at
// any moment, and New, Clear, About and Help at any moment (the keyboard reaches the header and the pane
// until a dialog holds the focus), with time passing by amounts that fall on every part of a fade.
//
// modal.test.ts holds each case by name. This holds what no list of cases can: after any sequence,
// with everything then closed as a person would close it,
//   * every Open was told once whether to open its file, and none was left waiting;
//   * an Open was told "open the file" only by a press of "Open the file" on its own question that no
//     Cancel, Escape or click beside that question took back;
//   * an Open was told "do not open" only for a reason: such a press on its question, its tool's page
//     cleared, or a later file of its tool asked about;
//   * a question that is up at rest is for an Open that still waits, and names its file;
//   * nothing is left over the page: no dialog, no backdrop, the page let go, nothing a listener threw.
// STAF_SEQUENCES (default 300) sequences are drawn from STAF_SEQUENCE_SEED (default 20261226): a failure
// names the sequence's own seed and lists its steps, so it can be run again alone.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { domErrors, type FakeDocument, type FakeElement, FakeEvent, installPage } from './fake-dom'

vi.mock('../src/app/notify', () => ({ notify() { return 'n' }, removeNotification() {} }))

let Tool: any
let modalMod: typeof import('../src/shared/modal')
let dialogs: typeof import('../src/session/dialogs')
let appDialogs: typeof import('../src/app/dialogs')
let doc: FakeDocument
const tools: Record<string, any> = {}
const QUESTION = 'Open this file?'
/** what the sequence under way notes when a tool's page is cleared (New's "Clear & start new") */
let cleared: ((tool: string) => void) | null = null
const N = Number(process.env.STAF_SEQUENCES || 300)
const SEED = Number(process.env.STAF_SEQUENCE_SEED || 20261226)

beforeAll(async () => {
  doc = installPage((n, v) => vi.stubGlobal(n, v))
  ;({ Tool } = await import('../src/app/tool'))
  modalMod = await import('../src/shared/modal')
  dialogs = await import('../src/session/dialogs')
  appDialogs = await import('../src/app/dialogs')
  // the page's own click listener for the dialogs' buttons (src/app/main.ts ACTIONS: New's and the question's)
  doc.addEventListener('click', (e: FakeEvent) => {
    const el: FakeElement | null = e.target?.closest?.('button[id], a[id]') ?? null
    const m = el && /^(easi|sfari|deep)-(confirm_new|confirm_open)$/.exec(el.id)
    if (!m) return
    if (m[2] === 'confirm_new') cleared?.(m[1])
    tools[m[1]]?.input(m[2], Date.now())
  })
  vi.useFakeTimers()
}, 120_000)
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A tool with unsaved work on its page, without the page (as modal.test.ts makes one). */
function makeTool(key: string): any {
  const t: any = Object.create(Tool.prototype)
  Object.assign(t, { key, step: 'assess', data: { src: {} }, covering: [], selectedRef: null, loaded: null, draftAccepted: false, draftPending: null,
    draftAskedFor: null, resolveGen: 0, openGen: 0, pageEpoch: 0, draftsShown: false, regions: null, regionSource: null, coveringShown: [], focusOnce: false,
    linkRead: false, linkedAssessment: null, easi: null, sfari: null, deep: null })
  t.basin = { delin: { delineation: { gnis_name: 'Page Brook' } }, invalidate() {} }
  t.identify = { clear() {} }
  t.guard = { markSaved() {}, soon() {}, dirty: () => true }
  t.setStep = (step: string) => { t.step = step }
  tools[key] = t
  return t
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const flat = (e: FakeElement | null) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '')
const dialogsOn = (): FakeElement[] => doc.querySelectorAll('.modal')
const titleOf = (el: FakeElement | null) => (el ? flat(el.querySelector('.modal-title')) : null)
const backdrops = (): number => doc.querySelectorAll('.modal-backdrop').length

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}
// (the fades: 0.15 s for a backdrop and for a dialog's own, 0.3 s for its box; the times fall before,
// on and after each)
const TIMES = [1, 20, 60, 100, 150, 154, 156, 160, 200, 300, 304, 306, 310, 320, 400, 459, 461, 470, 600, 900]

/** An Open that asked: what it was told, and what the person and the page did about it meanwhile. */
interface Asked {
  tool: string, name: string, state: () => string, told: () => number
  /** the showings of its question on which "Open the file" was pressed, and on which it was dismissed */
  openOn: Set<FakeElement>, dismissedOn: Set<FakeElement>
  /** its tool's page was cleared, or a later file of its tool asked, while it waited */
  cleared: boolean, superseded: boolean
}

/** The page emptied for the next sequence (whatever the last one left is its own finding, taken before). */
async function emptyPage(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await pass(2000)
    const open = doc.querySelectorAll('#shiny-modal')
    if (!open.length) break
    for (const m of open) m.querySelector('[data-bs-dismiss="modal"]')?.click()
  }
  for (const w of doc.querySelectorAll('#shiny-modal-wrapper')) w.remove()
  for (const b of doc.querySelectorAll('.modal-backdrop')) b.remove()
  doc.body.classList.remove('modal-open')
  doc.body.style.removeProperty('overflow')
  doc.body.style.removeProperty('padding-right')
  for (const k of Object.keys(tools)) delete tools[k]
  await pass(2000)
  domErrors.splice(0)
}

/** One sequence; returns what went wrong (empty: nothing), with the steps taken. */
async function sequence(seed: number, steps_: number): Promise<{ wrong: string[], steps: string[] }> {
  const rand = rng(seed)
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]
  const ts: Record<string, any> = { easi: makeTool('easi'), sfari: makeTool('sfari') }
  const asks: Asked[] = []
  const steps: string[] = []
  let files = 0
  /** the dialog a person can reach (there is one wrapper, so one dialog; more would be a fault) */
  const top = (): FakeElement | null => {
    const all = dialogsOn().filter((el) => el.style.display !== 'none')
    return all[all.length - 1] ?? null
  }
  const mine = (el: FakeElement): Asked | undefined => {
    const body = flat(el.querySelector('.modal-body'))
    return asks.find((a) => body.includes(`Opening ${a.name} replaces`) && !!el.querySelector(`#${a.tool}-confirm_open`))
  }
  const dismissed = (el: FakeElement | null): void => {
    const q = el && titleOf(el) === QUESTION ? mine(el) : undefined
    if (q && el) q.dismissedOn.add(el)
  }
  cleared = (tool) => { for (const a of asks) if (a.tool === tool && a.told() === 0) a.cleared = true }
  for (let i = 0; i < steps_; i++) {
    const r = rand()
    const el = top()
    if (r < 0.16) {
      const tool = pick(['easi', 'easi', 'sfari'])
      const name = `file-${++files}.json`
      let state = 'waiting'
      let told = 0
      for (const a of asks) if (a.tool === tool && a.told() === 0) a.superseded = true
      void ts[tool].confirmReplace(name).then((yes: boolean) => {
        told += 1
        state = yes ? 'open the file' : 'do not open'
      })
      asks.push({ tool, name, state: () => state, told: () => told, openOn: new Set(), dismissedOn: new Set(), cleared: false, superseded: false })
      steps.push(`a file of ${tool} passes its checks (${name})`)
    } else if (r < 0.40 && el) {
      const b = pick(el.querySelectorAll('.modal-footer button'))
      const label = b.textContent.trim()
      const q = titleOf(el) === QUESTION ? mine(el) : undefined
      if (q && label === 'Open the file') q.openOn.add(el)
      if (q && label === 'Cancel') q.dismissedOn.add(el)
      steps.push(`"${label}" pressed on "${titleOf(el)}"${q ? ` (${q.name})` : ''}`)
      b.click()
    } else if (r < 0.46 && el) {
      steps.push(`Escape on "${titleOf(el)}"`)
      dismissed(el)
      el.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    } else if (r < 0.50 && el) {
      steps.push(`a click beside "${titleOf(el)}"`)
      dismissed(el)
      el.dispatchEvent(new FakeEvent('mousedown', { bubbles: true, cancelable: true }))
      el.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }))
    } else if (r < 0.60) {
      steps.push('the page raises a dialog of its own')
      modalMod.showModal(dialogs.openedDialog(["A dialog of the page's own."]))
    } else if (r < 0.63) {
      const tool = pick(['easi', 'sfari'])
      steps.push(`New pressed in the header of ${tool}`)
      ts[tool].input('nav_new', 1)
    } else if (r < 0.66) {
      const tool = pick(['easi', 'sfari'])
      steps.push(`Clear pressed in the pane of ${tool}`)
      cleared(tool)
      ts[tool].input('clear_basin', 1)
    } else if (r < 0.72) {
      const which = pick(['about', 'help'] as const)
      steps.push(`${which} opened from the header`)
      appDialogs.showInfo(pick(['easi', 'sfari']) as any, which)
    } else {
      const ms = pick(TIMES)
      steps.push(`${ms} ms pass`)
      await pass(ms)
    }
    for (const a of asks) if (a.told() > 1) return { wrong: [`an Open was told ${a.told()} times (${a.name})`], steps }
    if (dialogsOn().length > 1) return { wrong: [`${dialogsOn().length} dialogs are on the page at once`], steps }
  }
  // everything closed as a person would close it: the dialog that is up, by its closing button
  const wrong: string[] = []
  for (let i = 0; i < 40; i++) {
    await pass(1200)
    const el = top()
    if (!el) break
    if (titleOf(el) === QUESTION) {
      const q = mine(el)
      if (!q) wrong.push('a question is up that names no file that was chosen')
      else if (q.state() !== 'waiting') wrong.push(`a question is up for an Open that was already told (${q.name}: ${q.state()})`)
      dismissed(el)
    }
    el.querySelector('[data-bs-dismiss="modal"]')?.click()
  }
  await pass(3000)
  for (const a of asks) {
    if (a.told() === 0) wrong.push(`an Open was never answered (${a.tool}, ${a.name})`)
    if (a.told() > 1) wrong.push(`an Open was told ${a.told()} times (${a.name})`)
    if (a.state() === 'open the file' && ![...a.openOn].some((el) => !a.dismissedOn.has(el))) {
      wrong.push(`an Open was told to open with no press of "Open the file" that stood (${a.name})`)
    }
    if (a.state() === 'do not open' && !a.dismissedOn.size && !a.cleared && !a.superseded) {
      wrong.push(`an Open was told not to open with nothing to say so: no press, no cleared page, no later file (${a.name})`)
    }
  }
  const left = dialogsOn().map(titleOf)
  if (left.length) wrong.push(`a dialog is left: ${JSON.stringify(left)}`)
  if (backdrops()) wrong.push(`${backdrops()} backdrop(s) left`)
  if (doc.body.style.getPropertyValue('overflow')) wrong.push('the page is still held still')
  if (doc.body.style.getPropertyValue('padding-right')) wrong.push("the room made for the page's scroll bar is left")
  const errors = domErrors.splice(0)
  if (errors.length) wrong.push(`a listener threw: ${errors[0]}`)
  if (doc.body.textContent.includes('null')) wrong.push('"null" is written into the page')
  for (const t of Object.values(ts)) if (t.replaceAsked) wrong.push(`${t.key} still holds a question that waits`)
  cleared = null
  return { wrong, steps }
}

describe('the dialogs over sequences drawn at random', () => {
  it(`${N} sequences: every Open is answered once, by its own button, and nothing is left over the page`, async () => {
    const bad: string[] = []
    for (let i = 0; i < N && bad.length < 3; i++) {
      const { wrong, steps } = await sequence(SEED + i, 16)
      if (wrong.length) bad.push([`sequence ${SEED + i}: ${wrong.join('; ')}`, ...steps.map((s) => '    ' + s)].join('\n'))
      await emptyPage()
    }
    expect(bad.join('\n')).toBe('')
  }, 1_200_000)
})
