// DEEP's assessment for a delineated site (deep/assessments.py covering_refs; app.py _resolve_assessment,
// _assessment_facts, assess_pane): the assessments whose region holds the point, the one Basin adopts
// (the first default that is not a Draft, unless the Drafts show: owner, 2026-10-14), and what the pane
// states about it. The library comes from the data mirror: the catalog (library.json, read as
// deep/remote_library.py reads it) and the version's bundle.
import type { DataSource } from '../data/source'
import { parseJson, pyCopy, pySet } from './pyjson'
import { deepAssessPane, deepNoAssessment } from './markup'
import { draftPending, LIFECYCLES as ELIGIBLE, lifecycleStatus } from './deepStatus'

const TIER_ORDER = ['certified', 'preliminary', 'draft']
const HIDDEN_ID_SUFFIXES = ['-sqt-adapted']
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const TIER_LABELS: Record<string, string> = {
  minimally_disturbed: 'Minimally disturbed', least_disturbed: 'Least disturbed', best_available: 'Best available (fallback)',
}
/** The STAF framework's functions (deep config.functions_by_id), for a bundle that declares no coverage. */
const FRAMEWORK_FUNCTIONS = 20

interface Version {
  id: string, version: number, status: string, bundle: string, calculator: string | null, contentDigest: string | null
  /** the status the calculator states (its asset's status, owner 2026-10-14); null when the catalog does not say */
  calculatorStatus: string | null
}
export interface Covering {
  assessmentId: string
  /** the default version's assessment and region names (Change's cards) */
  assessmentName: string
  regionName: string
  defaultRef: string
  refs: string[]
  lifecycleByRef: Record<string, string>
  versionByRef: Record<string, number>
  /** each version's reference tier (least_disturbed, best_available, ...; null before the stamp) */
  referenceTierByRef: Record<string, string | null>
  hasCertified: boolean
}
type Feature = { assessmentId: string, version?: number | null, geometry?: { type: string, coordinates: any },
  assessmentName?: string, regionName?: string, referenceTierByRef?: Record<string, string | null> }

const asInt = (v: unknown): number | null => {
  if (typeof v === 'boolean') return null
  if (typeof v === 'number' && Number.isInteger(v)) return v
  if (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) return Number(v.trim())
  return null
}

let catalogP: Promise<Version[]> | null = null
let docP: Promise<any> | null = null

/** The library's catalog as the release writes it (library.json), read once. */
function catalogDoc(src: DataSource): Promise<any> {
  docP ??= (async () => {
    await src.ready()
    return JSON.parse(new TextDecoder().decode(await src.bytesOf('library/library.json')))
  })()
  docP.catch(() => { docP = null })
  return docP
}

/** The catalog's eligible versions (deep_regions.eligible_versions): DEEP's type, a status DEEP runs,
 * Show in DEEP not off, a bundle; the hidden assessments left out. */
function catalog(src: DataSource): Promise<Version[]> {
  catalogP ??= (async () => {
    const doc = await catalogDoc(src)
    const out: Version[] = []
    const seen = new Set<string>()
    for (const entry of doc.assessments ?? []) {
      const aid = entry?.id
      if (typeof aid !== 'string' || !ID_RE.test(aid) || seen.has(aid)) continue
      if (String(entry.type || entry.assessmentType || 'deep') !== 'deep') continue
      seen.add(aid)
      const byNumber = new Map<number, Version | null>()
      for (const raw of Array.isArray(entry.versions) ? entry.versions : []) {
        const number = asInt(raw?.version)
        const status = typeof raw?.status === 'string' ? raw.status.trim().toLowerCase() : ''
        if (number === null || number < 1 || !status || byNumber.has(number)) continue
        const visible = raw.visibleInDeep !== false
        const bundle = raw.assets?.bundle?.name
        if (ELIGIBLE.includes(status) && visible && typeof bundle !== 'string') continue
        const calculator = typeof raw.assets?.calculator?.name === 'string' ? raw.assets.calculator.name : null
        const stated = raw.assets?.calculator?.status
        const calculatorStatus = calculator && typeof stated === 'string' && stated.trim() ? stated.trim().toLowerCase() : null
        byNumber.set(number, ELIGIBLE.includes(status) && visible
          ? { id: aid, version: number, status, bundle, calculator, contentDigest: normDigest(raw.contentDigest), calculatorStatus } : null)
      }
      for (const n of [...byNumber.keys()].sort((a, b) => a - b)) {
        const v = byNumber.get(n)
        if (v && !HIDDEN_ID_SUFFIXES.some((s) => aid.endsWith(s))) out.push(v)
      }
    }
    return out
  })()
  catalogP.catch(() => { catalogP = null })
  return catalogP
}

