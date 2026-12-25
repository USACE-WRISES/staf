// SFARI's page without a browser, for the tests that run Open as the page runs it: the Tool made
// without its constructor, with the real Basin, Identify, worksheet, guard and Leaflet's own layers,
// over a map that is a stand-in. The stand-in map refuses what Leaflet's map refuses (a centre that is
// no number: L.latLng throws "Invalid LatLng object"), so a file that would stop Open while it is put on
// the page stops it here too. The page holds an element only while a part of it that is shown holds that
// id (the Identify pane's coordinate boxes are there on the Identify step and not under the worksheet),
// as the real page does.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export type Obj = Record<string, any>
/** A real saved assessment, made lighter (its outlines thinned to a few points, its photos to a few
 * bytes): Mink Brook, three scenarios, saved on "Reconnected reach". */
export const SAVED = readFileSync(fileURLToPath(new URL('./fixtures/sfari/mink-brook.json', import.meta.url)), 'utf8')

/** the parts of SFARI's section that are always on the page (app/markup.ts section) */
const STATIC = ['sfari-leftpane', 'sfari-worksheet', 'sfari-stream_legend', 'sfari-readout', 'sfari-flow_loading', 'sfari-zoom_cue', 'sfari-cursor_style',
  'sfari-save_session', 'sfari-load_session', 'sfari-load_session_progress', 'sfari-map']

/** A page: an element for an id while a shown part of the page holds it. ``modalHtml``: the open dialog's markup. */
export function makePage(modalHtml: () => string = () => ''): { doc: Obj, els: Map<string, Obj> } {
  const els = new Map<string, Obj>()
  const el = (id = ''): Obj => ({ id, innerHTML: '', textContent: '', value: '', disabled: false, style: { removeProperty() {} }, dataset: {},
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
    addEventListener() {}, removeEventListener() {}, appendChild(x: unknown) { return x }, remove() {}, querySelector: () => null, querySelectorAll: () => [],
    setAttribute() {}, removeAttribute() {}, getAttribute: () => null, closest: () => null, focus() {} })
  const get = (id: string): Obj => {
    let e = els.get(id)
    if (!e) {
      e = el(id)
      els.set(id, e)
    }
    return e
  }
  const present = (id: string, seen = new Set<string>()): boolean => {
    if (STATIC.includes(id)) return true
    if (seen.has(id)) return false
    seen.add(id)
    const mark = `id="${id}"`
    if (modalHtml().includes(mark)) return true
    for (const [hid, h] of els) if (hid !== id && typeof h.innerHTML === 'string' && h.innerHTML.includes(mark) && present(hid, seen)) return true
    return false
  }
  // the page as it loads: the Identify pane in the left pane (app/markup.ts identifyPane)
  get('sfari-leftpane').innerHTML = '<input id="sfari-lat"><input id="sfari-lon"><input id="sfari-reach_ft"><div id="sfari-snap_status"></div>'
    + '<div id="sfari-streamcat_lookup_status"></div><button id="sfari-delineate"></button><div id="sfari-busy_text"></div>'
  const doc = { addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
    getElementById: (id: string) => (present(id) ? get(id) : null),
    querySelector: () => null, querySelectorAll: () => [], createElement: () => el(), body: el('body'), documentElement: el('html'), readyState: 'complete' }
  return { doc, els }
}

export interface Made {
  t: any
  /** the stand-in map: ``refuse`` layers to come are refused (as a map that cannot draw them), that many times */
  map: Obj
}

/** SFARI's Tool on the stand-in page: ``mods`` are the app's modules as the test imported them. */
export function makeTool(mods: { Tool: any, Identify: any, Basin: any, UnsavedGuard: any, L: any }): Made {
  const { Tool, Identify, Basin, UnsavedGuard, L } = mods
  const t: any = Object.create(Tool.prototype)
  const map: Obj = {
    added: 0,
    refuse: 0,
    addLayer() {
      if (this.refuse > 0) {
        this.refuse -= 1
        throw new Error('the map cannot draw this layer')
      }
      this.added += 1
    },
    removeLayer() {}, hasLayer: () => false,
    // Leaflet's map takes a centre through toLatLng, which throws on what is no number
    setView(c: unknown) {
      if (!L.latLng(c)) throw new TypeError("Cannot read properties of undefined (reading 'lat')")
    },
    getZoom() { return 1 }, setZoom() {}, getMaxZoom() { return 18 },
    getBounds() { return { getSouth: () => 90, getNorth: () => -90, getWest: () => 180, getEast: () => -180 } },
    getCenter() { return { lat: 0, lng: 0 } }, on() {},
  }
  const layers = { addOverlay() {}, removeLayer() {}, getContainer: () => null }
  const none = async () => []
  const data = { src: { ready: async () => {}, has: () => false }, v2: { find: none, warm: none, src: {} }, hr: { warm: none, src: {} }, values: {}, points: {} }
  Object.assign(t, { key: 'sfari', step: 'identify', view: null, nudge: 0, seen: 0, coverage: false, streamsVisible: true, regionStatuses: [], streams: null,
    sfari: null, sfariP: null, easi: null, easiP: null, deep: null, deepP: null, covering: [], selectedRef: null, loaded: null, draftAccepted: false,
    draftPending: null, draftAskedFor: null, resolveGen: 0, openGen: 0, pageEpoch: 0, draftsShown: false, warmed: false, coveringShown: [], linkedAssessment: null,
    linkRead: false, focusOnce: false, coverageSent: false, regions: null, regionSource: null, root: {}, data,
    nets: { hr: { src: {}, inBox: none }, v2: { src: {}, inBox: none } } })
  t.identify = new Identify({ key: 'sfari', map, layers, nets: t.nets, lines: () => ({ hr: null, v2: null, hrLines: [], v2Lines: [], covered: null }),
    setSource() {}, changed: () => t.pickChanged() })
  t.basin = new Basin({ key: 'sfari', map, layers, identify: t.identify, data, reachFt: () => 1000.0, render: () => t.setStep('basin'), busy: () => t.renderBusy() })
  t.guard = new UnsavedGuard('sfari', () => t.workFingerprint())
  return { t, map }
}

/** What the page holds, as a person would tell it: the step, the site's name, and the shown scenario's counts. */
export function holds(t: any): string {
  const d = t.basin?.delin
  const ws = t.sfari
  const name = d ? String((d.delineation ?? {}).gnis_name) : 'no site'
  if (!ws) return `${t.step} | ${name} | no worksheet`
  const n = Object.values(ws.functionScores as Obj).filter((v: any) => v && v.score !== null && v.score !== undefined).length
  return `${t.step} | ${name} | ${ws.scenarios.items.length} scenario(s), shown ${ws.scenarios.current.name}, function ${ws.currentFn + 1}, ${n} scored, `
    + `${Object.keys(ws.metricScores).length} metric entries, ${Object.keys(ws.evidence).length} evidence records`
}

/** A file's text with one change; a value written "@@X@@" goes into the text as the bare token X (NaN,
 * Infinity), which the reader takes as Python's does. */
export function changedText(base: string, change: (raw: any) => void): string {
  const raw = JSON.parse(base)
  change(raw)
  return JSON.stringify(raw).replace(/"@@([^@"]+)@@"/g, '$1')
}
