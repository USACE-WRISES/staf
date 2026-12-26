// One tool's page: its map and what each Shiny tool's server draws around it on Identify.
//
// The Shiny tools render these as outputs from the map's zoom and center (each app.py: readout,
// zoom_cue, cursor_style, stream_legend, flow_loading); here they redraw on the map's own events,
// into the same output elements. The page scripts' inputs (shim.ts) arrive at input().
import type L from 'leaflet'
import type { EasiData } from '../engine/pipeline'
import type { PointTables } from '../engine/points'
import type { DeepWorksheet } from '../tools/deep/worksheet'
import type { EasiWorksheet } from '../tools/easi/worksheet'
import type { SfariWorksheet } from '../tools/sfari/worksheet'
import { Basin } from './basin'
import { assessPane, type Covering, coveringRefs, defaultRefFor, entryLifecycle, type ListedVersion, listedVersions, loadRef,
  parseAssessmentRef, refExists, refToAdopt } from './deepAssess'
import { draftNotice, lifecycleStatus, REGIONS_OFF_AT_START, versionOf } from './deepStatus'
import { changeDialog } from './deepChange'
import { esc, flowLoading, FLOW_ZOOM, identifyPane, legend, readout, START, type ToolKey, zoomCue } from './markup'
import { Identify } from './identify'
import { makeMap, type ToolMap } from './map'
import { notify } from './notify'
import { pyFixed } from './pyfmt'
import { pyCopy, pySet } from './pyjson'
import * as shim from './shim'
import { shownTool } from './shell'
import { type Networks, StreamLayers } from './streams'
import { flowlineAt, type FlowlineRecord } from '../engine/bundle'
import { type Built, registerDownload } from '../files/download'
import { CLEARS, newDialog, notOpenedDialog, openedDialog, replaceDialog } from '../session/dialogs'
import { AssessmentFileError, readText } from '../session/file'
import { stateFingerprint, UnsavedGuard } from '../session/guard'
import { removeModal, REPLACED, showModal, whenModalClosed } from '../shared/modal'
import { resolveSiteRegions } from '../engine/ecoregion'

const FLOWLINE_COLOR = '#1f6feb'
const HR_FLOWLINE_COLOR = '#22b8cf'
/** The legend's Try again: a clockwise arrow (each app.py _RETRY_ICON). */
const RETRY_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">'
  + '<path d="M12.33 5.5A5 5 0 1 1 8 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"></path>'
  + '<path d="M7.6 1.2 10.4 3 7.6 4.8z" fill="currentColor"></path></svg>'

/** DEEP's assessment regions by status, as app.py REGION_STATUS_STYLE draws their legend key. */
const REGION_STATUS = {
  draft: { label: 'Draft', color: '#475569', fill: '107,100,89' },
  preliminary: { label: 'Preliminary', color: '#b45309', fill: '217,119,6' },
  certified: { label: 'Final', color: '#303f9f', fill: '63,81,181' },
} as const
type RegionStatus = keyof typeof REGION_STATUS

/** What the tools read: the bundle's networks, catchments and values, and the point tables. */
export type AppData = EasiData & { points: PointTables }

/** A stop while a file is put on the page that Open words itself (putOnPage says it as it is). */
class OpenStop extends Error {}

/** A file Open does not put on the page, with the reason in whole sentences: it is said in a dialog
 * that stays up ("File not opened"), since the page goes on showing what it showed before. */
class NotOpened extends Error {
  constructor(readonly lines: string[]) {
    super(lines.join(' '))
  }
}

/** What SFARI's page holds, in the shape Open puts a file on it: the site with its source, the pick, the
 * evidence, the hydraulics geometry and every scenario's entries. */
interface SfariPage {
  d: Record<string, any>
  anchor: Record<string, any> | null
  pt: [number, number, number, number | null] | null
  evidence: Record<string, any>
  xs: unknown
  scenarios: Record<string, any> | null
}

export class Tool {
  readonly key: ToolKey
  readonly root: HTMLElement
  step = 'identify'
  view: ToolMap | null = null
  /** map clicks made too far out: each pulses the zoom cue */
  private nudge = 0
  private seen = 0
  private coverage = false
  private streamsVisible = true
  /** DEEP: the statuses its regions show, for the legend's key */
  regionStatuses: RegionStatus[] = []
  streams: StreamLayers | null = null
  identify: Identify | null = null
  basin: Basin | null = null
  /** SFARI's Assessment worksheet: its code and SFARI's method load on their own, once SFARI is shown */
  sfari: SfariWorksheet | null = null
  private sfariP: Promise<SfariWorksheet> | null = null
  /** EASI's Assessment worksheet and screening, loaded the same way once EASI is shown */
  easi: EasiWorksheet | null = null
  private easiP: Promise<EasiWorksheet> | null = null
  /** DEEP's measure worksheet, loaded the same way */
  deep: DeepWorksheet | null = null
  private deepP: Promise<DeepWorksheet> | null = null
  /** DEEP: the assessments covering the site and the one Basin adopted (selected_ref, loaded_assessment) */
  private covering: Covering[] = []
  private selectedRef: string | null = null
  private loaded: Record<string, any> | null = null
  /** The Draft notice (app.py _draft, owner 2026-10-14): accepted once per page load; what runs on
   * Use the Draft, whether a file being opened asked (``open``) and the notice itself; the site (its
   * delineation) the automatic pick already asked about. */
  private draftAccepted = false
  private draftPending: { run: () => void, open: boolean, el: HTMLElement } | null = null
  private draftAskedFor: unknown = null
  /** the lookup of the assessments that cover the site: a later one, an opened file or Clear ends an earlier one */
  private resolveGen = 0
  /** DEEP's Open under way: a later Open, or Clear, ends an earlier one before it reaches the page */
  private openGen = 0
  /** what the page holds: a file going on it, or Clear, makes a new one. A choice of assessment still
   * being read for the page as it was (a link, Change, Use the Draft) does not land on the new one */
  private pageEpoch = 0
  /** Draft is on in the map's legend (app.py drafts_shown, posted by coverage.js) */
  private draftsShown = false
  /** the pick was ready at the last change (its regions were asked for then) */
  private warmed = false
  /** the leave-page guard: the work against the last Save or Open */
  readonly guard: UnsavedGuard

