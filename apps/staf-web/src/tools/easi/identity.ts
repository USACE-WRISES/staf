// The scoring method an EASI result was scored with (easi/report.py scoring_method, scoring_method_text):
// its version and alternative, the criteria set, the method package, and, for a live result, the
// evidence-acquisition code's digest. The digest hashes the Python sources, so the static app records
// the one of the EASI its port is certified against (content/easi/acquisition.json, copy_page.py).
import acquisition from '../../app/content/easi/acquisition.json'
import { APP, method, PIN, scoringIdentity } from './method'

type Obj = Record<string, any>

/** scoring_method: ``{}`` when the method is not loaded (an export never fails over its label). */
export function scoringMethod(result: Obj | null = null): Obj {
  let ident: Obj
  let envelope: Obj
  try {
    ident = scoringIdentity()
    envelope = method().envelope ?? {}
  } catch {
    return {}
  }
  const out: Obj = {
    method_version: PIN.methodVersion,
    alternative_id: ident.alternative_id ?? null,
    alternative_name: ident.alternative_name ?? null,
    criteria_set: APP.criteriaSet,
  }
  const live = !((result ?? {}).report ?? {}).precomputed
  // (a screening an opened file ran under another method, or names none for, was not gathered by this
  // EASI's code: the file does not say by which)
  if (result !== null && live && !result.screenedUnder && acquisition.acquisitionDigest) out.acquisition_digest = acquisition.acquisitionDigest
  out.package = { method_id: envelope.methodId ?? null, version: envelope.version ?? null, label: envelope.label ?? null,
    package_digest: PIN.packageDigest }
  return out
}

/** scoring_method_text: "Alternative 2 ... (method e91118cc821c), method package easi-screening v2". */
export function scoringMethodText(m: Obj | null = null): string {
  const s = m ?? scoringMethod()
  if (!s || !Object.keys(s).length) return ''
  const name = s.alternative_name || 'EASI screening method'
  let text = `${name} (method ${s.method_version})`
  const pkg = s.package
  if (pkg && Object.keys(pkg).length) text += `, method package ${pkg.method_id} v${pkg.version}`
  return text
}

/** A method in words as a file names it, kept to a line (a file's text is not this EASI's to trust). */
export function clipped(text: string, most = 240): string {
  return text.length > most ? `${text.slice(0, most)}...` : text
}

/** The parts of a method a file names that scoring_method_text puts in words, and only those of them
 * that are words or numbers: a file's method is whatever the file holds. */
export function namedMethod(m: unknown): Obj {
  const out: Obj = {}
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return out
  const o = m as Obj
  const plain = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number'
  if (plain(o.method_version)) out.method_version = o.method_version
  if (typeof o.alternative_name === 'string') out.alternative_name = o.alternative_name
  const pkg = o.package
  if (pkg !== null && typeof pkg === 'object' && !Array.isArray(pkg) && plain(pkg.method_id) && plain(pkg.version)) {
    out.package = { method_id: pkg.method_id, version: pkg.version }
  }
  return out
}

/** A method as a file names it, in words: only from the parts that are words or numbers, each said only
 * when the file has it ("" when it names nothing that can be said). For a method named as EASI names its
 * own this is scoring_method_text's line. */
export function fileMethodText(m: unknown): string {
  const named = namedMethod(m)
  if (!Object.keys(named).length) return ''
  let text: string = named.alternative_name || 'EASI screening method'
  if (named.method_version !== undefined) text += ` (method ${named.method_version})`
  if (named.package) text += `, method package ${named.package.method_id} v${named.package.version}`
  return text
}

/** The 'Scoring method' line of a report or an export. For a screening run here it is this EASI's method,
 * as scoring_method_text gives it. A screening an opened file ran under another method, names no method
 * for, or names this method with another package for, carries what the file says
 * (``result.screenedUnder``, the worksheet's exportResult): the screening's own ratings and the score
 * each gives are as the file has them, and the index, its sub-indices and any rating worked out from an
 * observation are this EASI's. */
export function scoringMethodLine(result: Obj | null = null, mine: string = scoringMethodText()): string {
  const under = (result ?? {}).screenedUnder
  if (!under || !mine) return mine
  const rest = `Index, sub-indices and any rating from an observation: ${mine}`
  if (under.standing === 'another') {
    const theirs = fileMethodText(under.method)
    return `Screening ratings and their scores: ${theirs ? clipped(theirs) : 'another scoring method, which the file does not name in words'}. ${rest}`
  }
  if (under.standing === 'unnamed') return `Screening ratings and their scores: the file does not name their scoring method. ${rest}`
  if (under.standing === 'another-package') {
    return `Screening ratings and their scores: this method, as the file names it with another package, alternative or criteria set. ${rest}`
  }
  return mine
}