/** Forget the catalog read (tests). */
export function resetCatalog(): void {
  catalogP = null
  docP = null
  bundles.clear()
}

/** A version as the library's catalog lists it, whether DEEP offers it or not. */
export interface ListedVersion {
  version: number
  /** the catalog's status word: one DEEP runs (draft, preliminary, certified), or another (under_review, revised, retired) */
  status: string
  /** the content digest the catalog records for it, without its ``sha256:``; null when it records none */
  digest: string | null
  /** DEEP offers it today: a status it runs, Show in DEEP not off, a bundle, an assessment that is not hidden */
  offered: boolean
}

/** Every version the catalog lists for assessment ``aid``, oldest first, offered in DEEP or not (none when
 * the catalog does not list the assessment). What an opened file's assessment is held against: a version
 * since withdrawn from DEEP is still a published one. Rejects when the catalog cannot be read. */
export async function listedVersions(src: DataSource, aid: string): Promise<ListedVersion[]> {
  const doc = await catalogDoc(src)
  const offered = new Set((await catalog(src)).filter((v) => v.id === aid).map((v) => v.version))
  if (typeof aid !== 'string' || !ID_RE.test(aid)) return []
  // the first DEEP entry with the id, as catalog() reads it
  const entry = (Array.isArray(doc.assessments) ? doc.assessments : [])
    .find((e: any) => e?.id === aid && String(e.type || e.assessmentType || 'deep') === 'deep')
  if (!entry) return []
  const byNumber = new Map<number, ListedVersion>()
  for (const raw of Array.isArray(entry.versions) ? entry.versions : []) {
    const number = asInt(raw?.version)
    const status = typeof raw?.status === 'string' ? raw.status.trim().toLowerCase() : ''
    if (number === null || number < 1 || !status || byNumber.has(number)) continue
    byNumber.set(number, { version: number, status, digest: normDigest(raw.contentDigest), offered: offered.has(number) })
  }
  return [...byNumber.keys()].sort((a, b) => a - b).map((n) => byNumber.get(n)!)
}

