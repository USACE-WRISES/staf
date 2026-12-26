// The header's New: its question while there is work to lose (staf_workbook web.new_dialog), the same
// in every tool; each tool names what it clears (CLEARS) and decides whether there is anything to lose.
import { h, HTML, type Tag, TagList } from '../app/htm'
import type { ToolKey } from '../app/markup'
import { actionButton, modal, modalButton } from '../shared/shinyui'

/** What each tool's New clears (each app.py _new_assessment / _new_analysis). */
export const CLEARS: Record<ToolKey, string> = {
  easi: 'the delineation, the screening and every rating, note and observation',
  sfari: 'the delineation and every score, note and photo',
  deep: 'the delineation, the chosen assessment and every measured value',
}

/** markdown's escape of plain text in a paragraph */
const md = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** new_dialog: "Start a new assessment?", Cancel and "Clear & start new" (``confirm_new``). */
export function newDialog(ns: string, clears: string): Tag {
  const text = `<p>Clear ${md(clears)} and start a new assessment? Use <strong>Save</strong> first if you want to keep it.</p>\n`
  return modal(new HTML(text), {
    title: 'Start a new assessment?', easyClose: true,
    footer: new TagList(modalButton('Cancel'), actionButton(`${ns}-confirm_new`, 'Clear & start new', 'btn-danger')),
  })
}

/** Open's question while the page holds unsaved work: "Open this file?", Cancel and "Open the file"
 * (``confirm_open``). It names the tool (the question can come up after another tool was switched to),
 * the chosen file and what goes (``clears``: what the tool's New clears). The web app's own: the Shiny
 * tools put the file in place of the work with nothing asked. */
export function replaceDialog(ns: ToolKey, name: string, clears: string): Tag {
  // (a long name with nothing to break it at would run out of the dialog)
  const file = name ? `<strong class="text-break">${md(name)}</strong>` : 'the file'
  const text = `<p>${ns.toUpperCase()} holds work that is not saved. Opening ${file} replaces ${md(clears)}. `
    + 'To keep that work, cancel and use <strong>Save</strong> first.</p>\n'
  return modal(new HTML(text), {
    title: 'Open this file?', easyClose: true,
    footer: new TagList(modalButton('Cancel'), actionButton(`${ns}-confirm_open`, 'Open the file', 'btn-danger')),
  })
}

/** What Open left out of the file it read (the lines of opened.ts and sfariOpened.ts), one paragraph a
 * line, with OK. A dialog, since the worksheet a file opens onto lies over the page's notifications. */
export function openedDialog(notes: string[]): Tag {
  return modal(h.div(...notes.map((n) => h.p(n)), h.p('The file itself is unchanged.', { class: 'staf-opened-kept' }), { class: 'staf-opened' }), {
    title: 'Opened with changes', easyClose: true, size: 'm', bodyClass: 'staf-dialog',
    footer: modalButton('OK', 'sfari-btn primary staf-btn'),
  })
}

/** Why Open did not open a file (session/deepOpened.ts: an assessment DEEP cannot account for), one
 * paragraph a line, with OK. A dialog, since the reason takes longer to read than a notice stays up. */
export function notOpenedDialog(lines: string[]): Tag {
  return modal(h.div(...lines.map((n) => h.p(n)), h.p('Nothing was opened, and the file itself is unchanged.', { class: 'staf-opened-kept' }), { class: 'staf-opened' }), {
    title: 'File not opened', easyClose: true, size: 'm', bodyClass: 'staf-dialog',
    footer: modalButton('OK', 'sfari-btn primary staf-btn'),
  })
}

export { h }