  constructor(key: ToolKey, private nets: Networks, private data: AppData) {
    this.key = key
    const root = document.querySelector<HTMLElement>(`.easi-shell[data-staf-tool="${key}"]`)
    if (!root) throw new Error(`no section for ${key}`)
    this.root = root
    this.guard = new UnsavedGuard(key, () => this.workFingerprint())
    // Save (save_session): the assessment file
    registerDownload(`${key}-save_session`, { filename: `${key}-assessment.json`, mime: 'application/json', build: () => this.saveText() })
    // Open (load_session): a chosen file is read in the page, as Shiny's file input uploads it
    document.getElementById(`${key}-load_session`)?.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement
      const file = input.files?.[0]
      if (file) void this.openFile(input, file)
    })
  }

  private out(id: string): HTMLElement {
    const el = document.getElementById(`${this.key}-${id}`)
    if (!el) throw new Error(`no output ${this.key}-${id}`)
    return el
  }

  /** An output the current step may not have. */
  private maybe(id: string): HTMLElement | null {
    return document.getElementById(`${this.key}-${id}`)
  }

  /** The tool is shown: its map is made the first time (the Shiny tool's server starts then). */
  show(): void {
    if (this.view) return
    const box = this.root.querySelector<HTMLElement>('.leaflet-widgets')
    if (!box) return
    this.view = makeMap(box)
    const map = this.view.map
    this.streams = new StreamLayers(map, this.view.streams, this.nets, () => this.streamsChanged())
    this.streams.setCoverage(this.coverage)
    const streams = this.streams
    this.identify = new Identify({
      key: this.key, map, nets: this.nets, layers: this.view.layers,
      lines: () => streams.lines(),
      setSource: (k, layer) => streams.setSource(k, layer),
      changed: () => this.pickChanged(),
    })
    const identify = this.identify
    this.basin = new Basin({
      key: this.key, map, layers: this.view.layers, identify, data: this.data,
      reachFt: () => {
        const v = Number((this.maybe('reach_ft') as HTMLInputElement | null)?.value)
        return Number.isFinite(v) && v > 0 ? v : 1000.0
      },
      render: () => this.setStep('basin'),
      busy: () => this.renderBusy(),
      resolveAssessment: this.key === 'deep' ? () => void this.resolveAssessment() : undefined,
    })
    if (this.key === 'easi') void this.loadEasi().catch(() => {})
    if (this.key === 'sfari') void this.loadSfari().catch(() => {})
    if (this.key === 'deep') {
      void this.loadDeep().catch(() => {})
      void this.ingestLink()
    }
    map.on('zoomend moveend', () => this.viewChanged())
    map.on('click', (e: L.LeafletMouseEvent) => this.mapClick(e))
    this.viewChanged()
    // a Shiny download link turns on once its server has registered it
    const save = document.getElementById(`${this.key}-save_session`)
    save?.classList.remove('disabled')
    save?.removeAttribute('aria-disabled')
    save?.removeAttribute('tabindex')
    // The page scripts dock DEEP's regions button and the legend into the map's top right corner
    // as soon as it exists; ipyleaflet then adds its Layers control again whenever a layer
    // changes, so on the Shiny page the corner holds the button, the legend, then Layers. The
    // stylesheets order the corner's column, so this is the focus order, not the look.
    setTimeout(() => {
      const corner = this.view?.layers.getContainer()?.parentElement
      for (const sel of ['.deep-cov-tab', '.easi-legend-panel', '.leaflet-control-layers']) {
        const el = corner?.querySelector(`:scope > ${sel}`)
        if (el) corner?.appendChild(el)
      }
    }, 0)
  }

  zoom(): number {
    return this.view ? this.view.map.getZoom() : START.zoom
  }

  zoomedIn(): boolean {
    return this.zoom() >= FLOW_ZOOM
  }

  private viewChanged(): void {
    if (!this.view) return
    const map = this.view.map
    const c = map.getCenter()
    const hidden = this.key === 'deep' && (this.step === 'measure' || this.step === 'report')
    this.out('readout').innerHTML = hidden ? '' : '\n' + readout(map.getZoom(), c.lat, c.lng) + '\n'
    this.renderCue(false)
    this.renderCursor()
    this.renderLegend()
    this.streams?.viewChanged()
  }

  private streamsChanged(): void {
    this.renderLegend()
    // the cue while lines load: on Identify, zoomed in, a read in flight
    const loading = this.step === 'identify' && this.zoomedIn() && !!this.streams?.state.loading
    const slot = this.out('flow_loading')
    const html = loading ? flowLoading : ''
    if (slot.innerHTML !== html) slot.innerHTML = html
  }

  private mapClick(e: L.LeafletMouseEvent): void {
    if (this.step !== 'identify') return
    if (!this.zoomedIn()) {
      // no streams are drawn this far out: the zoom cue answers the click
      this.nudge += 1
      this.renderCue(true)
      return
    }
    this.basin?.invalidate()          // a new pick invalidates the last delineation
    this.easi?.reset()
    this.sfari?.reset()
    this.deep?.reset()
    this.identify?.click(e.latlng.lat, e.latlng.lng)
  }

  // ------------------------------------------------------------------- the steps

  /** The left pane for a step (each app.py leftpane). */
  setStep(step: string): void {
    this.step = step
    const pane = this.out('leftpane')
    if ((step === 'review' && this.sfari && this.basin?.delin) || (step === 'measure' && this.deep && this.basin?.delin)
      || (step === 'assess' && this.easi && this.basin?.delin)) {
      // the worksheet over the map replaces the left pane
      pane.innerHTML = ''
    } else if (step === 'basin' && this.basin?.delin) {
      const assess = this.key === 'deep' ? assessPane(this.loaded, this.covering) : ''
      pane.innerHTML = '\n' + this.basin.pane(assess) + '\n'
    } else {
      this.step = 'identify'
      pane.innerHTML = '\n' + identifyPane(this.key, !!this.identify?.ready()) + '\n'
      this.pickChanged()
    }
    this.easi?.render()
    this.easi?.maybeAssess()
    if (this.step === 'basin') {
      this.easi?.prefetchAhead()
      this.sfari?.pullAhead()
      this.deep?.computeAhead()
    }
    this.sfari?.render()
    this.sfari?.maybePull()
    this.deep?.render()
    this.deep?.maybeCompute()
    this.renderBusy()
    this.viewChanged()
    this.sendCoverageCurrent()
    this.guard.soon()
  }

  /** DEEP's regions hear the assessment in use and whether they take clicks (Identify only), whenever
   * either changes (app.py _send_coverage_current). */
  private sendCoverageCurrent(): void {
    if (this.key !== 'deep') return
    const focus = this.focusOnce
    this.focusOnce = false
    shim.send('deep_coverage_current', { assessmentId: this.loaded?.assessmentId ?? null, identify: this.step === 'identify', focus })
  }

  /** The busy line, and Delineate off while it runs (_toggle_delineate). */
  private renderBusy(): void {
    const b = this.basin
    const busy = this.maybe('busy_text')
    const text = b?.running ? b.stage : ''
    if (busy && busy.textContent !== text) busy.textContent = text
    const button = this.maybe('delineate') as HTMLButtonElement | null
    if (button) button.disabled = !this.identify?.ready() || !!b?.running
    const line = this.maybe('engine_line')
    if (line && b) {
      const html = b.engineLine()
      if (line.innerHTML !== html) line.innerHTML = html
    }
  }

  /** EASI's worksheet module, loaded once. */
  private loadEasi(): Promise<EasiWorksheet> {
    this.easiP ??= import('../tools/easi/worksheet').then(async ({ EasiWorksheet, loadMethod }) => {
      // the adopted scoring method (the library mirror's pinned package) before anything draws
      await loadMethod(this.data.src)
      const basin = this.basin!
      this.easi = new EasiWorksheet({ data: this.data, step: () => this.step, delin: () => basin.delin, setStep: (s) => this.setStep(s) })
      if (this.step === 'basin') this.easi.prefetchAhead()
      return this.easi
    })
    this.easiP.catch(() => { this.easiP = null })
    return this.easiP
  }

  /** SFARI's worksheet module, loaded once. */
  private loadSfari(): Promise<SfariWorksheet> {
    this.sfariP ??= import('../tools/sfari/worksheet').then(({ SfariWorksheet }) => {
      const basin = this.basin!
      const identify = this.identify!
      this.sfari = new SfariWorksheet({
        root: this.root, data: this.data, step: () => this.step, delin: () => basin.delin,
        // (the lookup's line as a worksheet shows it: a site and its entries are on the page)
        engineState: () => basin.engineState, engineLine: () => basin.engineLine(), lookupStatus: () => identify.lookupStatus(true),
        sourceReady: () => identify.ready(), setStep: (s) => this.setStep(s), lookupBusy: () => identify.busy(),
        engineProgress: () => basin.engineProgress(),
      })
      if (this.step === 'basin') this.sfari.pullAhead()
      return this.sfari
    })
    this.sfariP.catch(() => { this.sfariP = null })
    return this.sfariP
  }

  /** DEEP's worksheet module, loaded once. */
  private loadDeep(): Promise<DeepWorksheet> {
    this.deepP ??= import('../tools/deep/worksheet').then(({ DeepWorksheet }) => {
      const basin = this.basin!
      const identify = this.identify!
      this.deep = new DeepWorksheet({
        data: this.data, step: () => this.step, delin: () => basin.delin, engineState: () => basin.engineState,
        engineLine: () => basin.engineLine(), lookupStatus: () => identify.lookupStatus(), sourceReady: () => identify.ready(),
        loaded: () => this.loaded, ref: () => this.selectedRef, setStep: (s) => this.setStep(s),
      })
      this.deep.seedAutoStrata()
      return this.deep
    })
    this.deepP.catch(() => { this.deepP = null })
    return this.deepP
  }

  /** DEEP's Continue (_go_measure): the worksheet, from the first function. */
  private toMeasure(): void {
    if (!this.basin?.delin) {
      notify('Delineate the current point before continuing.', { type: 'warning', seconds: 4 })
      return
    }
    if (!this.identify?.ready()) {
      notify('Complete the StreamCat lookup before continuing.', { type: 'warning', seconds: 4 })
      return
    }
    if (!this.loaded) {
      notify(this.covering.length ? 'Choose an assessment first.' : 'No assessment covers this point, so there is nothing to score.',
        { type: 'warning', seconds: 4 })
      return
    }
    void this.loadDeep().then((ws) => {
      ws.currentFn = 0
      this.setStep('measure')
    }, () => notify('The worksheet did not load. Check the connection and try again.', { type: 'error', seconds: 6 }))
  }

  /** A step link in the pane (each tool's step_nav). */
  private stepNav(target: string): void {
    const hasDelin = !!this.basin?.delin
    if (this.key === 'deep') {
      // DEEP's _stepper_nav: Assessment and Report need the delineation and an assessment
      if (!['identify', 'basin', 'measure', 'report'].includes(target)) return
      const allowed = target === 'identify' || (hasDelin && (target === 'basin' || !!this.loaded))
      if (!allowed) notify('Finish the earlier steps first.', { seconds: 2 })
      else if (target === 'report') void this.loadDeep().then((ws) => ws.requestReport())
      else if (target === 'measure') void this.loadDeep().then(() => this.setStep('measure'))
      else this.setStep(target)
      return
    }
    if (this.key === 'sfari') {
      // SFARI's _stepper_nav
      if (!['identify', 'basin', 'review', 'report'].includes(target)) return
      if (target === 'identify') this.setStep('identify')
      else if (hasDelin && target === 'report') {
        if (!this.sfari?.anyScored()) notify('Score at least one function before viewing the report.', { seconds: 4 })
        else this.sfari.requestReport()
      } else if (hasDelin && target === 'review') void this.loadSfari().then(() => this.setStep('review'))
      else if (hasDelin) this.setStep(target)
      else notify('Finish the earlier steps first.', { seconds: 2 })
      return
    }
    // EASI's _step_nav
    if (!['identify', 'basin', 'assess', 'report'].includes(target)) return
    const ready = hasDelin && !!this.identify?.ready()
    const hasReport = !!this.easi?.base
    if (target === 'identify') this.setStep('identify')
    else if (target === 'basin' && hasDelin) this.setStep('basin')
    else if (target === 'assess' && (hasReport || ready)) void this.loadEasi().then(() => this.setStep('assess'))
    else if (target === 'report' && hasReport) this.easi!.requestReport()
    else notify('Finish the earlier steps first.', { seconds: 2 })
  }

  /** SFARI's Continue (_go_review, _enter_review): the worksheet, from the first function. */
  private toReview(): void {
    if (!this.basin?.delin || !this.identify?.ready()) {
      notify('Wait for the StreamCat lookup, or retry it, before continuing.', { seconds: 5 })
      return
    }
    void this.loadSfari().then((ws) => {
      ws.currentFn = 0
      this.setStep('review')
    }, () => notify('The worksheet did not load. Check the connection and try again.', { type: 'error', seconds: 6 }))
  }

  /** Clear: back to an empty Identify (each app.py _reset). */
  private clear(): void {
    this.easi?.reset()
    this.sfari?.reset()
    this.deep?.reset()
    this.basin?.invalidate()
    this.identify?.clear()
    this.selectedRef = null
    this.loaded = null
    this.covering = []
    this.resolveGen += 1               // a lookup still under way was for the site just cleared
    this.openGen += 1                  // and so was an Open, or a choice of assessment, still under way
    this.replaceAsked?.answer(false)   // and an Open still asking whether to replace the work
    this.pageEpoch += 1
    this.draftPending = null
    this.setStep('identify')
    removeModal()
  }

  /** A Draft's notice still up, and what waits on it, dropped: the page it asked about is being replaced. */
  private dropDraftNotice(): void {
    const up = this.draftPending
    this.draftPending = null
    if (up?.el.isConnected) removeModal()
  }

  // ------------------------------------------------------------------- the assessment file

  /** What Open left out of the file it just read, in a dialog the assessor closes (the worksheet a file
   * opens onto lies over the page's notifications). A file read whole shows nothing. The dialog waits
   * for one that is still closing (a Draft's notice just accepted), and ``then`` runs once it is closed,
   * or at once when there is nothing to say. Should another dialog take its place before it is closed
   * (another tool's question that waited for the same dialog), it is shown again once that one is
   * closed: before, it was never read, and ``then`` never ran. It says nothing once the page holds
   * another file, or none. */
  private sayOpened(notes: string[], then?: () => void): void {
    if (!notes.length) {
      then?.()
      return
    }
    const epoch = this.pageEpoch       // (the file it speaks of is the one on the page now)
    const show = (): void => {
      if (epoch !== this.pageEpoch) return
      const el = showModal(openedDialog(notes))
      let closing = false
      el.addEventListener('hide.bs.modal', () => { closing = true }, { once: true })
      if (then) el.addEventListener('hidden.bs.modal', () => then(), { once: true })
      el.addEventListener(REPLACED, () => {
        // (replaced while it was closing: it had been read)
        if (closing) then?.()
        else whenModalClosed(show)
      }, { once: true })
    }
    whenModalClosed(show)
  }

  /** Open's question, once a file has passed every check and is about to go on the page: while the page
   * holds unsaved work (the leave-page guard's own measure of it), the file would take its place, so the
   * assessor is asked first, as New asks. Resolves true where nothing is unsaved, or on "Open the file",
   * once the question has closed; false on Cancel, on Escape or a click beside it, and when a later
   * question or a cleared page takes its place. Only a press answers it: a question that goes from the
   * page any other way is asked again, be it another dialog shown in its place or code that closes
   * whatever dialog is open (another tool's Clear). A file that is refused is refused before this, with no
   * question. The web app's own: the Shiny tools open the file with nothing asked. (Of two files chosen
   * one after the other, the question is for the one whose checks end last, and names it: EASI and
   * SFARI do not put two Opens in order, as before.) */
  private confirmReplace(name: string): Promise<boolean> {
    if (!this.guard.dirty()) return Promise.resolve(true)
    // (an earlier question still waiting is ended: its file is not the one being asked about now)
    const earlier = this.replaceAsked
    if (earlier) {
      earlier.answer(false)
      if (earlier.shown) removeModal()
    }
    return new Promise((resolve) => {
      const asked = { yes: false, shown: false, closing: false, dismissed: false, answer: (yes: boolean) => {
        if (this.replaceAsked !== asked) return
        this.replaceAsked = null
        resolve(yes)
      } }
      this.replaceAsked = asked
      const ask = (): void => {
        if (this.replaceAsked !== asked) return
        this.cancelReport()             // a report being prepared must not take the question's place (as New's)
        const el = showModal(replaceDialog(this.key, name, CLEARS[this.key]))
        asked.shown = true
        asked.yes = false
        asked.closing = false
        asked.dismissed = false
        el.addEventListener('hide.bs.modal', () => { asked.closing = true }, { once: true })
        // Cancel wins. Cancel, Escape and a click beside the question are taken here as well as by
        // Bootstrap, which takes none of them while the question is still fading in: each takes back
        // an "Open the file" pressed just before it, closes the question once it has appeared, and
        // stands whatever is pressed after it. ("Open the file" comes through the page's listener:
        // input 'confirm_open'.)
        const dismiss = (): void => {
          asked.dismissed = true
          asked.yes = false
          removeModal()
        }
        let downOn: unknown = null
        el.addEventListener('mousedown', (e) => { downOn = e.target })
        el.addEventListener('click', (e) => {
          const t = e.target as { closest?: (selector: string) => unknown } | null
          // (a click beside the question is one that began there too, as Bootstrap has it)
          if ((t === el && downOn === el) || t?.closest?.('[data-bs-dismiss="modal"]')) dismiss()
        })
        el.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') dismiss() })
        // Answered once it has closed (what Open shows next does not cut into its fade), and only by a
        // press. A question that closed with none was closed by code that closes whatever dialog is open
        // (another tool's Clear, a choice of assessment landing late): it is asked again.
        el.addEventListener('hidden.bs.modal', () => {
          if (asked.yes || asked.dismissed) asked.answer(asked.yes)
          else {
            asked.shown = false
            whenModalClosed(ask)
          }
        }, { once: true })
        // A dialog took the question's place all the same: one the page raised by itself (the report of a
        // screening that ended meanwhile, a Draft's notice for the page's own site, "Watershed not
        // available"), or About or Help reached by the keyboard. The question is still to be answered,
        // and comes back once that dialog is closed. Unless Cancel, Escape or a click beside it had
        // been its answer: the file is not asked about a second time.
        el.addEventListener(REPLACED, () => {
          asked.shown = false
          if (asked.dismissed) asked.answer(false)
          else whenModalClosed(ask)
        }, { once: true })
      }
      whenModalClosed(ask)
    })
  }
  /** Open's question while it waits: whether it is on the page, whether it is closing, whether the
   * assessor dismissed it, its answer so far, and what settles it */
  private replaceAsked: { yes: boolean, shown: boolean, closing: boolean, dismissed: boolean, answer: (yes: boolean) => void } | null = null

  /** The changes an Open makes to the page, all or none. ``apply`` puts an opened file on the page. If it
   * stops part way, the page would hold some of the file and some of what was there before, and Save
   * would write the two as one file: neither is kept. The page is cleared and the failure thrown on, for
   * Open to say. (Open itself replaces what was on the page, so nothing is lost that it would have kept.) */
  private putOnPage(apply: () => void): void {
    this.pageEpoch += 1                // (whatever still waits to speak of the page as it was is ended)
    try {
      apply()
    } catch (err) {
      console.warn('Open stopped part way, and the page was cleared', err)
      try {
        this.clear()
      } catch {
        // the failure said is the one that stopped Open
      }
      // (a stop Open worded itself is said; another's words, a map library's say, stay in the console)
      const why = err instanceof OpenStop ? ` (${err.message})` : ''
      throw new Error(`the file could not be shown, and the page was cleared${why}.`)
    }
  }

  /** Open, before it changes the page: a saved site the map cannot draw is refused. Its outline, and its
   * pick as Open is about to restore it (``pick``: the point, its reach's classification and where the
   * pin goes): the marker, the dashed route and the lines the pane reads for them. SFARI's Open gives
   * its pick. EASI's and DEEP's do not: a pick that cannot be drawn stops theirs while the file is put on
   * the page, which clears it (putOnPage), as they were built to. */
  private siteDrawable(d: Record<string, any>, pick?: { point: Parameters<Identify['restore']>[0], anchor: Parameters<Identify['restore']>[1],
    pin: [number, number] | null }): void {
    const drawable = (!Object.keys(d).length || this.basin!.drawable(d)) && (!pick || Identify.drawable(this.key, pick.point, pick.anchor, pick.pin))
    if (!drawable) throw new Error('the saved site cannot be drawn on the map.')
  }

  /** Open, putting a file on the page: the saved site drawn, or Open stops (putOnPage clears the page).
   * Without this the worksheet would be restored with no site under it. */
  private restoreSite(d: Record<string, any>, center: [number, number] | null = null): void {
    if (!this.basin!.restore(d, center, true)) throw new OpenStop('the saved site could not be drawn on the map')
  }

  /** The report being prepared will not open (each app.py _cancel_report). */
  private cancelReport(): void {
    this.easi?.cancelReport()
    this.sfari?.cancelReport()
    this.deep?.cancelReport()
  }

  /** _work_fp: the work the leave-page guard compares with the last Save or Open (null: nothing to lose). */
  private workFingerprint(): string | null {
    const delin = this.basin?.delin ?? null
    if (this.key === 'easi') {
      if (this.easi) return this.easi.workFingerprint(delin)
      return delin ? stateFingerprint('easi', ['comid', 'snapped_lat', 'snapped_lon'].map((k) => (delin.delineation ?? {})[k] ?? null)) : null
    }
    if (this.key === 'sfari') {
      if (this.sfari) return this.sfari.workFingerprint(delin)
      return delin ? stateFingerprint('sfari', ['nhdplusid', 'comid', 'snapped_lat', 'snapped_lon'].map((k) => (delin.delineation ?? {})[k] ?? null)) : null
    }
    if (this.deep) return this.deep.workFingerprint(delin)
    return delin ? stateFingerprint('deep', ['nhdplusid', 'comid', 'snapped_lat', 'snapped_lon'].map((k) => (delin.delineation ?? {})[k] ?? null)) : null
  }

  /** Save: the file's text, and what the leave-page guard is told once the browser has the file. The
   * work the file holds is the saved work from then on, and not before: a Save whose file could not be
   * made, or whose tab was closed before the file reached it, leaves the page asking before it is left.
   * (Each app.py save_session marks the work saved first: there the server that marks it writes the file.) */
  private async saveText(): Promise<Built> {
    // (the site, the work and the text are taken together, after every wait: what is entered, or picked,
    // while the file is on its way is not in it)
    const file = (text: string, work: string | null): Built => ({ data: text, delivered: () => this.guard.markSavedAs(work) })
    if (this.key === 'easi') {
      const ws = await this.loadEasi()
      const work = this.workFingerprint()
      return file(ws.saveText(this.basin?.delin ?? null), work)
    }
    if (this.key === 'sfari') {
      const ws = await this.loadSfari()
      const work = this.workFingerprint()
      return file(ws.saveText(this.basin?.delin ?? null), work)
    }
    // DEEP: the region the site falls in is stamped into the provenance (_site_region). It is looked up
    // for the site as it is then, so a site picked or cleared meanwhile is looked up again
    const ws = await this.loadDeep()
    for (;;) {
      const delin = this.basin?.delin ?? null
      const dd = delin?.delineation ?? {}
      const region = await resolveSiteRegions(this.data.src, dd.snapped_lat ?? null, dd.snapped_lon ?? null)
      if ((this.basin?.delin ?? null) !== delin) continue
      const work = this.workFingerprint()
      return file(ws.saveText(delin, this.loaded, region), work)
    }
  }

  /** The file input shows the chosen file as Shiny's does once its upload completes. */
  private fileChosen(input: HTMLInputElement, name: string): void {
    const box = input.closest('.input-group')?.querySelector<HTMLInputElement>('input[type="text"]')
    if (box) box.value = name
    const progress = document.getElementById(`${this.key}-load_session_progress`)
    const bar = progress?.querySelector<HTMLElement>('.progress-bar')
    if (progress && bar) {
      progress.style.visibility = 'visible'
      progress.classList.remove('active')
      bar.classList.remove('progress-bar-danger')
      bar.style.width = '100%'
      bar.textContent = 'Upload complete'
    }
    input.value = ''
  }

  /** Open (each app.py _load_session): the file is read and checked before anything changes; a file this
   * tool cannot open says why and changes nothing. */
  private async openFile(input: HTMLInputElement, file: File): Promise<void> {
    this.fileChosen(input, file.name)
    let text: string
    try {
      text = readText(new Uint8Array(await file.arrayBuffer()))
    } catch (err) {
      // (bytes that are no UTF-8 text: a workbook, or an assessment saved again in another encoding)
      if (this.key === 'sfari') this.sayNotOpened(new NotOpened(['The file cannot be read: it is not saved as text the way STAF assessment files are.']))
      else notify(`Could not load assessment: ${err instanceof Error ? err.message : String(err)}`, { type: 'error', seconds: 6 })
      return
    }
    try {
      if (this.key === 'easi') await this.openEasi(text, file.name)
      else if (this.key === 'sfari') await this.openSfari(text, file.name)
      else await this.openDeep(text, file.name)
    } catch (err) {
      this.sayNotOpened(err)
    }
    this.guard.soon()
  }

  /** Why Open did not open a file. A reason Open gives in whole sentences stays up in a dialog: the page
   * goes on showing what it showed, and a notice that is gone in six seconds leaves nothing to say that
   * the chosen file is not what is shown. SFARI's Open words every refusal that way. EASI's and DEEP's
   * readers' own refusals are a notice, as in the Shiny tools. */
  private sayNotOpened(err: unknown): void {
    if (err instanceof NotOpened) {
      this.cancelReport()               // a report being prepared must not take the reason's place
      showModal(notOpenedDialog(err.lines))
      return
    }
    notify(`Could not load assessment: ${err instanceof Error ? err.message : String(err)}`, { type: 'error', seconds: 6 })
  }

  /** The V2 reach a saved site names, for its glow (each app's source_geometry_task). */
  private async findReach(comid: number): Promise<FlowlineRecord | null> {
    const [hit] = await this.data.v2.find('by_id', [comid])
    return hit ? flowlineAt(this.data.src, 'bundle/v2/', hit.region, hit.rows[0]) : null
  }

  /** EASI's _load_session: the screening as it was saved, each scenario scored again from the stored
   * report. What the file's screening ran under and what Open did not use are said in a dialog
   * (session/easiOpened.ts), as SFARI's and DEEP's Open say theirs: the Shiny EASI's twelve-second
   * notice is easy to miss, and says nothing of what Save then writes. */
  private async openEasi(text: string, name = ''): Promise<void> {
    const ws = await this.loadEasi().catch((err) => {
      // with the data host out of reach a browser says only that the fetch failed, each in its own words
      if (err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) {
        throw new Error("EASI's scoring method could not be read. Check the connection and try again.")
      }
      throw err
    })
    const [{ easiScoring, load, savedPoint }, { easiOpened }, { drawCheck, screened }] = await Promise.all([
      import('../session/easi'), import('../session/easiOpened'), import('../tools/easi/worksheet')])
    const st = load(text)
    let opened: ReturnType<typeof easiOpened>
    try {
      opened = easiOpened(text, st, easiScoring())
    } catch {
      // a screening whose entries could not be held against what EASI writes is not opened on trust
      throw new Error('the saved screening could not be checked.')
    }
    // a screening that did not run under this EASI's method keeps what the file says of it (Save, the report)
    const under = ['another', 'unnamed', 'another-package'].includes(opened.standing) ? { standing: opened.standing, method: st.method } : null
    const d = st.delineation
    const point = savedPoint(d)
    const has = Object.keys(d).length > 0
    const anchor = point ? (d.siteAnchor ?? null) : null
    const screening = st.screening
    // (the report as Open hands it on: the file's own, unless something in it was put right)
    const base = has && screening ? screened(d, screening.huc12 ?? null, opened.report ?? screening.report) : null
    this.siteDrawable(d)
    try {
      // everything the worksheet would draw and write for the file, made once off the page
      drawCheck(base, st.notes, opened.scenarios, under)
    } catch (err) {
      console.warn('EASI: the saved screening cannot be shown', err)
      throw new Error('the saved screening cannot be shown.')
    }
    // the file can be opened: asked first, while the page holds unsaved work
    if (!(await this.confirmReplace(name))) return
    this.putOnPage(() => {
      this.cancelReport()
      this.basin!.invalidate()                   // late results of the last pick are dropped
      if (has) this.restoreSite(d, point ? [point[0], point[1]] : null)
      this.identify!.restore(point, anchor, point ? [point[0], point[1]] : null, (c) => this.findReach(c))
      ws.restore(base, st.notes, opened.scenarios, under)
      this.guard.markSaved()                     // just opened: nothing unsaved yet
      this.setStep(base ? 'assess' : has ? 'basin' : 'identify')
    })
    notify('Assessment loaded. Resuming.', { type: 'message', seconds: 4 })
    this.sayOpened(opened.notes)
  }

  /** _with_anchor: the saved site's source attached to its delineation (existing keys keep their place). */
  private attachAnchor(d: Record<string, any>, anchor: Record<string, any>, cid: number | null): Record<string, any> {
    const out = pyCopy(d)
    pySet(out, 'siteAnchor', anchor)
    const ci = pyCopy(d.ctx_inputs ?? {})
    pySet(ci, 'siteAnchor', anchor)
    pySet(ci, 'comid', cid)
    pySet(out, 'ctx_inputs', ci)
    const dl = pyCopy(d.delineation ?? {})
    pySet(dl, 'comid', cid)
    pySet(out, 'delineation', dl)
    return out
  }

  /** SFARI's _load_session: the site and its source as saved (a site whose source was never resolved is
   * resolved again from its point), the evidence and the entries; the worksheet shows. An entry SFARI
   * could not have written is left out and named (session/sfariOpened.ts). A file that could not be shown
   * whole is refused before the page changes, as EASI's and DEEP's are, and the reason stays up in a
   * dialog: a site SFARI cannot read (siteUnreadable), one the map cannot draw (siteDrawable), entries
   * with no site, and anything the worksheet could not draw or write (its drawCheck). The Shiny SFARI
   * opens such a file, and a function's page or the report then stops with nothing said when the
   * assessor reaches it. Should a file still stop while it is put on the page, the assessment that was
   * on the page is put back as it was. */
  private async openSfari(text: string, name = ''): Promise<void> {
    const ws = await this.loadSfari()
    const [s, { hasEntries, notAssessment, sfariOpened, siteUnreadable }, { drawCheck }] = await Promise.all([import('../session/sfari'),
      import('../session/sfariOpened'), import('../tools/sfari/worksheet')])
    let st: ReturnType<typeof s.load>
    try {
      st = s.load(text)
    } catch (err) {
      // the reader's own refusal, as a whole sentence (its words complete "Could not load assessment: ")
      if (err instanceof AssessmentFileError) throw new NotOpened([err.message.charAt(0).toUpperCase() + err.message.slice(1)])
      // (what is no SFARI file can stop the reader in the engine's own words: they stay in the console)
      console.warn('SFARI: the file could not be read', err)
      throw new NotOpened(['The file cannot be read as a SFARI assessment.'])
    }
    // a file that is no assessment at all is not opened as an empty one, in place of what the page holds
    if (notAssessment(text)) throw new NotOpened(['This is not a SFARI assessment file.'])
    let d = st.delineation
    const has = Object.keys(d).length > 0
    // a site SFARI cannot read is refused: its numbers and names are shown, drawn and written as they are
    const unreadable = siteUnreadable(d)
    if (unreadable) throw new NotOpened([`The file's site cannot be read: ${unreadable}.`])
    let opened: ReturnType<typeof sfariOpened>
    let anchor: Record<string, any> | null
    let pt: ReturnType<typeof s.savedPoint>
    try {
      opened = sfariOpened(text, st)
      anchor = s.savedAnchor(d)
      pt = s.savedPoint(d)
      // (a COMID the file gives as text is the reader's to take: the page's pick reads the number)
      if (anchor) anchor = this.numberedAnchor(anchor, s.comid(anchor))
    } catch (err) {
      // entries that could not be held against what SFARI writes are not opened on trust
      console.warn('SFARI: the saved entries could not be checked', err)
      throw new NotOpened(["The file's entries could not be checked."])
    }
    // entries can be shown only for a site: with none, the page would hold them unseen, and Save would write them
    if (!has && hasEntries(opened.scenarios)) throw new NotOpened(['The file holds entries and no site to show them for.'])
    const dd = d.delineation ?? {}
    const pin: [number, number] | null = dd.snapped_lat != null ? [dd.snapped_lat, dd.snapped_lon] : null
    try {
      this.siteDrawable(d, { point: pt, anchor, pin })
    } catch {
      throw new NotOpened(["The file's site cannot be drawn on the map."])
    }
    try {
      if (anchor && pt && has) d = this.attachAnchor(d, anchor, s.comid(anchor))
      // everything the worksheet would draw and write for the file, made once off the page
      drawCheck(d, opened.evidence, st.cross_section, opened.scenarios)
    } catch (err) {
      console.warn('SFARI: the saved assessment cannot be shown', err)
      throw new NotOpened(['SFARI cannot show part of this file.'])
    }
    const file: SfariPage = { d, anchor, pt, evidence: opened.evidence, xs: st.cross_section, scenarios: opened.scenarios }
    // the file can be opened: asked first, while the page holds unsaved work
    if (!(await this.confirmReplace(name))) return
    // what the page holds now, should the file still stop part way (the checks above are made off the page)
    const before = this.sfariHeld(ws, s)
    try {
      this.putOnPage(() => this.sfariOnPage(ws, file, pin))
    } catch (err) {
      // the page was cleared. What it held goes back on it, unsaved work as unsaved as it was: an Open
      // that fails never costs the assessment that was open
      if (before && this.sfariPutBack(ws, before)) throw new NotOpened(['SFARI cannot show part of this file.'])
      // the page is cleared: the worst an Open can come to is said in the dialog that stays up, too
      const said = err instanceof Error ? err.message : String(err)
      throw new NotOpened([said.charAt(0).toUpperCase() + said.slice(1), ...(before ? ['The assessment that was on the page could not be put back.'] : [])])
    }
    notify('Assessment loaded. Resuming.', { type: 'message', seconds: 4 })
    this.sayOpened(opened.notes)
  }

  /** The anchor with its reach's COMID as the number the page's pick reads. */
  private numberedAnchor(anchor: Record<string, any>, cid: number | null): Record<string, any> {
    const scored = anchor.scoredReach
    if (cid === null || scored === null || typeof scored !== 'object' || scored.comid === cid) return anchor
    const reach = pyCopy(scored)
    pySet(reach, 'comid', cid)
    const out = pyCopy(anchor)
    pySet(out, 'scoredReach', reach)
    return out
  }

  /** A SFARI assessment put on the page: the site drawn, the pick restored (``pin``: where its marker
   * goes), the worksheet holding the evidence and the entries, shown on the function ``fn``. */
  private sfariOnPage(ws: Awaited<ReturnType<Tool['loadSfari']>>, f: SfariPage, pin: [number, number] | null, fn = 0): void {
    this.cancelReport()
    this.basin!.invalidate()
    if (Object.keys(f.d).length) this.restoreSite(f.d)
    this.identify!.restore(f.pt, f.anchor, pin, (c) => this.findReach(c))
    ws.restore(f.evidence, f.xs, f.scenarios)
    ws.currentFn = fn
    this.guard.markSaved()
    if (!f.anchor && f.pt) this.identify!.resnap(f.pt[0], f.pt[1])
    this.setStep('review')
  }

  /** What SFARI's page holds, for Open to put back (null: no site and no work, so nothing an Open could
   * cost). */
  private sfariHeld(ws: Awaited<ReturnType<Tool['loadSfari']>>, s: typeof import('../session/sfari')): { page: SfariPage, pin: [number, number] | null, fn: number, step: string, saved: string | null } | null {
    const d = this.basin?.delin ?? null
    // (with no site there are still scenarios named and described, which are work)
    if (!d && this.workFingerprint() === null) return null
    const id = this.identify!
    // the pick as the page holds it. While its lookup has still to find the point or the reach of a site
    // a file brought (a file from before the reach was saved with the site), they are the saved site's own
    let pt = id.snapped
    let anchor = id.anchor
    try {
      if (d && !pt) pt = s.savedPoint(d)
      if (d && !anchor) {
        anchor = s.savedAnchor(d)
        if (anchor) anchor = this.numberedAnchor(anchor, s.comid(anchor))
      }
    } catch {
      // the page's own are held as they are
    }
    return { page: { d: d ?? {}, anchor, pt, evidence: ws.evidence, xs: ws.xsGeom, scenarios: ws.heldScenarios() },
      pin: id.pinAt() ?? (pt ? [pt[0], pt[1]] : null), fn: ws.currentFn, step: this.step, saved: this.guard.held() }
  }

  /** The assessment that was on the page before an Open that could not finish, on it again as it was:
   * its site, its pick, every scenario's entries, the function it showed, the step, and what counts as
   * saved. False when it could not be put back either (the page stays cleared, and Open says so). */
  private sfariPutBack(ws: Awaited<ReturnType<Tool['loadSfari']>>, b: NonNullable<ReturnType<Tool['sfariHeld']>>): boolean {
    try {
      this.sfariOnPage(ws, b.page, b.pin, b.fn)
      this.guard.putBack(b.saved)
      if (b.step !== 'review') this.setStep(b.step)
      return true
    } catch (err) {
      console.warn('the assessment that was on the page could not be put back', err)
      try {
        this.clear()
      } catch {
        // the failure said is the one that stopped Open
      }
      return false
    }
  }

  /** What the library says of the assessment an opened file names (session/deepOpened.ts LibraryFacts):
   * the versions it lists, and the published bundle of the one the file's content is. With the library
   * out of reach it says nothing (``read`` false), and Open says so. */
  private async libraryFacts(raw: Record<string, any>): Promise<import('../session/deepOpened').LibraryFacts> {
    if (!Object.keys(raw).length) return { read: true, versions: [], published: null }
    const { copyVersion, namedOf } = await import('../session/deepOpened')
    const id = namedOf(raw).id
    let versions: ListedVersion[]
    try {
      versions = await listedVersions(this.data.src, id)
    } catch {
      return { read: false, versions: [], published: null }
    }
    const v = copyVersion(raw, versions)
    const published = v ? await loadRef(this.data.src, `${id}@v${v.version}`).catch(() => null) : null
    return { read: true, versions, published }
  }

  /** DEEP's _load_session: the site, its source and the assessment as saved (a site whose source was never
   * resolved is resolved again), every scenario's values; the desktop values are computed again for the
   * metrics left with none; the worksheet shows when the file carries an assessment, else the Basin step.
   * The file's assessment is held against the library before anything is scored (session/deepOpened.ts):
   * the Shiny DEEP takes the file's word for which published version it holds. One that is not what the
   * file says it is, is not opened, and the reason stays up in a dialog. */
  private async openDeep(text: string, name = ''): Promise<void> {
    // (Open waits on the worksheet's code and on the library: a file chosen after this one, or Clear,
    // meanwhile, is what the page is to hold, and this Open stops before it changes anything)
    const mine = ++this.openGen
    const ws = await this.loadDeep()
    const [s, sf, { deepOpened }, { drawCheck }] = await Promise.all([import('../session/deep'), import('../session/sfari'),
      import('../session/deepOpened'), import('../tools/deep/worksheet')])
    const st = s.load(text)
    let opened: ReturnType<typeof deepOpened>
    try {
      const library = await this.libraryFacts(st.assessment)
      if (mine !== this.openGen) return
      opened = deepOpened(text, st, library)
    } catch (err) {
      // an assessment that could not be held against the library is not opened on trust
      console.warn('DEEP: the saved assessment could not be checked', err)
      throw new Error('the saved assessment could not be checked.')
    }
    if (mine !== this.openGen) return
    if (opened.stop) {
      this.cancelReport()             // a report being prepared must not take the reason's place
      showModal(notOpenedDialog(opened.stop))
      return
    }
    this.siteDrawable(st.delineation)
    try {
      // everything the worksheet would draw and write for the file, made once off the page
      drawCheck(this.data, Object.keys(opened.assessment).length ? opened.assessment : null, st.delineation, opened.scenarios)
    } catch (err) {
      console.warn('DEEP: the saved assessment cannot be shown', err)
      throw new Error('the saved assessment cannot be shown.')
    }
    const file = { ...st, assessment: opened.assessment, scenarios: opened.scenarios }
    // the file can be opened: asked first, while the page holds unsaved work (a later Open, or Clear,
    // meanwhile ends this one, as above)
    if (!(await this.confirmReplace(name)) || mine !== this.openGen) return
    // a Draft's notice first; Cancel leaves the work on screen as it is. (The file goes on the page once
    // the notice is accepted, after Open itself has returned: a failure then is said here.)
    this.throughDraftNotice(opened.assessment, () => {
      if (mine !== this.openGen) return
      try {
        this.restoreDeep(ws, s, sf, file, opened.notes, opened.ref)
      } catch (err) {
        notify(`Could not load assessment: ${err instanceof Error ? err.message : String(err)}`, { type: 'error', seconds: 6 })
        this.guard.soon()
      }
    }, true)
  }

  /** _restore_session: an opened file's site, its assessment and its scenarios on screen; ``notes``
   * are what Open says about the file, ``ref`` the version its assessment is (Basin's Change marks it). */
  private restoreDeep(ws: Awaited<ReturnType<Tool['loadDeep']>>, s: typeof import('../session/deep'),
    sf: typeof import('../session/sfari'), st: ReturnType<typeof import('../session/deep').load>, notes: string[], ref: string | null): void {
    let d = st.delineation
    const point = s.savedLookupPoint(d, sf.comid, (a) => a.anchorKind === 'hrSurrogate')
    let anchor: Record<string, any> | null = d.siteAnchor ?? null
    if (sf.comid(anchor) === null) anchor = (d.ctx_inputs ?? {}).siteAnchor ?? null
    if (sf.comid(anchor) === null) anchor = sf.synthetic((d.delineation ?? {}).comid) ?? sf.synthetic((d.ctx_inputs ?? {}).comid)
    if (!s.validLookupPoint(point)) anchor = null
    const cid = sf.comid(anchor)
    if (cid !== null && anchor && Object.keys(d).length) d = this.attachAnchor(d, anchor, cid)
    const raw = st.assessment
    this.putOnPage(() => {
      this.cancelReport()
      this.basin!.invalidate()
      this.resolveGen += 1             // a lookup still under way was for the site the file replaces
      this.pageEpoch += 1              // and so was a choice of assessment still being read
      this.dropDraftNotice()           // and a Draft's notice the page raised for itself
      this.loaded = null
      this.selectedRef = null
      this.covering = []
      if (Object.keys(raw).length) {
        this.loaded = raw
        this.selectedRef = ref
      }
      if (Object.keys(d).length) this.restoreSite(d)
      this.identify!.restore(point, anchor, point ? [point[0], point[1]] : null, (c) => this.findReach(c))
      ws.restore(st.scenarios)
      this.guard.markSaved()
      if (point && cid === null) this.identify!.resnap(point[0], point[1])
      this.setStep(this.loaded ? 'measure' : 'basin')
    })
    // the assessments covering the site, for the Basin pane and Change (the saved one stays chosen). With
    // something to say about the file, they are asked for once that dialog is closed, so that a Draft's
    // notice never takes its place
    const covering = () => {
      if (Object.keys(d).length) void this.resolveAssessment()
    }
    if (!notes.length) covering()
    notify('Assessment loaded. Resuming.', { type: 'message', seconds: 4 })
    if (notes.length) this.sayOpened(notes, covering)
  }

  /** New: a fresh assessment, asked first while there is work to lose (each app.py _new_assessment). */
  private navNew(): void {
    this.cancelReport()
    const delin = this.basin?.delin
    const lose = this.key === 'easi' ? !!delin || !!this.easi?.base
      : this.key === 'sfari' ? !!delin || !!this.sfari?.hasEntries()
        : !!delin || !!this.deep?.hasValues() || this.loaded !== null
    if (!lose) {
      this.clear()
      return
    }
    showModal(newDialog(this.key, CLEARS[this.key]))
  }

  // ------------------------------------------------------------------- DEEP's Change and link

  /** The covering list the open Change dialog shows (covering_cache: its picks index into it). */
  private coveringShown: Covering[] = []
  /** the ?assessment= link (main.ts), read once DEEP shows (_ingest_url_params) */
  linkedAssessment: string | null = null
  private linkRead = false
  /** the map frames the linked region once (_coverage["focus"]) */
  private focusOnce = false

  /** _change_assessment: a card per covering assessment, each with its versions. */
  private openChange(): void {
    this.cancelReport()
    this.coveringShown = this.covering
    this.changeEl = showModal(changeDialog(this.coveringShown, this.selectedRef))
  }
  /** the Change dialog, while it is the one that was last opened */
  private changeEl: HTMLElement | null = null

  /** A card's Select (_make_pick_handler): the version its chooser shows. */
  private async pickAssessment(i: number): Promise<void> {
    const entry = this.coveringShown[i]
    if (!entry) return
    const select = document.getElementById(`deep-assess_ver_${i}`) as HTMLSelectElement | null
    const ref = select?.value || entry.defaultRef
    // (the version can land after Change was cancelled: the dialog then open is not this one's to close)
    if (await this.loadRefIntoState(ref || entry.defaultRef) && this.changeEl?.isConnected) removeModal()
  }

  /** _load_ref_into_state: the version loaded, its values empty, the scenarios reset. A Draft waits for
   * its notice: false then (the notice is showing), and when the load failed. */
  private async loadRefIntoState(ref: string, quiet = false): Promise<boolean> {
    // (the choice is for the page as it is now: a file opened, or Clear, while the version is read ends it)
    const epoch = this.pageEpoch
    let la: Record<string, any>
    try {
      la = await loadRef(this.data.src, ref)
    } catch (err) {
      if (epoch !== this.pageEpoch) return false
      notify(`Could not load assessment: ${err instanceof Error ? err.message : String(err)}`, { type: 'error', seconds: 6 })
      return false
    }
    if (epoch !== this.pageEpoch) return false
    return this.throughDraftNotice(la, () => {
      if (epoch !== this.pageEpoch) return
      this.loaded = la
      this.selectedRef = ref
      this.deep?.assessmentLoaded()
      if (!quiet) notify(`Selected ${la.assessmentName ?? la.assessmentId ?? ''}.`, { type: 'message', seconds: 3 })
      this.assessmentChanged()
    })
  }

  /** app.py _through_draft_notice: run ``proceed`` now, unless ``raw`` is a Draft not yet accepted this
   * visit: then show the notice, and Use the Draft runs it. True when it ran now. ``open``: the notice
   * is for a file being opened. The page's own notice (a lookup for the site that was on the page,
   * landing late) never takes its place: Use the Draft would then take the page's Draft, and the file
   * would never open, with nothing said. Another dialog that takes the notice's place before it is
   * answered does not answer it: the notice comes back once that dialog is closed. */
  private throughDraftNotice(raw: Record<string, any> | null, proceed: () => void, open = false): boolean {
    if (this.draftAccepted || lifecycleStatus(raw ?? {}) !== 'draft') {
      proceed()
      return true
    }
    const up = this.draftPending
    // (a file's notice is pending while it is on the page, and while it waits to come back)
    if (!open && up?.open) return false
    this.cancelReport()               // a finishing report must not replace the notice
    const r = raw ?? {}
    const el = showModal(draftNotice(r.assessmentName || r.assessmentId || '', versionOf(r)))
    const pending = { run: proceed, open, el }
    this.draftPending = pending
    // Cancel answers the notice: nothing waits on it any more
    let closing = false
    el.addEventListener('hide.bs.modal', () => { closing = true }, { once: true })
    el.addEventListener('hidden.bs.modal', () => {
      if (this.draftPending === pending) this.draftPending = null
    }, { once: true })
    // Another dialog took the notice's place (one the page raised by itself, About or Help by the
    // keyboard). Before, a file's Open ended there with nothing said, since nothing heard of it. The
    // notice was not answered, unless it was closing on Cancel, and is shown again once that dialog is
    // closed, if it is still the one waited on (a cleared page, or a file opened meanwhile, ends it).
    el.addEventListener(REPLACED, () => {
      if (this.draftPending !== pending) return
      if (closing) {
        this.draftPending = null
        return
      }
      whenModalClosed(() => {
        if (this.draftPending !== pending) return
        this.draftPending = null
        this.throughDraftNotice(raw, proceed, open)
      })
    }, { once: true })
    return false
  }

  /** app.py _draft_accepted */
  private draftAccept(): void {
    const pending = this.draftPending
    this.draftPending = null
    this.draftAccepted = true
    removeModal()
    pending?.run()
  }

  /** app.py _use_draft: Basin's Use the Draft, the Draft that covers the site, through the notice. */
  private useDraft(): void {
    this.cancelReport()
    const draft = this.covering.find((e) => entryLifecycle(e) === 'draft')
    if (draft?.defaultRef) void this.loadRefIntoState(draft.defaultRef)
  }

  /** What reads the loaded assessment draws again: the Basin pane, the worksheet, the map's region. */
  private assessmentChanged(): void {
    const slot = this.maybe('assess_pane')
    if (slot && this.step === 'basin') slot.innerHTML = '\n' + assessPane(this.loaded, this.covering) + '\n'
    if (this.step === 'measure' || this.step === 'report') {
      this.deep?.render()
      this.deep?.maybeCompute()
    } else if (this.step === 'basin') this.deep?.computeAhead()
    this.sendCoverageCurrent()
    this.guard.soon()
  }

  /** _ingest_url_params: ?assessment=<id> or <id>@<version>, once; a version not available loads the
   * default one, with a warning. */
  private async ingestLink(): Promise<void> {
    if (this.linkRead || !this.linkedAssessment) return
    this.linkRead = true
    const [aid, req] = parseAssessmentRef(this.linkedAssessment)
    if (!aid) return
    // (the link is for the page as it opened: a file opened, or Clear, while the version is read ends it)
    const epoch = this.pageEpoch
    const src = this.data.src
    const requested = req !== null ? `${aid}@v${req}` : null
    const resolved = requested && await refExists(src, requested).catch(() => false) ? requested : await defaultRefFor(src, aid).catch(() => null)
    if (epoch !== this.pageEpoch) return
    if (!resolved) {
      notify(`Could not open the linked assessment ${pyRepr(aid)}.`, { type: 'error', seconds: 8 })
      return
    }
    let la: Record<string, any>
    try {
      la = await loadRef(src, resolved)
    } catch (err) {
      if (epoch !== this.pageEpoch) return
      notify(`Could not open the linked assessment: ${err instanceof Error ? err.message : String(err)}`, { type: 'error', seconds: 8 })
      return
    }
    if (epoch !== this.pageEpoch) return
    // a linked Draft opens after its notice; Cancel opens DEEP with nothing loaded
    this.throughDraftNotice(la, () => {
      if (epoch !== this.pageEpoch) return
      this.loaded = la
      this.selectedRef = resolved
      this.focusOnce = true
      this.deep?.assessmentLoaded()
      this.setStep('identify')
      const name = la.assessmentName ?? la.assessmentId ?? ''
      if (requested && resolved !== requested) {
        notify(`Requested v${req} of ${name} is not available; loaded ${resolved.split('@').pop()} instead.`, { type: 'warning', seconds: 7 })
      } else notify(`Loaded ${name} from link.`, { type: 'message', seconds: 4 })
    })
  }

  /** DEEP adopts an assessment once there is a basin for it (app.py _resolve_assessment). */
  private async resolveAssessment(): Promise<void> {
    const d = this.basin?.delin?.delineation ?? {}
    const pt = this.identify?.snapped
    const lat = pt ? pt[0] : d.snapped_lat
    const lon = pt ? pt[1] : d.snapped_lon
    if (lat == null || lon == null || !this.regionSource) return
    // (each wait below can outlast the site it was for: a later lookup, an opened file or Clear ends this one)
    const gen = ++this.resolveGen
    const epoch = this.pageEpoch
    this.regions ??= this.regionSource()
    const features = await this.regions.catch(() => [])
    if (gen !== this.resolveGen) return
    const covering = await coveringRefs(this.data.src, features as any[], lat, lon).catch(() => [])
    if (gen !== this.resolveGen) return
    this.covering = covering
    // a Draft only while Draft is on in the legend, asked about once per site (app.py _resolve_assessment)
    const ref = refToAdopt(this.selectedRef, this.covering, this.draftsShown)
    const la = ref ? await loadRef(this.data.src, ref).catch(() => null) : null
    if (gen !== this.resolveGen) return
    if (ref && la) {
      const site = this.basin?.delin ?? null
      const draft = this.covering.some((e) => e.defaultRef === ref && entryLifecycle(e) === 'draft')
      const adopt = () => {
        if (epoch !== this.pageEpoch) return     // (Use the Draft on a notice raised for a page since replaced)
        this.loaded = la
        this.selectedRef = ref
        this.deep?.assessmentLoaded()
        if (this.step === 'basin') this.deep?.computeAhead()
        this.deep?.seedAutoStrata()
        this.assessmentChanged()
      }
      if (!draft || this.draftAccepted) adopt()
      else if (this.draftAskedFor !== site) {
        this.draftAskedFor = site
        this.throughDraftNotice(la, adopt)
      }
    }
    this.deep?.seedAutoStrata()
    const slot = this.maybe('assess_pane')
    if (slot && this.step === 'basin') slot.innerHTML = '\n' + assessPane(this.loaded, this.covering) + '\n'
    this.sendCoverageCurrent()
  }

  /** The pick changed: the snap status, the lookup line, Delineate, the legend. */
  private pickChanged(): void {
    const id = this.identify
    if (!id) return
    const snap = this.maybe('snap_status')
    const html = '\n' + id.snapStatus() + '\n'
    if (snap && snap.innerHTML !== html) snap.innerHTML = html
    if (this.key !== 'easi') {
      const look = this.maybe('streamcat_lookup_status')
      const lh = id.lookupStatus()
      const lhtml = lh ? '\n' + lh + '\n' : ''
      if (look && look.innerHTML !== lhtml) look.innerHTML = lhtml
    }
    if (id.ready() && !this.warmed) this.basin?.prefetch()
    this.warmed = id.ready()
    const button = document.getElementById(`${this.key}-delineate`) as HTMLButtonElement | null
    if (button) {
      button.disabled = !id.ready() || !!this.basin?.running
      // EASI names the routed site's step (app.py _toggle_delineate)
      if (this.key === 'easi') {
        const label = button.querySelector('.action-label')
        const text = id.anchor?.anchorKind === 'hrSurrogate' ? 'Compute watershed and reach' : 'Delineate Basin and Reach'
        if (label && label.textContent !== text) label.textContent = text
      }
    }
    this.renderLegend()
    // SFARI's worksheet has two lines of its own for the site, which follow the lookup as the pane's do
    this.sfari?.sourceChanged()
  }

  /** Typed latitude and longitude (coord-entry.js): the map goes there and the point snaps. */
  private coordsEntered(value: unknown): void {
    if (this.step !== 'identify' || !this.view || !this.identify) return
    const ev = (value ?? {}) as { lat?: number, lon?: number }
    const lat = Number(ev.lat)
    const lon = Number(ev.lon)
    if (ev.lat == null || ev.lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return
    if (!(lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66)) {
      notify('Coordinates must be within the continental United States.', { type: 'warning', seconds: 5 })
      return
    }
    this.view.map.setView([lat, lon], 15)
    this.basin?.invalidate()
    this.easi?.reset()
    this.sfari?.reset()
    this.deep?.reset()
    this.identify.typed(lat, lon)
  }

  /** A place chosen in the search's suggestions (geocode-autocomplete.js): the map goes there. */
  private addressPick(value: unknown): void {
    if (!this.view) return
    const pick = (value ?? {}) as { lat?: number, lon?: number, label?: string }
    if (pick.lat == null || pick.lon == null) return
    const lat = Number(pick.lat)
    const lon = Number(pick.lon)
    this.view.map.setView([lat, lon], 15)
    const where = pick.label || `${pyFixed(lat, 4)}, ${pyFixed(lon, 4)}`
    notify(`Centered on ${where}. Click a stream line.`, { seconds: 4 })
  }

  /** Find on map: the typed place from Photon (each app's geocode_address, its first provider). */
  async findAddress(): Promise<void> {
    const box = document.getElementById(`${this.key}-address`) as HTMLInputElement | null
    const q = (box?.value ?? '').trim()
    const hit = q ? await photon(q).catch(() => null) : null
    if (hit && this.view) {
      this.view.map.setView([hit[0], hit[1]], 15)
      notify(`Centered on ${pyFixed(hit[0], 4)}, ${pyFixed(hit[1], 4)}. Click a stream line.`, { seconds: 4 })
    } else {
      notify('Place not found. Try a city, address, or stream name.', { type: 'warning', seconds: 4 })
    }
  }

  private renderCue(clicked: boolean): void {
    const shown = this.step === 'identify' && !this.zoomedIn()
    const pulse = clicked && this.nudge > this.seen
    this.seen = this.nudge
    const slot = this.out('zoom_cue')
    const html = shown ? '\n' + zoomCue(this.nudge, pulse) + '\n' : ''
    // a redraw with nothing new keeps the element (and a running pulse)
    if (pulse || slot.innerHTML !== html) slot.innerHTML = html
  }

  /** A crosshair while a click picks a stream (Identify, zoomed in); the hand while dragging. */
  private renderCursor(): void {
    const picking = this.step === 'identify' && this.zoomedIn()
    const scope = `.easi-shell[data-staf-tool="${this.key}"] .easi-map-wrap`
    this.out('cursor_style').innerHTML = picking
      ? `<style>${scope} .leaflet-grab{cursor:crosshair !important;}`
        + `${scope} .leaflet-container.leaflet-dragging,`
        + `${scope} .leaflet-container.leaflet-dragging .leaflet-grab{cursor:grabbing !important;}</style>`
      : ''
  }

  /** The map key (each app.py _legend_ui), Identify before a pick. */
  renderLegend(): void {
    if (this.step !== 'identify' && this.step !== 'basin') {
      this.out('stream_legend').innerHTML = ''
      return
    }
    const st = this.streams?.state
    const mode = st?.mode ?? null
    // the lines did not load and the retries ran out: a notice and Try again, at any zoom
    const unavailable = !!st?.down && mode === 'hr-unavailable'
    const rows = unavailable || !this.streamsVisible ? []
      : this.coverage
        ? [{ color: FLOWLINE_COLOR, label: 'StreamCat reaches' }, { color: HR_FLOWLINE_COLOR, label: 'Other streams' }]
        : [{ color: FLOWLINE_COLOR, label: 'Streams' }]
    let note: string | undefined
    if (unavailable) note = undefined
    else if (!this.streamsVisible) note = 'Streams are hidden'
    else if (!this.zoomedIn()) note = this.step === 'identify' ? undefined : 'Zoom in to see streams'
    else if (mode === 'hr-truncated') note = 'Too many streams to show here. Zoom in.'
    else if (mode === 'hr-unavailable') note = 'Stream lines did not load. Retrying.'
    else if (mode === 'hr-only' && this.coverage) note = 'StreamCat coverage unavailable here.'
    else if (mode === 'empty') note = 'No streams in view.'
    const alert = unavailable ? this.unavailableNotice() : ''
    // the pick's reach and route, with StreamCat coverage on
    const source = this.coverage && this.streamsVisible ? (this.identify?.legendRows() ?? []) : []
    const regions = (this.key === 'deep' && this.step === 'identify' ? this.regionKey() : '')
      + (this.step === 'basin' ? Basin.legendRows() : '')
    const extra = source.map((r) => `
  <div class="easi-legend-row">
    <span class="easi-legend-sw easi-legend-sw-${r.kind}" style="--swatch-color:${r.color};"></span>
    <div>
      <div class="easi-legend-label">${esc(r.label)}</div>
    </div>
  </div>`).join('') + regions
    const html = '\n' + legend(rows, note, extra, alert) + '\n'
    const slot = this.out('stream_legend')
    if (slot.innerHTML !== html) slot.innerHTML = html
  }

  /** The legend's notice when the lines did not load (each app.py _legend_ui): the static app's lines
   * come from the STAF data mirror, where the Shiny tools' come from the USGS service. */
  private unavailableNotice(): string {
    return `
  <div class="easi-legend-alert">
    <div>
      <div class="easi-legend-label">Streams unavailable</div>
      <div class="easi-legend-note">The stream data did not load. Try again later.</div>
    </div>
    <button class="btn btn-default action-button easi-legend-retry" id="${this.key}-retry_streams" type="button" title="Try again" aria-label="Try again">${RETRY_ICON}</button>
  </div>`
  }

  /** DEEP's key to its assessment regions (app.py _region_key): one toggle row per status shown. */
  private regionKey(): string {
    const rows = (Object.keys(REGION_STATUS) as RegionStatus[]).filter((s) => this.regionStatuses.includes(s))
      .map((s) => {
        const st = REGION_STATUS[s]
        const off = REGIONS_OFF_AT_START.includes(s)       // Drafts start hidden (owner, 2026-10-14)
        return `<div class="easi-legend-row deep-reg-row${off ? ' is-off' : ''}" role="button" tabindex="0" title="${off ? 'Show' : 'Hide'} ${st.label} regions" data-status="${s}" aria-pressed="${off ? 'false' : 'true'}">
      <span class="deep-reg-sw" style="--swatch-line:${st.color};--swatch-fill:rgba(${st.fill},.28);"></span>
      <div class="easi-legend-label">${st.label}</div>
    </div>`
      })
    if (!rows.length) return ''
    return `
  <div class="deep-reg-key">
    <div class="easi-legend-sub">Assessment regions</div>
    ${rows.join('\n    ')}
  </div>`
  }

  /** An input a page script posted (shim.ts), by its bare name. */
  input(name: string, value: unknown): void {
    switch (name) {
      case 'streamcat_coverage':
        this.coverage = !!value
        this.streams?.setCoverage(this.coverage)
        this.renderLegend()
        break
      case 'retry_streams':
        this.streams?.retry()
        break
      case 'retry_streamcat':
      case 'retry_streamcat_ws':
        // SFARI's Retry keeps the site, as the Shiny SFARI's does (_retry_lookup): dropped, the worksheet
        // went on taking entries for no site, and Save wrote a file of entries and no site
        if (this.key !== 'sfari') this.basin?.invalidate()
        this.identify?.retry()
        break
      case 'delineate':
        this.easi?.reset()
        this.basin?.start()
        break
      case 'clear_basin':
        this.clear()
        break
      case 'to_review':
        if (this.key === 'sfari') {
          this.toReview()
          break
        }
        notify('The Assessment step is not in the web app yet.', { seconds: 4 })
        break
      case 'to_measure':
        this.toMeasure()
        break
      case 'run_screening':
        // _run_screening: the worksheet, whose landing starts the run
        if (this.basin?.delin && this.identify?.ready()) void this.loadEasi().then((ws) => ws.runScreening())
        break
      case 'change_assessment':
        this.openChange()
        break
      case 'coverage_drafts':
        this.draftsShown = value === true
        break
      case 'use_draft':
        if (this.key === 'deep') this.useDraft()
        break
      case 'draft_accept':
        if (this.key === 'deep') this.draftAccept()
        break
      case 'nav_new':
        this.navNew()
        break
      case 'confirm_open': {
        // "Open the file": the question closes, and Open goes on once it has. Only the question that is
        // on the page can be answered, and not once it is closing or was dismissed: a Cancel pressed
        // first stands
        const asked = this.replaceAsked
        if (asked?.shown && !asked.closing && !asked.dismissed) {
          asked.yes = true
          removeModal()
        }
        break
      }
      case 'confirm_new':
        this.clear()
        break
      case 'step_nav':
        // a link's key, or field-review.js's {key}
        this.stepNav(String(value && typeof value === 'object' ? (value as { key?: string }).key : value))
        break
      case 'coords_entered':
        this.coordsEntered(value)
        break
      case 'address_pick':
        this.addressPick(value)
        break
      case 'streams_visible':
        this.streamsVisible = value !== false
        this.renderLegend()
        break
      case 'coverage_ready':
        // coverage.js asks as it loads; the regions (1 MB) are sent while DEEP is shown, as DEEP's server
        // starts only then (it asks again when DEEP shows)
        if (this.key === 'deep' && shownTool() === 'deep') this.sendCoverage()
        break
      default: {
        const pick = /^assess_pick_(\d+)$/.exec(name)
        if (pick && this.key === 'deep') void this.pickAssessment(Number(pick[1]))
        else if (!this.easi?.input(name, value) && !this.sfari?.input(name, value)) this.deep?.input(name, value)
        break
      }
    }
    this.guard.soon()
  }

  // ------------------------------------------------------------------- DEEP's assessment regions
  private coverageSent = false
  private regions: Promise<unknown[]> | null = null
  /** The region outlines for coverage.js, once per page (as DEEP's server sends them once). */
  regionSource: (() => Promise<unknown[]>) | null = null

  private sendCoverage(): void {
    if (this.coverageSent || !this.regionSource) return
    this.coverageSent = true
    this.regions ??= this.regionSource()
    void this.regions.then((features) => {
      const statuses = new Set((features as { lifecycle: RegionStatus }[]).map((f) => f.lifecycle))
      this.regionStatuses = [...statuses].sort() as RegionStatus[]
      shim.send('deep_coverage', { features })
      shim.send('deep_coverage_current', { assessmentId: this.loaded?.assessmentId ?? null, identify: this.step === 'identify', focus: false })
      this.renderLegend()
    }, () => {
      this.coverageSent = false
    })
  }
}

/** repr() of a str as Python writes it in a message. */
function pyRepr(s: string): string {
  if (s.includes("'") && !s.includes('"')) return `"${s}"`
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

/** Photon's first US place for a query (geocode._photon; the as-you-type list asks it too). */
async function photon(q: string): Promise<[number, number] | null> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&lang=en&lat=39.5&lon=-98.35`
  const res = await fetch(url)
  if (res.status !== 200) return null
  const j = await res.json() as { features?: { properties?: { countrycode?: string }, geometry: { coordinates: number[] } }[] }
  for (const f of j.features ?? []) {
    if (f.properties?.countrycode === 'US') return [Number(f.geometry.coordinates[1]), Number(f.geometry.coordinates[0])]
  }
  return null
}
