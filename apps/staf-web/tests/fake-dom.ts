// A page small enough to hold in a test and whole enough for Bootstrap 5.3.8's own Modal to run on it
// (node_modules/bootstrap/js/dist/modal.js, unchanged): elements with classes, attributes, a tree, events
// that bubble, and the few selectors the modal and src/shared/modal.ts ask for. Transitions are told by
// getComputedStyle as the page's stylesheet has them (page/css/shiny/bootstrap.min.css:
// ".fade{transition:opacity 0.15s linear}", ".modal.fade .modal-dialog{...transition:transform 0.3s ease-out}"),
// and Bootstrap times them with setTimeout, so a test's clock moves them.
//
// A stand-in for the tests that run the app's dialogs as a browser runs them (modal.test.ts,
// easi-open-page.test.ts): nothing in the app reads it.

export const domErrors: string[] = []

export class FakeEvent {
  type: string
  bubbles: boolean
  cancelable: boolean
  defaultPrevented = false
  target: any = null
  key?: string
  constructor(type: string, init: { bubbles?: boolean, cancelable?: boolean, key?: string } = {}) {
    this.type = type
    this.bubbles = !!init.bubbles
    this.cancelable = !!init.cancelable
    if (init.key !== undefined) this.key = init.key
  }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation(): void {}
}

const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link'])
const decode = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

interface Compound { tag: string | null, id: string | null, classes: string[], attrs: [string, string, string | null][] }

function compound(text: string): Compound {
  const c: Compound = { tag: null, id: null, classes: [], attrs: [] }
  let rest = text
  const tag = /^[a-zA-Z][\w-]*/.exec(rest)
  if (tag) {
    c.tag = tag[0].toUpperCase()
    rest = rest.slice(tag[0].length)
  }
  while (rest) {
    let m = /^#([\w-]+)/.exec(rest)
    if (m) { c.id = m[1]; rest = rest.slice(m[0].length); continue }
    m = /^\.([\w-]+)/.exec(rest)
    if (m) { c.classes.push(m[1]); rest = rest.slice(m[0].length); continue }
    m = /^\[([\w-]+)(?:(\^?=)"([^"]*)")?\]/.exec(rest)
    if (m) { c.attrs.push([m[1], m[2] ?? '', m[3] ?? null]); rest = rest.slice(m[0].length); continue }
    throw new Error(`fake-dom: a selector it does not read: ${text}`)
  }
  return c
}

function matchesCompound(el: FakeElement, c: Compound): boolean {
  if (c.tag && el.tagName !== c.tag) return false
  if (c.id && el.id !== c.id) return false
  if (!c.classes.every((k) => el.classList.contains(k))) return false
  return c.attrs.every(([name, op, value]) => {
    const got = el.getAttribute(name)
    if (got === null) return false
    if (op === '=') return got === value
    if (op === '^=') return got.startsWith(value ?? '')
    return true
  })
}

function matchesOne(el: FakeElement, selector: string): boolean {
  const parts = selector.trim().split(/\s+/).map(compound)
  let node: FakeElement | null = el
  if (!matchesCompound(el, parts[parts.length - 1])) return false
  for (let i = parts.length - 2; i >= 0; i--) {
    node = node!.parentNode
    while (node && !matchesCompound(node, parts[i])) node = node.parentNode
    if (!node) return false
  }
  return true
}

class ClassList {
  constructor(private el: FakeElement) {}
  private get(): string[] { return (this.el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean) }
  private set(list: string[]): void { this.el.attrs.set('class', list.join(' ')) }
  add(...names: string[]): void { const l = this.get(); for (const n of names) if (!l.includes(n)) l.push(n); this.set(l) }
  remove(...names: string[]): void { this.set(this.get().filter((n) => !names.includes(n))) }
  contains(name: string): boolean { return this.get().includes(name) }
  toggle(name: string): void { if (this.contains(name)) this.remove(name); else this.add(name) }
}

function makeStyle(): Record<string, any> {
  const style: Record<string, any> = {}
  Object.defineProperties(style, {
    setProperty: { value(k: string, v: string) { style[k] = v } },
    getPropertyValue: { value(k: string) { return style[k] ?? '' } },
    removeProperty: { value(k: string) { delete style[k] } },
  })
  return style
}

export class FakeElement {
  nodeType = 1
  tagName: string
  parentNode: FakeElement | null = null
  nodes: (FakeElement | string)[] = []
  attrs = new Map<string, string>()
  dataset: Record<string, string> = {}
  style = makeStyle()
  classList = new ClassList(this)
  scrollTop = 0
  scrollHeight = 0
  clientWidth = 1024
  clientHeight = 768
  offsetHeight = 0
  value = ''
  private handlers: { type: string, fn: (e: any) => void, once: boolean }[] = []

  constructor(tag: string) { this.tagName = tag.toUpperCase() }

