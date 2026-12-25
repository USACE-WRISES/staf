// What Save tells the leave-page guard, and when (src/files/download.ts, src/session/guard.ts, and
// app/tool.ts saveText, which joins them): the saved work is what the file held, from the moment the
// browser has the file. A file that could not be made, or whose tab was closed before the file reached
// it, saved nothing, and the page goes on asking before it is left. The Shiny tools mark the work saved
// before the file is written, since there the server that marks it writes the file.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { notify } from '../src/app/notify'
import { send } from '../src/app/shim'

vi.mock('../src/app/notify', () => ({ notify: vi.fn(), removeNotification: vi.fn() }))
vi.mock('../src/app/shim', () => ({ send: vi.fn(() => true) }))

type Obj = Record<string, any>

class FakeElement {
  closest(_selector: string): unknown { return this }
}
/** A download link of the page. */
class FakeAnchor extends FakeElement {
  id = 'sfari-save_session'
  target = ''
  href = ''
  classList = { contains: () => false }
  getAttribute(_name: string): string | null { return null }
  setAttribute(name: string, value: string): void { if (name === 'href') this.href = value }
}

/** A page that keeps what was saved from it and from the tab it opened, and hands on its click listener. */
function page() {
  const saved: { name: string, from: string }[] = []
  const documentOf = (where: string): Obj => ({
    createElement: () => {
      const a: Obj = { style: {}, textContent: '', click() { saved.push({ name: a.download, from: where }) }, remove() {} }
      return a
    },
    body: { style: {}, textContent: '', appendChild() {}, replaceChildren(p: Obj) { this.textContent = p.textContent } },
    title: '',
  })
  let onClick: (e: Obj) => void = () => {}
  const doc: Obj = { ...documentOf('the page'), readyState: 'complete',
    addEventListener: (type: string, fn: (e: Obj) => void) => { if (type === 'click') onClick = fn } }
  const tab: Obj = { closed: false, document: documentOf('its tab'), close() { this.closed = true } }
  const click = (a: FakeAnchor) => {
    const e = { target: a, prevented: false, preventDefault() { this.prevented = true } }
    onClick(e)
    return e
  }
  return { doc, tab, saved, click }
}

/** Everything that waits on a promise has run. */
const settled = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }
const SAVE = { filename: 'sfari-assessment.json', mime: 'application/json' }

/** The downloads module on a page: ``popups`` false refuses the tab a download opens. */
async function onPage(popups = true, worker: Obj | null = null) {
  const p = page()
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('document', p.doc)
  vi.stubGlobal('window', { open: () => (popups ? p.tab : null), addEventListener() {} })
  vi.stubGlobal('Element', FakeElement)
  vi.stubGlobal('HTMLAnchorElement', FakeAnchor)
  if (worker) vi.stubGlobal('navigator', { serviceWorker: worker })
  const dl = await import('../src/files/download')
  await settled()
  return { ...p, dl }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(notify).mockClear()
})

