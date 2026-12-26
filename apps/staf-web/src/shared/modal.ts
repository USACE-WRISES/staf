// Shiny's modal_show and modal_remove: a ui.modal (shinyui.ts) in Shiny's wrapper, shown with
// Bootstrap's Modal; a dialog shown over an open one replaces it, as Shiny's does. Every dialog of the
// app is shown here, About, Help and the basin's "Watershed not available" too: there is one open
// dialog and one place that knows which, so a dialog that is replaced is always told, and what waits
// for no dialog sees every one of them.
import Modal from 'bootstrap/js/dist/modal'
import { outputHtml, type Tag, type TagList } from '../app/htm'

let current: { el: HTMLElement, modal: Modal, shown: boolean } | null = null

/** The event a dialog hears when another is shown in its place: its ``hidden.bs.modal`` never comes, so
 * what waits on it for an answer listens for this too. */
export const REPLACED = 'replaced.staf.modal'

/** A dialog's Modal done with. Bootstrap times its own next steps for a dialog with the fades, and a
 * step still to come would run on a dialog that is gone: it would write the word "null" into the page
 * (a dialog replaced while it appears), or stop on an error half way through taking the page's scroll
 * lock off under the dialog shown since. Each of those steps is given nothing to do (set once the
 * dialog is disposed, which empties everything it held). The last two are for the shake of a dialog
 * that does not close on a click beside it or on Escape (a Draft's notice), which can outlast the
 * dialog also when it closes by its own button: its timed steps find an element that is in no page,
 * and queue nothing more. */
function retire(modal: Modal): void {
  modal.dispose()
  const gone = modal as unknown as Record<string, unknown>
  for (const step of ['_showElement', '_hideModal', '_resetAdjustments', '_queueCallback']) gone[step] = () => {}
  gone._config = { focus: false }
  gone._scrollBar = { reset() {} }
  gone._element = document.createElement('div')
}

/** A dialog taken off the page at once with its backdrop, no fade: another takes its place. */
function drop(modal: Modal): void {
  retire(modal)
  document.querySelectorAll('.modal-backdrop').forEach((b) => b.remove())
  document.body.classList.remove('modal-open')
  document.body.style.removeProperty('overflow')
  document.body.style.removeProperty('padding-right')
}

/** ui.modal_show: the dialog in Shiny's wrapper, replacing any open one; returns its element. */
export function showModal(tag: Tag | TagList): HTMLElement {
  return showModalHtml(outputHtml(tag))
}

/** The same for a dialog given as its markup, a ``#shiny-modal`` element (About and Help, the basin's
 * choice). */
export function showModalHtml(html: string): HTMLElement {
  const wrapper = document.getElementById('shiny-modal-wrapper') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'shiny-modal-wrapper' }))
  const old = current
  if (old) {
    // a modal shown over an open one replaces it, as Shiny's does (no second backdrop)
    current = null
    drop(old.modal)
  }
  wrapper.innerHTML = html
  const el = wrapper.querySelector<HTMLElement>('#shiny-modal')!
  const m = new Modal(el)
  const mine = { el, modal: m, shown: false }
  current = mine
  el.addEventListener('shown.bs.modal', () => { mine.shown = true }, { once: true })
  el.addEventListener('hidden.bs.modal', () => {
    if (current?.el === el) {
      current = null
      retire(m)
      wrapper.innerHTML = ''
    }
  })
  m.show()
  // (once this one is the open dialog: what waited on the replaced one can wait on this one)
  old?.el.dispatchEvent(new Event(REPLACED))
  return el
}

/** ui.modal_remove: the open dialog closes, whichever it is (a caller that can come late checks that its
 * own dialog is still the one on the page). Bootstrap ignores a hide while a dialog is still fading in,
 * so a button pressed the moment its dialog appears would leave the dialog up: such a dialog is hidden
 * once it has been shown. (The buttons Bootstrap closes a dialog with by itself, Cancel, OK, Close, and
 * Escape, are still its own: pressed in that half second they do nothing, and are pressed again. Open's
 * question takes its own: tool.ts confirmReplace.) */
export function removeModal(): void {
  const c = current
  if (!c) return
  if (c.shown) c.modal.hide()
  else c.el.addEventListener('shown.bs.modal', () => { if (current === c) c.modal.hide() }, { once: true })
}

/** Run ``fn`` once no dialog is open: now, or when the open one has finished closing. A dialog shown
 * while another is still closing would replace it in the middle of its fade. The dialog that takes the
 * open one's place meanwhile counts too: ``fn`` then waits for that one. */
export function whenModalClosed(fn: () => void): void {
  const open = current?.el
  if (!open) {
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
  open.addEventListener('hidden.bs.modal', then(false), { once: true })
  open.addEventListener(REPLACED, then(true), { once: true })
}
