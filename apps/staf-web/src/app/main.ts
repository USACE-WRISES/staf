// The STAF static web app's page: EASI, SFARI and DEEP under one header, as the Shiny STAF app.
//
// The page's markup and stylesheets are already in index.html (site.ts); this starts the switch,
// makes the shown tool's map, answers the shared page scripts (shim.ts) and the header's actions.
// Leaflet is window.L as on the Shiny page, where the scripts find it.
import L from 'leaflet'
// Bootstrap's tab plugin: the pills of Get Forms switch as on the Shiny page
import 'bootstrap/js/dist/tab'
import { dataBase } from '../config'
// the download links' one listener (each tool registers its files)
import '../files/download'
import { DataSource } from '../data/source'
import { Dataset } from '../engine/dataset'
import { PointTables } from '../engine/points'
import { ValueTables } from '../engine/values'
import { Network } from '../streams/network'
import { showInfo } from './dialogs'
import { ORDER, type ToolKey } from './markup'
import { registerOffline } from './offline'
import { shownTool, startShell } from './shell'
import * as shim from './shim'
import { Tool } from './tool'

shim.install()
;(window as unknown as { L: typeof L }).L = L

const params = new URLSearchParams(location.search)
// the app's offline copy, and its updates (the built site only)
registerOffline(params)
// what earlier visits read is kept in the browser (`?cache=0` reads everything from the host)
const src = new DataSource(dataBase(params), { cache: params.get('cache') !== '0' })
// every data request, with ?trace=1 (parity/perf.py --trace shows which a step waits on in a row)
if (params.get('trace') === '1') src.trace = []
;(window as unknown as { stafTrace: () => unknown }).stafTrace = () => src.trace
// what the page has read so far (for a console, and parity/capture.py --perf)
;(window as unknown as { stafStats: () => unknown }).stafStats = () => ({
  requests: src.requests, hostRequests: src.hostRequests, bytes: src.bytes, busyWaits: src.busyWaits,
  cacheHits: src.cache.stats.hits, cacheBytes: src.cache.stats.bytes,
  connection: ((c) => c ? { downlink: c.downlink, effectiveType: c.effectiveType, rtt: c.rtt } : null)(
    (navigator as unknown as { connection?: { downlink?: number, effectiveType?: string, rtt?: number } }).connection),
})
void src.ready().catch(() => {})   // every read needs the data manifest: ask for it at once

// the bundle's two stream networks, read by range and shared by the three tools
const nets = { hr: new Network(src, 'bundle/'), v2: new Network(src, 'bundle/v2/') }
// their topology and catchments, for Delineate (shared: a region is read once a session)
const data = {
  src, hr: new Dataset(src, 'bundle/'), hrNet: nets.hr, v2: new Dataset(src, 'bundle/v2/'), values: new ValueTables(src),
  points: new PointTables(src),
}
const tools = Object.fromEntries(ORDER.map((key) => [key, new Tool(key, nets, data)])) as Record<ToolKey, Tool>
// DEEP's ?assessment=<id>[@<version>] link, read when DEEP first shows
tools.deep.linkedAssessment = params.get('assessment')
tools.deep.regionSource = async () => {
  await src.ready()
  const buf = await src.bytesOf('library/deep-regions.json')
  return (JSON.parse(new TextDecoder().decode(buf)) as { features: unknown[] }).features
}

shim.onInput((id, value) => {
  const key = ORDER.find((k) => id.startsWith(`${k}-`))
  if (key) tools[key].input(id.slice(key.length + 1), value)
})

// the header's actions (staf_workbook web.nav_actions); New, Open and Save come with the workflow
document.addEventListener('click', (e) => {
  const link = e.target instanceof Element ? e.target.closest('a[id]') : null
  const m = link && /^(easi|sfari|deep)-nav_(about|help)$/.exec(link.id)
  if (!m) return
  e.preventDefault()
  showInfo(m[1] as ToolKey, m[2] as 'about' | 'help')
})

// the panes' action buttons: Find on map, Retry StreamCat lookup, the legend's Try again, Delineate,
// Clear, the Basin's next step; DEEP's Change link
const ACTIONS = /^(easi|sfari|deep)-(find_address|retry_streamcat|retry_streamcat_ws|retry_streams|delineate|clear_basin|run_screening|to_review|to_measure|change_assessment|use_draft|draft_accept|staf_sc_save|staf_sc_delete|close_modal_x|xs_prev|xs_next|nav_new|confirm_new|confirm_open|ff_retry|assess_pick_\d+)$/
document.addEventListener('click', (e) => {
  const el = e.target instanceof Element ? e.target.closest('button[id], a[id]') : null
  const m = el && ACTIONS.exec(el.id)
  if (!m || (el instanceof HTMLButtonElement && el.disabled)) return
  if (el instanceof HTMLAnchorElement) e.preventDefault()
  const tool = tools[m[1] as ToolKey]
  if (m[2] === 'find_address') void tool.findAddress()
  else tool.input(m[2], Date.now())
})

// the steps above each pane: a click, or Enter or Space; EASI's own page script (worksheet.js) posts its
// clicks (report-ready.js turns a key on its Report link into a click), SFARI's (field-review.js) its
// clicks, DEEP's (measure.js) its clicks and keys
function stepLink(e: Event): void {
  const a = e.target instanceof Element ? e.target.closest('.easi-leftpane a[data-step]') : null
  const section = a?.closest('.easi-shell')
  const key = section?.getAttribute('data-staf-tool') as ToolKey | null
  if (!a || !key || (key === 'sfari' && e.type === 'click') || key === 'deep' || key === 'easi') return
  e.preventDefault()
  tools[key].input('step_nav', a.getAttribute('data-step'))
}
document.addEventListener('click', stepLink)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') stepLink(e)
})

startShell((tool) => tools[tool].show())
tools[shownTool()].show()
// every deferred page script has run by now: they hear the session start
document.addEventListener('DOMContentLoaded', () => shim.connect())
