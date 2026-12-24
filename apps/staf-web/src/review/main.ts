// The review page: a saved SFARI assessment file is picked (or dropped) and read on this computer, and
// the review is drawn (model.ts, view.ts). The page has one input, the file picker. It asks no server for
// anything, keeps nothing in the browser and writes nothing: choosing another scenario or function only
// changes what is drawn.
import './review.css'
import { fileDigest, MAX_BYTES, reviewFile, type ReviewModel } from './model'
import { type BuildIdentity, firstFunction, renderRefusal, renderReview, type ReviewUi, statusText } from './view'

interface Timings { bytes: number, readMs: number, modelMs: number, drawMs: number, totalMs: number, digestMs: number | null }

const main = document.getElementById('rv-main') as HTMLElement
const alertBox = document.getElementById('rv-alert') as HTMLElement
const status = document.getElementById('rv-status') as HTMLElement
const picker = document.getElementById('rv-file') as HTMLInputElement
const opened = document.getElementById('rv-opened') as HTMLElement

let model: ReviewModel | null = null
let digest: string | null = null
let timings: Timings | null = null
let refused: string | null = null
/** the files tried so far, opened or refused */
let attempts = 0
const ui: ReviewUi = { scenarioId: '', functionId: '' }

/** What the page was built from (its build writes it into the page as data). */
function readBuild(): BuildIdentity | null {
  const text = document.getElementById('rv-build')?.textContent
  if (!text) return null
  try {
    return JSON.parse(text) as BuildIdentity
  } catch {
    return null
  }
}
const build = readBuild()

/** The control that has the focus, so it has it again once the review is drawn again. */
function focusKey(): string | null {
  const a = document.activeElement
  if (!(a instanceof HTMLElement) || !main.contains(a)) return null
  if (a.dataset.scenario !== undefined) return `[data-scenario="${CSS.escape(a.dataset.scenario)}"]`
  if (a.dataset.function !== undefined) return `[data-function="${CSS.escape(a.dataset.function)}"]`
  return null
}

function draw(): void {
  if (!model) return
  const key = focusKey()
  main.innerHTML = renderReview(model, ui, build, digest)
  if (key) main.querySelector<HTMLElement>(key)?.focus()
  status.textContent = statusText(model, ui)
  opened.textContent = `${model.file.name} is open.`
  document.title = `${model.reach.name} · SFARI assessment review`
}

function say(said: string): void {
  refused = said
  alertBox.innerHTML = renderRefusal(said, model !== null)
  alertBox.hidden = false
  attempts += 1
}

async function open(file: File): Promise<void> {
  const t0 = performance.now()
  alertBox.hidden = true
  alertBox.innerHTML = ''
  refused = null
  if (file.size > MAX_BYTES) {
    say(`Could not load assessment: the file is larger than ${Math.round(MAX_BYTES / (1024 * 1024))} MB.`)
    return
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    say('Could not load assessment: the file could not be read from the disk.')
    return
  }
  const t1 = performance.now()
  const result = reviewFile(bytes, file.name)
  const t2 = performance.now()
  if (!result.ok) {
    // the review of the file opened before stays as it is
    say(result.said)
    return
  }
  model = result
  digest = null
  ui.scenarioId = result.shownId
  ui.functionId = firstFunction(result, result.shownId)
  draw()
  const t3 = performance.now()
  timings = { bytes: bytes.length, readMs: t1 - t0, modelMs: t2 - t1, drawMs: t3 - t2, totalMs: t3 - t0, digestMs: null }
  attempts += 1
  main.focus()
  // the file's digest, once the review is on screen
  setTimeout(() => {
    if (model !== result) return
    const d0 = performance.now()
    digest = fileDigest(bytes)
    if (timings) timings.digestMs = performance.now() - d0
    const slot = document.getElementById('rv-digest')
    if (slot) slot.textContent = digest
  }, 0)
}

picker.addEventListener('change', () => {
  const file = picker.files?.[0]
  if (file) void open(file)
  picker.value = ''
})

// a file dropped on the page is read, never navigated to
document.addEventListener('dragover', (e) => e.preventDefault())
document.addEventListener('drop', (e) => {
  e.preventDefault()
  const file = e.dataTransfer?.files?.[0]
  if (file) void open(file)
})

main.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-scenario], [data-function]') : null
  if (!target || !model) return
  if (target.dataset.scenario !== undefined) ui.scenarioId = target.dataset.scenario
  else if (target.dataset.function !== undefined) ui.functionId = target.dataset.function
  draw()
})

// the arrow keys move through the list the focus is in; Enter or Space shows the one focused
main.addEventListener('keydown', (e) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  const at = e.target instanceof HTMLElement ? e.target : null
  const attr = at?.dataset.function !== undefined ? 'data-function' : at?.dataset.scenario !== undefined ? 'data-scenario' : null
  if (!at || !attr) return
  const all = [...main.querySelectorAll<HTMLElement>(`[${attr}]`)]
  const i = all.indexOf(at)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))
  e.preventDefault()
  all[next]?.focus()
})

/** What the page shows now, for a check that drives it. */
;(window as unknown as { stafReview: () => unknown }).stafReview = () => ({
  ready: model !== null,
  attempts,
  refused,
  file: model?.file ?? null,
  digest,
  shownWhenSaved: model?.shownId ?? null,
  scenario: ui.scenarioId,
  function: ui.functionId,
  timings,
  build: build ? { commit: build.commit, digest: build.digest, files: build.files.length } : null,
})