function pointInRing(x: number, y: number, ring: number[][]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function pointInPolygon(x: number, y: number, rings: number[][][]): boolean {
  if (!rings?.length || !pointInRing(x, y, rings[0])) return false
  return !rings.slice(1).some((h) => pointInRing(x, y, h))
}

/** assessments._point_in_geometry. */
function pointInGeometry(lon: number, lat: number, geom: Feature['geometry']): boolean {
  if (!geom) return false
  if (geom.type === 'Polygon') return pointInPolygon(lon, lat, geom.coordinates)
  if (geom.type === 'MultiPolygon') return geom.coordinates.some((p: number[][][]) => pointInPolygon(lon, lat, p))
  return false
}

/** covering_refs: per covering assessment, its eligible refs (certified, then preliminary, then
 * draft, newest first; the default first), assessments with a Final version first. */
export async function coveringRefs(src: DataSource, regions: Feature[], lat: number, lon: number): Promise<Covering[]> {
  const versions = await catalog(src)
  const out: Covering[] = []
  for (const f of regions) {
    if (!pointInGeometry(lon, lat, f.geometry)) continue
    const recs = versions.filter((v) => v.id === f.assessmentId)
    if (!recs.length) continue
    const ordered = [...recs].sort((a, b) => TIER_ORDER.indexOf(a.status) - TIER_ORDER.indexOf(b.status) || b.version - a.version)
    const defaultVersion = recs.find((r) => r.version === f.version) ? f.version : ordered[0].version
    const defaultRef = `${f.assessmentId}@v${defaultVersion}`
    let refs = ordered.map((r) => `${r.id}@v${r.version}`)
    if (refs.includes(defaultRef)) refs = [defaultRef, ...refs.filter((r) => r !== defaultRef)]
    out.push({
      assessmentId: f.assessmentId, assessmentName: f.assessmentName ?? f.assessmentId, regionName: f.regionName ?? '', defaultRef, refs,
      lifecycleByRef: Object.fromEntries(ordered.map((r) => [`${r.id}@v${r.version}`, r.status])),
      versionByRef: Object.fromEntries(ordered.map((r) => [`${r.id}@v${r.version}`, r.version])),
      referenceTierByRef: Object.fromEntries(ordered.map((r) => [`${r.id}@v${r.version}`, f.referenceTierByRef?.[`${r.id}@v${r.version}`] ?? null])),
      hasCertified: ordered.some((r) => r.status === 'certified'),
    })
  }
  out.sort((a, b) => (a.hasCertified ? 0 : 1) - (b.hasCertified ? 0 : 1) || (a.assessmentId < b.assessmentId ? -1 : a.assessmentId > b.assessmentId ? 1 : 0))
  return out
}

/** _norm_digest: ``sha256:<hex>`` and ``<hex>`` compare equal. */
function normDigest(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim().toLowerCase()
  return text.startsWith('sha256:') ? text.slice(7) : text
}

/** calculator.template_for: the library file of the loaded version's Excel calculator, or null. It
 * belongs to the version only when the catalog's content digest (else its bundle's own) is the loaded
 * bundle's, so a workbook built for other curves is never offered, and when it states the status the
 * version is shown with (owner, 2026-10-14), so a workbook never says another status. */
export async function calculatorFor(src: DataSource, bundle: Record<string, any> | null): Promise<string | null> {
  if (!bundle) return null
  const ref = String(bundle.assessmentRef || '')
  const at = ref.lastIndexOf('@v')
  if (at < 0) return null
  const digest = bundle.contentDigest
  if (!digest) return null
  const v = (await catalog(src)).find((x) => x.id === ref.slice(0, at) && x.version === Number(ref.slice(at + 2)))
  if (!v || !v.calculator) return null
  if (v.calculatorStatus !== lifecycleStatus(bundle)) return null
  const entry = v.contentDigest || normDigest(bundle.contentDigest)
  if (!entry || normDigest(digest) !== entry) return null
  const logical = `library/${v.calculator}`
  return src.has(logical) ? logical : null
}

/** config.default_ref_for: an assessment's default version (the newest Final, else Preliminary, else
 * Draft), or null when it has none DEEP runs. */
export async function defaultRefFor(src: DataSource, aid: string): Promise<string | null> {
  const recs = (await catalog(src)).filter((v) => v.id === aid)
  for (const status of TIER_ORDER) {
    const vs = recs.filter((r) => r.status === status).map((r) => r.version)
    if (vs.length) return `${aid}@v${Math.max(...vs)}`
  }
  return null
}

/** The status of a covering entry's default version (app.py _entry_lifecycle). */
export function entryLifecycle(entry: Covering): string {
  return lifecycleStatus({ lifecycle: entry.lifecycleByRef[entry.defaultRef] })
}

/** app.py _ref_to_adopt: the ref Basin adopts on its own, or null. One-shot (a chosen ref stands); a
 * Draft only while ``drafts`` (Draft is on in the legend), and then only after its notice. */
export function refToAdopt(current: string | null, covering: Covering[], drafts = false): string | null {
  if (current || !covering.length) return null
  for (const entry of covering) {
    if (!entry.defaultRef) continue
    if (!drafts && entryLifecycle(entry) === 'draft') continue
    return entry.defaultRef
  }
  return null
}

/** config.load_ref(ref) is not None: the version is one DEEP runs. */
export async function refExists(src: DataSource, ref: string): Promise<boolean> {
  return (await catalog(src)).some((v) => `${v.id}@v${v.version}` === ref)
}

/** _parse_assessment_ref: a ?assessment= value as [id, version or null]. */
export function parseAssessmentRef(raw: string | null): [string | null, number | null] {
  if (!raw) return [null, null]
  const ref = raw.trim()
  if (ref.includes('@')) {
    const at = ref.lastIndexOf('@')
    const aid = ref.slice(0, at).trim()
    const ver = ref.slice(at + 1).trim()
    const req = /^[+-]?\d+$/.test(ver) ? Number(ver) : null
    return [aid || null, req]
  }
  return [ref || null, null]
}

const bundles = new Map<string, Promise<Record<string, any>>>()

/** A version's bundle, stamped as DEEP stamps a registry record (version, lifecycle, assessmentRef). */
export function loadRef(src: DataSource, ref: string): Promise<Record<string, any>> {
  let got = bundles.get(ref)
  if (!got) {
    got = (async () => {
      const [aid, v] = ref.split('@v')
      const rec = (await catalog(src)).find((x) => x.id === aid && x.version === Number(v))
      if (!rec) throw new Error(`unknown assessment ref ${ref}`)
      // parsed keeping each number's text: DEEP writes a curve's points back as Python wrote them
      const bundle = parseJson(new TextDecoder().decode(await src.bytesOf(`library/${rec.bundle}`)))
      // remote_library's stamp: dict(bundle) with the version, its status and its ref (each number kept int or float)
      const out = pyCopy(bundle)
      pySet(out, 'version', rec.version)
      out.lifecycle = rec.status
      out.assessmentRef = ref
      return out
    })()
    got.catch(() => bundles.delete(ref))
    bundles.set(ref, got)
  }
  return got
}

/** The Basin pane's assessment block for the loaded bundle (or, without one, the Draft that covers the
 * site when only Drafts do, else the blocked block). */
export function assessPane(raw: Record<string, any> | null, covering: Covering[]): string {
  if (!raw) {
    const drafts = covering.filter((e) => entryLifecycle(e) === 'draft')
    if (drafts.length && drafts.length === covering.length) return draftPending(drafts[0], drafts.length > 1).render()
    return deepNoAssessment(covering.length > 0)
  }
  const mbf: any[] = raw.metricsByFunction ?? []
  const covered = mbf.filter((fn) => fn.metrics?.length).length
  const declared = raw.functionCoverage
  const cov = declared && typeof declared === 'object' && declared.total
    ? { total: Number(declared.total), covered: Number(declared.covered || covered), excluded: Number(declared.excluded || 0), declared: true }
    : { total: FRAMEWORK_FUNCTIONS, covered, excluded: 0, declared: false }
  const nmet = new Set(mbf.flatMap((fn) => fn.metrics ?? []).map((m: any) => m.metricId)).size
  const note = cov.covered >= cov.total ? '' : cov.declared ? ` (${cov.excluded} documented)` : ' (not declared)'
  const lib = raw.library ?? {}
  const region = raw.region ?? lib.region ?? {}
  const lifecycle = lifecycleStatus(raw)
  const tier = raw.referenceTier ? TIER_LABELS[String(raw.referenceTier)] ?? String(raw.referenceTier).replace(/_/g, ' ') : ''
  const counts = `${nmet} metrics · ${cov.covered} of ${cov.total} functions${note}`
  const meta = [...(lib.version ? [`v${lib.version}`] : []), counts].join(' · ')
  return deepAssessPane({
    name: raw.assessmentName ?? raw.assessmentId ?? '', region: region.name || '', lifecycle, meta, tier,
    bestAvailable: String(raw.referenceTier) === 'best_available',
    coversSite: covering.some((e) => e.assessmentId === raw.assessmentId),
    canChange: covering.length > 1 || covering.reduce((s, e) => s + e.refs.length, 0) > 1,
  })
}