describe('a download handed to the browser', () => {
  it('tells its maker once the file is saved from its tab, and not before it is made', async () => {
    const p = await onPage()
    const delivered = vi.fn()
    p.dl.registerDownload('sfari-save_session', { ...SAVE, build: async () => ({ data: '{"a":1}', delivered }) })
    const e = p.click(new FakeAnchor())
    expect(e.prevented).toBe(true)
    expect(delivered).not.toHaveBeenCalled()
    await settled()
    expect(p.saved).toEqual([{ name: 'sfari-assessment.json', from: 'its tab' }])
    expect(delivered).toHaveBeenCalledTimes(1)
    expect(p.tab.document.body.textContent).toBe('sfari-assessment.json is downloading. You can close this tab.')
  })

  it('tells it when the browser refuses the tab and the file is saved from the page', async () => {
    const p = await onPage(false)
    const delivered = vi.fn()
    p.dl.registerDownload('sfari-save_session', { ...SAVE, build: () => ({ data: new Uint8Array([123, 125]), delivered }) })
    p.click(new FakeAnchor())
    await settled()
    expect(p.saved).toEqual([{ name: 'sfari-assessment.json', from: 'the page' }])
    expect(delivered).toHaveBeenCalledTimes(1)
  })

  it('tells nothing when the tab was closed before the file was made: nothing was saved', async () => {
    const p = await onPage()
    const delivered = vi.fn()
    p.dl.registerDownload('sfari-save_session', { ...SAVE, build: async () => ({ data: '{}', delivered }) })
    p.click(new FakeAnchor())
    p.tab.closed = true
    await settled()
    expect(p.saved).toEqual([])
    expect(delivered).not.toHaveBeenCalled()
  })

  it('says so on the page and in the tab when the file could not be made, and saves nothing', async () => {
    const p = await onPage()
    p.dl.registerDownload('sfari-save_session', { ...SAVE, build: async () => { throw new Error('the entries could not be written') } })
    p.click(new FakeAnchor())
    await settled()
    expect(p.saved).toEqual([])
    expect(vi.mocked(notify).mock.calls.map((c) => c[0])).toEqual(['The file could not be made: the entries could not be written'])
    expect(p.tab.document.body.textContent).toBe('The file could not be made: the entries could not be written. You can close this tab.')
  })

  it('saves a file that has nothing to tell, and none when its maker gives none', async () => {
    const p = await onPage()
    p.dl.registerDownload('sfari-dl_csv', { filename: () => 'sfari-report.csv', mime: 'text/csv', build: () => 'a,b\n' })
    p.dl.registerDownload('sfari-save_session', { ...SAVE, build: () => null })
    const csv = new FakeAnchor()
    csv.id = 'sfari-dl_csv'
    p.click(csv)
    await settled()
    expect(p.saved).toEqual([{ name: 'sfari-report.csv', from: 'its tab' }])
    p.click(new FakeAnchor())
    await settled()
    expect(p.saved).toHaveLength(1)
    expect(p.tab.closed).toBe(true)
  })

  it('through the download worker: tells its maker when the tab that asked is answered, once', async () => {
    let onMessage: (e: Obj) => void = () => {}
    const worker = { addEventListener: (type: string, fn: (e: Obj) => void) => { if (type === 'message') onMessage = fn }, startMessages() {},
      register: () => Promise.resolve({ active: {} }) }
    const p = await onPage(true, worker)
    const delivered = vi.fn()
    p.dl.registerDownload('sfari-save_session', { ...SAVE, build: async () => ({ data: '{"a":1}', delivered }) })
    const a = new FakeAnchor()
    const e = p.click(a)
    // the link follows to the file's own address, in a tab of its own
    expect(e.prevented).toBe(false)
    expect(a.target).toBe('_blank')
    expect(a.href).toMatch(/^download\/[0-9a-f]{24}\/sfari-assessment\.json$/)
    await settled()
    // made, and not asked for yet: nothing is saved so far
    expect(delivered).not.toHaveBeenCalled()
    const token = a.href.split('/')[1]
    const posted: Obj[] = []
    const ask = (t: string) => onMessage({ data: { type: 'staf-download', token: t }, ports: [{ postMessage: (m: Obj) => posted.push(m) }] })
    ask('another-token')
    await settled()
    expect(posted).toEqual([{ has: false }])
    expect(delivered).not.toHaveBeenCalled()
    ask(token)
    await settled()
    // (only what a message can carry is sent: the file, and nothing to call)
    expect(Object.keys(posted[1])).toEqual(['name', 'mime', 'bytes'])
    expect([posted[1].name, posted[1].mime, new TextDecoder().decode(posted[1].bytes)]).toEqual(['sfari-assessment.json', 'application/json', '{"a":1}'])
    expect(delivered).toHaveBeenCalledTimes(1)
    // asked for again, the file is no longer here
    ask(token)
    await settled()
    expect(posted[2]).toEqual({ has: false })
    expect(delivered).toHaveBeenCalledTimes(1)
    expect(p.saved).toEqual([])
  })
})

describe('the leave-page guard', () => {
  it('holds as saved the work the file held, whatever was entered while the file was on its way', async () => {
    const { stateFingerprint, UnsavedGuard } = await import('../src/session/guard')
    const told = () => vi.mocked(send).mock.calls.filter((c) => c[0] === 'staf-unsaved').map((c) => (c[1] as Obj).dirty)
    vi.mocked(send).mockClear()
    let work = ['a']
    const guard = new UnsavedGuard('sfari', () => stateFingerprint(work))
    guard.markSaved()                               // a file opened
    expect(told()).toEqual([false])
    work = ['a', 'b']
    guard.check()
    expect(told()).toEqual([false, true])
    // Save is pressed: the file holds a and b. One more entry while the file is on its way
    const held = stateFingerprint(work)
    work = ['a', 'b', 'c']
    guard.check()
    // the browser has the file: what it holds is saved, and the entry made since is not
    guard.markSavedAs(held)
    expect(told()).toEqual([false, true])
    // saved again, with nothing entered meanwhile
    guard.markSavedAs(stateFingerprint(work))
    expect(told()).toEqual([false, true, false])
    // a Save that never reaches the browser tells the guard nothing: the page goes on asking
    work = ['a', 'b', 'c', 'd']
    guard.check()
    expect(told()).toEqual([false, true, false, true])
  })
})