  get children(): FakeElement[] { return this.nodes.filter((n): n is FakeElement => typeof n !== 'string') }
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null }
  get id(): string { return this.attrs.get('id') ?? '' }
  set id(v: string) { this.attrs.set('id', v) }
  get className(): string { return this.attrs.get('class') ?? '' }
  set className(v: string) { this.attrs.set('class', v) }

  getAttribute(name: string): string | null { return this.attrs.has(name) ? this.attrs.get(name)! : null }
  hasAttribute(name: string): boolean { return this.attrs.has(name) }
  setAttribute(name: string, value: unknown): void {
    this.attrs.set(name, String(value))
    if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(value)
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name)
    if (name.startsWith('data-')) delete this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]
  }

  append(...nodes: FakeElement[]): void { for (const n of nodes) this.appendChild(n) }
  appendChild<T extends FakeElement>(node: T): T {
    node.remove()
    node.parentNode = this
    this.nodes.push(node)
    return node
  }
  remove(): void {
    const p = this.parentNode
    if (!p) return
    p.nodes = p.nodes.filter((n) => n !== this)
    this.parentNode = null
  }
  contains(other: FakeElement | null): boolean {
    for (let n = other; n; n = n.parentNode) if (n === this) return true
    return false
  }
  get isConnected(): boolean {
    let n: FakeElement = this
    while (n.parentNode) n = n.parentNode
    return n.tagName === '#DOCUMENT'
  }

  private descendants(out: FakeElement[] = []): FakeElement[] {
    for (const c of this.children) {
      out.push(c)
      c.descendants(out)
    }
    return out
  }
  matches(selector: string): boolean { return selector.split(',').some((s) => matchesOne(this, s)) }
  closest(selector: string): FakeElement | null {
    for (let n: FakeElement | null = this; n; n = n.parentNode) if (n.tagName !== '#DOCUMENT' && n.matches(selector)) return n
    return null
  }
  querySelectorAll(selector: string): FakeElement[] { return this.descendants().filter((el) => el.matches(selector)) }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null }

  get textContent(): string { return this.nodes.map((n) => (typeof n === 'string' ? n : n.tagName === 'SCRIPT' ? '' : n.textContent)).join('') }
  set textContent(v: string) { this.clear(); this.nodes = [v] }
  private clear(): void {
    for (const c of this.children) c.parentNode = null
    this.nodes = []
  }
  get innerHTML(): string { return this.html }
  private html = ''
  set innerHTML(html: string) {
    this.clear()
    this.html = html
    let at: FakeElement = this
    const re = /<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:\s+[^\s=>\/]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(html))) {
      if (m[1]) {
        if (at !== this && at.tagName === m[1].toUpperCase()) at = at.parentNode!
      } else if (m[2]) {
        const el = new FakeElement(m[2])
        for (const a of (m[3] ?? '').matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) el.setAttribute(a[1], decode(a[2] ?? ''))
        el.parentNode = at
        at.nodes.push(el)
        if (el.tagName === 'SCRIPT') {
          // (a script's text is its own: taken whole, and never run)
          const end = html.indexOf('</script>', re.lastIndex)
          el.nodes = [html.slice(re.lastIndex, end < 0 ? html.length : end)]
          re.lastIndex = end < 0 ? html.length : end + '</script>'.length
        } else if (!VOID.has(m[2].toLowerCase())) at = el
      } else if (m[4]) at.nodes.push(decode(m[4]))
    }
  }

  addEventListener(type: string, fn: (e: any) => void, opts?: boolean | { once?: boolean }): void {
    this.handlers.push({ type, fn, once: typeof opts === 'object' && !!opts?.once })
  }
  removeEventListener(type: string, fn: (e: any) => void): void {
    this.handlers = this.handlers.filter((h) => !(h.type === type && h.fn === fn))
  }
  /** the listeners of this element for an event's type, each once where it asked so; what one throws is
   * kept (domErrors), as a browser reports it and goes on */
  private fire(evt: FakeEvent): void {
    for (const h of [...this.handlers]) {
      if (h.type !== evt.type || !this.handlers.includes(h)) continue
      if (h.once) this.handlers.splice(this.handlers.indexOf(h), 1)
      try {
        h.fn.call(this, evt)
      } catch (err) {
        domErrors.push(`${evt.type}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }
  dispatchEvent(evt: FakeEvent): boolean {
    if (!evt.target) evt.target = this
    for (let n: FakeElement | null = this; n; n = n.parentNode) {
      n.fire(evt)
      if (!evt.bubbles) break
    }
    return !evt.defaultPrevented
  }
  /** a person's click: the event, bubbling to the document */
  click(): void { this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true })) }
  focus(): void {}
  getClientRects(): unknown[] { return [1] }
}

export class FakeDocument extends FakeElement {
  documentElement = new FakeElement('html')
  body = new FakeElement('body')
  readyState = 'complete'
  constructor() {
    super('#document')
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
  }
  createElement(tag: string): FakeElement { return new FakeElement(tag) }
  getElementById(id: string): FakeElement | null { return this.querySelectorAll(`#${id}`)[0] ?? null }
}

/** What the page's stylesheet gives an element's transition, as Bootstrap reads it. ``motion`` false: a
 * browser told to reduce motion (the stylesheet's own rule then: "transition:none"). */
export function computedStyle(motion: () => boolean) {
  return (el: FakeElement) => {
    const seconds = !motion() ? 0 : el.classList.contains('modal-dialog') ? 0.3 : el.classList.contains('fade') ? 0.15 : 0
    return { transitionDuration: `${seconds}s`, transitionDelay: '0s', getPropertyValue: (p: string) => (p === 'visibility' ? 'visible' : '0px') }
  }
}

/** The globals Bootstrap and the app's modules read, on a new page. Returns the page. */
export function installPage(stub: (name: string, value: unknown) => void, motion: () => boolean = () => true): FakeDocument {
  const doc = new FakeDocument()
  domErrors.length = 0
  stub('document', doc)
  stub('window', globalThis)
  stub('Element', FakeElement)
  stub('Event', FakeEvent)
  stub('Node', class { static ELEMENT_NODE = 1 })
  // (the page's listeners ask what kind of element was pressed: none here is a link, and a button is told by its tag)
  stub('HTMLElement', FakeElement)
  stub('HTMLAnchorElement', class {})
  stub('HTMLButtonElement', class {})
  stub('getComputedStyle', computedStyle(motion))
  stub('innerWidth', 1024)
  stub('addEventListener', () => {})
  stub('removeEventListener', () => {})
  stub('devicePixelRatio', 1)
  stub('screen', { deviceXDPI: 96, logicalXDPI: 96 })
  return doc
}
