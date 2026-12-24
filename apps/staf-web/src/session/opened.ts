// What Open says about a file's scenarios when the reader did not take all of them.
//
// The scenario reader (shared/scenarios.ts ScenarioSet.fromJson, as model/scenarios.py) never refuses a
// list: an entry it cannot use is left out, and a file saved on a scenario it did not read shows Existing
// Conditions. A file the tools wrote never meets either case. A file changed by hand or damaged can, and
// the next Save would then write it without what was left out, so Open says so once. The reader itself
// is unchanged: this compares the file's own list with what the reader made of it.
//
// The same in EASI, SFARI and DEEP. Nothing here reads the page.
import { parseJson } from '../app/pyjson'
import { BASELINE_ID } from '../shared/scenarios'
import { scenarioSet } from './file'

type Obj = Record<string, any>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const strip = (s: string) => s.replace(/^\s+|\s+$/g, '')

/** Why an entry of the file's list was left out. */
export type DropReason = 'not-a-scenario' | 'no-id' | 'id-repeated' | 'name-or-count'

export interface DroppedScenario {
  /** its place in the file's list, from 1 */
  entry: number
  id: string
  name: string
  reason: DropReason
}

export interface ScenarioFacts {
  /** the file has no scenarios at all (every file before the shared format that had no alternative) */
  missing: boolean
  /** it has some in a form the reader does not take */
  unreadable: boolean
  dropped: DroppedScenario[]
  /** the places, from 0, of the entries the reader took (the first Existing Conditions entry included) */
  read: number[]
  /** how many entries the list has for Existing Conditions */
  existing: number
  /** the scenario the file was saved on, when the reader did not find it */
  shownNotFound: string | null
}

/** What the reader made of a file's scenario list: ``block`` is the file's own ``scenarios``,
 * ``accepted`` the scenarios the reader holds and ``shownId`` the one it shows. */
export function scenarioFacts(block: unknown, accepted: { id: string, name: string }[], shownId: string): ScenarioFacts {
  const facts: ScenarioFacts = { missing: false, unreadable: false, dropped: [], read: [], existing: 0, shownNotFound: null }
  if (block === null || block === undefined) return { ...facts, missing: true }
  const items: unknown[] | null = isObj(block) && Array.isArray(block.items) ? block.items : null
  if (!items) return { ...facts, unreadable: true }
  const byId = new Map(accepted.map((s) => [s.id, s.name]))
  const taken = new Set<string>()
  items.forEach((item, i) => {
    const entry = i + 1
    if (!isObj(item)) {
      facts.dropped.push({ entry, id: '', name: '', reason: 'not-a-scenario' })
      return
    }
    const id = String(item.id || '')
    const name = strip(String(item.name || ''))
    if (id === BASELINE_ID) {
      if (facts.existing === 0) facts.read.push(i)
      facts.existing += 1
      return
    }
    if (!id) facts.dropped.push({ entry, id, name, reason: 'no-id' })
    else if (taken.has(id)) facts.dropped.push({ entry, id, name, reason: 'id-repeated' })
    else if (byId.get(id) !== name) facts.dropped.push({ entry, id, name, reason: 'name-or-count' })
    else {
      taken.add(id)
      facts.read.push(i)
    }
  })
  const named = (block as Obj).active
  if ((typeof named === 'string' || typeof named === 'number') && String(named) && String(named) !== shownId) facts.shownNotFound = String(named)
  return facts
}

/** At most this many left-out scenarios are named one by one. */
const NAMED = 4

function droppedLine(d: DroppedScenario): string {
  const label = d.name ? `"${d.name}"` : `Entry ${d.entry}`
  if (d.reason === 'not-a-scenario') return `Entry ${d.entry} is not a scenario.`
  if (d.reason === 'no-id') return `${label} has no id.`
  if (d.reason === 'id-repeated') return `${label} has the id of an earlier scenario.`
  return `${label} has a name that cannot be used, or the file lists more than 10 scenarios.`
}

/** The lines Open shows for a file's scenarios (none for a file read whole): ``text`` is the file's
 * text and ``loaded`` the scenarios its reader handed back. */
export function scenarioNotes(text: string, loaded: unknown): string[] {
  let raw: unknown
  try {
    raw = parseJson(text)
  } catch {
    return []
  }
  if (!isObj(raw)) return []
  // a file from before the shared format keeps Existing Conditions' entries outside the list
  const legacy = !('format' in raw)
  const sset = scenarioSet(loaded)
  const f = scenarioFacts(raw.scenarios, sset.items, sset.active)
  const out: string[] = []
  if (f.unreadable || (f.missing && !legacy)) {
    out.push("The file's scenarios could not be read, so only Existing Conditions is shown.")
    return out
  }
  if (f.dropped.length) {
    const n = f.dropped.length
    const lines = f.dropped.slice(0, NAMED).map(droppedLine)
    if (n > NAMED) lines.push(`${n - NAMED} more ${n - NAMED === 1 ? 'is' : 'are'} left out too.`)
    out.push(`Open left out ${n === 1 ? 'a scenario' : `${n} scenarios`} the file lists. ${lines.join(' ')} Saving writes the file without ${n === 1 ? 'it' : 'them'}.`)
  }
  if (f.existing === 0 && !legacy && !f.missing) out.push('The file has no entry for Existing Conditions, so it is shown with nothing entered.')
  if (f.existing > 1) out.push('The file lists Existing Conditions more than once. Its entries are read from the first.')
  if (f.shownNotFound !== null) out.push('The file was saved on a scenario that was not read, so Existing Conditions is shown.')
  return out
}
