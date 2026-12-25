// DEEP's Open held to the library (session/deepOpened.ts), and the worksheet's check that a file can be
// shown whole (tools/deep/worksheet.ts drawCheck).
//
// * the content digest worked out here is the one the library records, for every version it publishes;
// * a file DEEP wrote from a published version opens with nothing said, and reaches the worksheet as the
//   reader took it: the same objects, so Save writes what was opened;
// * an assessment that is not what the file says it is (a curve changed, another version's content, a
//   version the file renames, an assessment its record does not name) is not opened, and the reason is
//   given;
// * an assessment the library does not publish is the file's own, and reads as a Draft whatever the file
//   calls it; the library's status as of today is the one a published version shows;
// * what Open leaves out of a file's values is named, and is said once.
//
// The assessments are the library's own files (apps/library), read as the app reads the release's: these
// run with no data layout, and are skipped where the library folder is not.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { type ListedVersion, listedVersions, resetCatalog } from '../src/app/deepAssess'
import { lifecycleStatus } from '../src/app/deepStatus'
import { isMarkedFloat, parseJson, pyClone, pyCopy, pyDumps, pySet } from '../src/app/pyjson'
import type { DataSource } from '../src/data/source'
import { contentDigest, dump, load } from '../src/session/deep'
import { analyticalDigest, bundleProblems, contentVersion, copyVersion, coverageClash, deepOpened, type LibraryFacts, namedOf, normDigest } from '../src/session/deepOpened'
import { coverageOf, measuredFromState, scoreSite } from '../src/tools/deep/method'

type Obj = Record<string, any>
const LIB = join(__dirname, '..', '..', 'library', 'assessments')
const NEH = 'northeastern-highlands'
const have = existsSync(join(LIB, NEH, 'v10', 'assessment.deep.json'))

/** A version's bundle as the library keeps it. */
const bundleOf = (id: string, version: number): Obj => parseJson(readFileSync(join(LIB, id, `v${version}`, 'assessment.deep.json'), 'utf8'))

/** A version's status as of today (the last record of its status history). */
function statusOf(id: string, version: number): string {
  const hist: Obj[] = JSON.parse(readFileSync(join(LIB, id, 'status.json'), 'utf8')).history ?? []
  return hist.filter((h) => h.version === version).pop()?.status ?? 'preliminary'
}

/** The versions the library lists for an assessment, as app/deepAssess.ts listedVersions reads the release's catalog. */
function listed(id: string, change: (v: ListedVersion) => void = () => {}): ListedVersion[] {
  const manifest = JSON.parse(readFileSync(join(LIB, id, 'manifest.json'), 'utf8'))
  return (manifest.versions as Obj[]).map((v) => {
    const out: ListedVersion = { version: v.version, status: statusOf(id, v.version), digest: normDigest(v.contentDigest), offered: !id.endsWith('-sqt-adapted') }
    change(out)
    return out
  }).sort((a, b) => a.version - b.version)
}

/** A version as DEEP loads it (app/deepAssess.ts loadRef): the bundle with the library's three stamps. */
function published(id: string, version: number, status = statusOf(id, version)): Obj {
  const out = pyCopy(bundleOf(id, version))
  pySet(out, 'version', version)
  out.lifecycle = status
  out.assessmentRef = `${id}@v${version}`
  return out
}

const facts = (id: string, version: number | null, change?: (v: ListedVersion) => void): LibraryFacts =>
  ({ read: true, versions: listed(id, change), published: version === null ? null : published(id, version) })

/** A value for every metric of a bundle: a point of its own curve's range. */
function values(bundle: Obj): Obj {
  const out: Obj = {}
  for (const fn of bundle.metricsByFunction) {
    for (const m of fn.metrics ?? []) {
      const pts: Obj[] = (m.curveLayers?.[0]?.points ?? m.curve?.points ?? []).filter((p: Obj) => typeof p.x === 'number')
      const xs = pts.map((p) => p.x)
      const rec: Obj = { origin: 'field' }
      pySet(rec, 'value', Number((Math.min(...xs) + (Math.max(...xs) - Math.min(...xs)) * 0.4).toPrecision(4)), true)
      out[m.metricId] = rec
    }
  }
  return out
}

const DELIN = (): Obj => parseJson('{"delineation":{"gnis_name":"Mink Brook","snapped_lat":43.68913,"snapped_lon":-72.255669,"comid":9327034,'
  + '"huc8":"01080104","drainage_area_sqkm":47.3,"reach_length_ft":1000.0,"stream_order":3}}')
const REGION = { level3: { code: '58', name: 'Northeastern Highlands' }, state: { code: 'NH', abbr: 'NH', name: 'New Hampshire' } }

/** The file DEEP saves for a bundle and its values (one scenario, or two when ``second`` gives its values). */
function saved(bundle: Obj, measured: Obj, second: Obj | null = null): string {
  const items: Obj[] = [{ id: 'existing', name: 'Existing Conditions', description: '', state: { measured_values: measured } }]
  if (second) items.push({ id: 's2', name: 'Restored reach', description: '', state: { measured_values: second } })
  return dump(DELIN(), bundle, { version: 1, active: second ? 's2' : 'existing', next: second ? 3 : 2, items }, REGION)
}

/** The file as text with one thing changed in it. */
function edited(text: string, change: (doc: Obj) => void): string {
  const doc = parseJson(text)
  change(doc)
  return pyDumps(doc, { ensureAscii: false, separators: [',', ':'] })
}

/** The bundle's digest worked out again and written wherever the file states it. */
function restamp(doc: Obj): void {
  const b = doc.toolData.assessment
  const d = analyticalDigest(b)
  if ('contentDigest' in b) b.contentDigest = d
  if (b.library) b.library.contentDigest = d
  if (doc.toolData.provenance?.contentDigest) doc.toolData.provenance.contentDigest = d
}

const open = (text: string, lib: LibraryFacts) => deepOpened(text, load(text), lib)
const metricsOf = (b: Obj): Obj[] => b.metricsByFunction.flatMap((fn: Obj) => fn.metrics ?? [])

describe.skipIf(!have)('the content digest', () => {
  it('is the one the library records, for every version it publishes', () => {
    let n = 0
    const wrong: string[] = []
    for (const id of readdirSync(LIB)) {
      const manifest = JSON.parse(readFileSync(join(LIB, id, 'manifest.json'), 'utf8'))
      if (String(manifest.assessmentType || 'deep') !== 'deep') continue
      for (const v of manifest.versions as Obj[]) {
        const b = bundleOf(id, v.version)
        n += 1
        if (analyticalDigest(b) !== v.contentDigest || b.contentDigest !== v.contentDigest) wrong.push(`${id}@v${v.version}`)
        // and every one of them is an assessment DEEP can score, named in one way, whose statement of its coverage holds
        if (bundleProblems(b).length || namedOf(published(id, v.version)).clashes.length) wrong.push(`${id}@v${v.version}: ${bundleProblems(b).join('; ')}`)
        if (coverageClash(b) !== null) wrong.push(`${id}@v${v.version}: ${coverageClash(b)}`)
      }
    }
    expect(wrong).toEqual([])
    expect(n).toBeGreaterThan(100)
  }, 120000)

  it('of a whole bundle, the one a file records for a bundle that states none, is the one Python gives', () => {
    // sha256 of json.dumps(bundle, sort_keys=True, separators=(",", ":"), ensure_ascii=False), worked out
    // in Python over the library's own files (their regions' outlines, long texts and all)
    const want: [string, number, string][] = [
      ['northeastern-highlands', 1, 'sha256:8564237e94a6b0d74c28575c11baa0ee2d4683bd6711f07ec31dc2a765151c07'],
      ['northeastern-highlands', 10, 'sha256:9a6ffd92129844597a7668065f0e22efdfa26474cfcab26c1e7d3a0608e180a6'],
      ['eastern-corn-belt-plains', 9, 'sha256:154cfd00371a6314f05e4b071b230388fc1ac724f72485d2c41afd9387a0cc6d'],
      ['western-gulf-coastal-plain', 1, 'sha256:7b0e00f0ddf8010d3926fd4284a8f8263dcca479ba3eb0ff76b461567b982719'],
    ]
    for (const [id, version, digest] of want) expect(contentDigest(bundleOf(id, version)), `${id}@v${version}`).toBe(digest)
  })

  it('leaves out what is no part of the curves: the status, the stamps, the statements and the key order', () => {
    const b = published(NEH, 10)
    const d = analyticalDigest(b)
    const other = pyClone(b)
    other.lifecycle = 'certified'
    other.assessmentName = 'Another name'
    delete other.functionCoverage
    other.insufficientReferenceSupport = []
    other.region = { ...other.region, name: 'Elsewhere', geometry: null }
    expect(analyticalDigest(other)).toBe(d)
    expect(analyticalDigest(parseJson(pyDumps(b, { sortKeys: true })))).toBe(d)
    // and takes in every point of every curve, the units and the region's code
    const m = pyClone(b)
    const pts = metricsOf(m)[0].curve?.points ?? metricsOf(m)[0].curveLayers[0].points
    pySet(pts[0], 'y', pts[0].y === 0 ? 0.01 : 0, true)
    expect(analyticalDigest(m)).not.toBe(d)
    const u = pyClone(b)
    metricsOf(u)[0].xLabel = 'Something (furlongs)'
    expect(analyticalDigest(u)).not.toBe(d)
    const r = pyClone(b)
    r.region.code = '59'
    expect(analyticalDigest(r)).not.toBe(d)
  })
})

describe.skipIf(!have)('a file DEEP wrote from a published version', () => {
  it('opens with nothing said, and reaches the worksheet as the reader took it', () => {
    for (const [id, version] of [[NEH, 10], [NEH, 1], [NEH, 5], ['eastern-corn-belt-plains', 6], ['eastern-corn-belt-plains', 9]] as [string, number][]) {
      const b = published(id, version)
      const text = saved(b, values(b), values(b))
      const st = load(text)
      const got = deepOpened(text, st, facts(id, version))
      expect(got.stop).toBeNull()
      expect(got.notes).toEqual([])
      expect(got.standing).toBe('published')
      expect(got.ref).toBe(`${id}@v${version}`)
      // the reader's own objects: Save writes what was opened
      expect(got.assessment).toBe(st.assessment)
      expect(got.scenarios).toBe(st.scenarios)
      expect(lifecycleStatus(got.assessment)).toBe(statusOf(id, version))
    }
  })

  it('opens the same when the file came through Python; with its published copy not read, only its curves were checked, and that is said', () => {
    const b = published(NEH, 10)
    const text = saved(b, values(b))
    const st = load(text)
    const got = deepOpened(text, st, { ...facts(NEH, null) })
    expect([got.stop, got.standing]).toEqual([null, 'published'])
    expect(got.assessment).toBe(st.assessment)
    expect(got.notes).toEqual(['The published copy of Northeastern Highlands reference assessment, version 10, could not be read, so only the file\'s metrics '
      + 'and reference curves were checked against it. What else the file states of the assessment is the file\'s own, and was not checked.'])
    // its own statement of its coverage is still held to its metrics, with no published copy to take it from
    const over = edited(text, (doc) => { doc.toolData.assessment.functionCoverage = { ...doc.toolData.assessment.functionCoverage, covered: 12 } })
    expect(open(over, facts(NEH, null)).notes.join(' ')).toMatch(/statement of its coverage does not match its metrics \(it states 12 of 20, and its metrics cover 20 of 20\)/)
    // json.dumps of json.loads: keys sorted here, as a tool that sorts them would write the file
    const sorted = pyDumps(parseJson(text), { sortKeys: true, ensureAscii: true })
    const again = open(sorted, facts(NEH, 10))
    expect([again.stop, again.notes, again.standing]).toEqual([null, [], 'published'])
  })

  it('shows the status the library gives the version today, whatever the file says', () => {
    const b = published(NEH, 10)
    for (const said of ['certified', 'draft', null]) {
      const text = edited(saved(b, values(b)), (doc) => {
        if (said === null) delete doc.toolData.assessment.lifecycle
        else doc.toolData.assessment.lifecycle = said
        if (said === null) delete doc.toolData.provenance.lifecycle
        else doc.toolData.provenance.lifecycle = said
      })
      const st = load(text)
      const got = deepOpened(text, st, facts(NEH, 10))
      expect(got.stop).toBeNull()
      expect(got.notes).toEqual([])
      expect(lifecycleStatus(got.assessment)).toBe('preliminary')
      // a copy where the file read with another status (the file's own is not changed); its own object
      // where it already read so (a bundle that states no status reads as Preliminary)
      expect(got.assessment === st.assessment).toBe(said === null)
      expect(st.assessment.lifecycle).toBe(said ?? undefined)
    }
    // a Draft stays a Draft: nothing a file says of its status promotes it
    const d = published(NEH, 5)
    expect(statusOf(NEH, 5)).toBe('draft')
    for (const said of ['certified', 'preliminary', null]) {
      const text = edited(saved(d, values(d)), (doc) => {
        if (said === null) delete doc.toolData.assessment.lifecycle
        else doc.toolData.assessment.lifecycle = said
      })
      const got = open(text, facts(NEH, 5))
      expect(got.stop).toBeNull()
      expect(lifecycleStatus(got.assessment)).toBe('draft')
    }
  })
})

describe.skipIf(!have)('an assessment that is not what the file says it is', () => {
  const b = () => published(NEH, 10)
  const flip = (doc: Obj) => {
    const m = metricsOf(doc.toolData.assessment).find((x) => x.curve?.points?.length)!
    for (const p of m.curve.points) pySet(p, 'y', Number((1 - p.y).toFixed(6)), true)
  }

  it('is not opened when a reference curve was changed', () => {
    const text = edited(saved(b(), values(b())), flip)
    const got = open(text, facts(NEH, 10))
    expect(got.stop?.join(' ')).toMatch(/is not the one its digest names/)
    expect(got.stop?.join(' ')).toMatch(/Northeastern Highlands reference assessment, version 10/)
    // with the library out of reach too: the bundle's own digest is enough
    expect(open(text, { read: false, versions: [], published: null }).stop?.join(' ')).toMatch(/is not the one its digest names/)
  })

  it('is not opened when the curve was changed and the digest worked out again', () => {
    const text = edited(saved(b(), values(b())), (doc) => {
      flip(doc)
      restamp(doc)
    })
    expect(open(text, facts(NEH, 10)).stop?.join(' ')).toMatch(/not the ones the library published as that version/)
  })

  it('is not opened when a metric\'s unit was changed, or a function taken out', () => {
    const unit = edited(saved(b(), values(b())), (doc) => { metricsOf(doc.toolData.assessment)[3].xLabel = 'Bank angle (furlongs)' })
    expect(open(unit, facts(NEH, 10)).stop?.join(' ')).toMatch(/is not the one its digest names/)
    const fewer = edited(saved(b(), values(b())), (doc) => {
      doc.toolData.assessment.metricsByFunction = doc.toolData.assessment.metricsByFunction.slice(0, 14)
      restamp(doc)
    })
    expect(open(fewer, facts(NEH, 10)).stop?.join(' ')).toMatch(/not the ones the library published as that version/)
  })

  it('is not opened when it is named as another version than its content', () => {
    const rename = (n: number) => edited(saved(b(), values(b())), (doc) => {
      const a = doc.toolData.assessment
      a.version = n
      a.library.version = n
      a.assessmentRef = `${NEH}@v${n}`
      doc.toolData.provenance.version = n
    })
    expect(open(rename(9), facts(NEH, 10)).stop?.join(' ')).toMatch(/not the ones the library published as that version\. They are those of version 10\./)
    expect(open(rename(99), facts(NEH, 10)).stop?.join(' ')).toMatch(/names version 99 .* which the library does not list, .* published version 10/)
  })

  it('is not opened when the file\'s record names another assessment, version or digest', () => {
    const other = published('eastern-corn-belt-plains', 9)
    const swapped = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment = other })
    const got = deepOpened(swapped, load(swapped), facts('eastern-corn-belt-plains', 9))
    expect(got.stop?.join(' ')).toMatch(/record says its values were scored against northeastern-highlands, version 10, and the assessment it holds is eastern-corn-belt-plains, version 9/)
    const version = edited(saved(b(), values(b())), (doc) => { doc.toolData.provenance.version = 3 })
    expect(open(version, facts(NEH, 10)).stop?.join(' ')).toMatch(/scored against northeastern-highlands, version 3/)
    // a record that is no record of an assessment at all
    for (const [key, bad] of [['version', 'ten'], ['version', { a: 1 }], ['contentDigest', 7]] as [string, unknown][]) {
      const text = edited(saved(b(), values(b())), (doc) => { doc.toolData.provenance[key] = bad })
      expect(open(text, facts(NEH, 10)).stop?.join(' '), key).toMatch(/record of its assessment cannot be read/)
    }
    // what a record does not state is not held against the file: one that names the assessment and no more
    const bare = edited(saved(b(), values(b())), (doc) => { doc.toolData.provenance = { assessmentId: NEH, region: doc.toolData.provenance.region } })
    expect([open(bare, facts(NEH, 10)).stop, open(bare, facts(NEH, 10)).notes]).toEqual([null, []])
  })

  it('is not opened when a file of the shared format holds no record of its assessment', () => {
    // DEEP writes the record on every Save: without it nothing ties the values to an assessment, and
    // another published version put in its place would score them with nothing to say it is another
    const v9 = published(NEH, 9)
    const cases: [string, (doc: Obj) => void][] = [
      ['the record taken out', (doc) => { delete doc.toolData.provenance }],
      ['the record a text', (doc) => { doc.toolData.provenance = 'northeastern-highlands v10' }],
      ['the record empty', (doc) => { doc.toolData.provenance = {} }],
      ['the record naming nothing', (doc) => { doc.toolData.provenance = { region: null, assessmentId: { a: 1 } } }],
      ['another published version put in, the record taken out', (doc) => { doc.toolData.assessment = v9; delete doc.toolData.provenance }],
    ]
    for (const [what, change] of cases) {
      const text = edited(saved(b(), values(b())), change)
      const got = deepOpened(text, load(text), facts(NEH, what.startsWith('another') ? 9 : 10))
      expect(got.stop?.join(' '), what).toMatch(/holds no record of the assessment its values were entered for/)
    }
    // a record marked as one the reader made (only a file from before the shared format has such a one) is still the file's record
    const marked = edited(saved(b(), values(b())), (doc) => { Object.assign(doc.toolData.provenance, { version: 9, contentDigest: 'sha256:' + '2'.repeat(64), migratedFrom: 1 }) })
    expect(open(marked, facts(NEH, 10)).stop?.join(' ')).toMatch(/record says its values were scored against northeastern-highlands, version 9/)
    const digest = edited(saved(b(), values(b())), (doc) => { doc.toolData.provenance.contentDigest = 'sha256:' + '0'.repeat(64) })
    expect(open(digest, facts(NEH, 10)).stop?.join(' ')).toMatch(/record of its assessment .* gives another digest/)
  })

  it('holds a bundle that states no digest to the digest of the whole of it in the file\'s record', () => {
    // an assessment of the file's own, with no publisher's digest anywhere: Save records the digest of the whole bundle
    const own = (doc: Obj) => {
      const a = doc.toolData.assessment
      Object.assign(a, { assessmentId: 'my-own-curves', assessmentRef: 'my-own-curves@v10' })
      delete a.contentDigest
      a.library = { version: 10 }
      doc.toolData.provenance.assessmentId = 'my-own-curves'
      doc.toolData.provenance.contentDigest = contentDigest(a)
    }
    const none: LibraryFacts = { read: true, versions: [], published: null }
    const text = edited(saved(b(), values(b())), own)
    expect([open(text, none).stop, open(text, none).standing]).toEqual([null, 'own'])
    // a curve changed after that: the record no longer matches
    const changed = edited(text, flip)
    expect(open(changed, none).stop?.join(' ')).toMatch(/record of its assessment .* gives another digest/)
    // digests compare whatever their case and with or without their prefix
    const upper = edited(saved(b(), values(b())), (doc) => {
      doc.toolData.provenance.contentDigest = doc.toolData.provenance.contentDigest.replace('sha256:', '').toUpperCase()
      doc.toolData.assessment.contentDigest = doc.toolData.assessment.contentDigest.toUpperCase()
    })
    expect([open(upper, facts(NEH, 10)).stop, open(upper, facts(NEH, 10)).standing]).toEqual([null, 'published'])
  })

  it('is not opened when it names itself in two ways, or cannot be scored', () => {
    const two = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment.version = 4 })
    expect(open(two, facts(NEH, 10)).stop?.join(' ')).toMatch(/names its assessment in more than one way \(version 10 and version 4\)/)
    const ref = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment.assessmentRef = 'elsewhere@v10' })
    expect(open(ref, facts(NEH, 10)).stop?.join(' ')).toMatch(/more than one way/)
    const dig = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment.library.contentDigest = 'sha256:' + '1'.repeat(64) })
    expect(open(dig, facts(NEH, 10)).stop?.join(' ')).toMatch(/two digests/)
    const lib = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment.library.libraryId = 'eastern-corn-belt-plains' })
    expect(open(lib, facts(NEH, 10)).stop?.join(' ')).toMatch(/more than one way \(northeastern-highlands and eastern-corn-belt-plains\)/)
    const noNumber = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment.library.version = 'ten' })
    expect(open(noNumber, facts(NEH, 10)).stop?.join(' ')).toMatch(/names a version that is not a whole number/)
    // its ref names a version too, and is all that does where the other two are gone
    const byRef = edited(saved(b(), values(b())), (doc) => {
      const a = doc.toolData.assessment
      delete a.version
      delete a.library.version
      a.assessmentRef = `${NEH}@v3`
      delete doc.toolData.provenance.version
    })
    expect(open(byRef, facts(NEH, 10)).stop?.join(' ')).toMatch(/names Northeastern Highlands reference assessment, version 3, and its metrics or reference curves are not the ones the library published as that version\. They are those of version 10\./)
    const digestNumber = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment.contentDigest = 123 })
    expect(open(digestNumber, facts(NEH, 10)).stop?.join(' ')).toMatch(/states a digest that is no digest/)
    const cases: [string, (a: Obj) => void][] = [
      ['holds no metrics', (a) => { a.metricsByFunction = [] }],
      ['scores a function DEEP does not have', (a) => { a.metricsByFunction[0].functionId = 'no-such-function' }],
      ['holds a metric with no id', (a) => { delete metricsOf(a)[0].metricId }],
      ['no reference curve', (a) => { const m = metricsOf(a)[0]; delete m.curve; delete m.curveLayers }],
      ['whose index leaves 0 to 1', (a) => { const m = metricsOf(a).find((x) => x.curve?.points?.length)!; m.curve.points[0].y = 1.4 }],
      ['whose points are not numbers', (a) => { const m = metricsOf(a).find((x) => x.curve?.points?.length)!; m.curve.points[0].x = 'low' }],
      ['lists a function twice (', (a) => { a.metricsByFunction.push(pyClone(a.metricsByFunction[0])) }],
      ['a curve set with no curve', (a) => { const m = metricsOf(a).find((x) => (x.curveLayers ?? []).length > 1)!; m.curveLayers[1].points = [] }],
      ['a curve with no point on its axis', (a) => { const m = metricsOf(a).find((x) => x.curve?.points?.length)!; for (const pt of m.curve.points) delete pt.x }],
    ]
    for (const [words, change] of cases) {
      const text = edited(saved(b(), values(b())), (doc) => change(doc.toolData.assessment))
      expect(open(text, facts(NEH, 10)).stop?.join(' ')).toContain(words)
    }
    expect(bundleProblems({ assessmentId: '', metricsByFunction: null })).toEqual(['names no assessment', 'holds no metrics'])
  })
})

describe.skipIf(!have)('a file another program wrote out again', () => {
  const b = () => published(NEH, 10)
  /** JSON.parse and JSON.stringify: every value the same, a float that is whole written as an int. */
  const rewritten = (text: string) => JSON.stringify(JSON.parse(text))

  it('holds the published assessment value for value: it opens on the published copy, and that is said', () => {
    const text = saved(b(), values(b()))
    const again = rewritten(text)
    // (the numbers' text is another: the digest of the file's own copy is not the published one any more)
    expect(analyticalDigest(load(again).assessment)).not.toBe(b().contentDigest)
    const lib = facts(NEH, 10)
    const got = open(again, lib)
    expect(got.stop).toBeNull()
    expect(got.standing).toBe('published')
    expect(got.assessment).toBe(lib.published)
    expect(got.notes).toEqual(['Another program wrote this file out again: its numbers are written another way, and its metrics and reference curves are '
      + 'still those of Northeastern Highlands reference assessment, version 10, value for value. The published copy is shown, and saving writes it.'])
    // said once
    expect(open(dump(DELIN(), got.assessment, got.scenarios!, REGION), facts(NEH, 10)).notes).toEqual([])
  })

  it('is still not opened when a curve was changed too, or when there is no published copy to hold it to', () => {
    const changed = rewritten(edited(saved(b(), values(b())), (doc) => {
      const m = metricsOf(doc.toolData.assessment).find((x) => x.curve?.points?.length)!
      pySet(m.curve.points[1], 'y', m.curve.points[1].y === 0.5 ? 0.6 : 0.5, true)
    }))
    expect(open(changed, facts(NEH, 10)).stop?.join(' ')).toMatch(/is not the one its digest names/)
    const again = rewritten(saved(b(), values(b())))
    expect(open(again, facts(NEH, null)).stop?.join(' ')).toMatch(/is not the one its digest names/)
    expect(open(again, { read: false, versions: [], published: null }).stop?.join(' ')).toMatch(/is not the one its digest names/)
  })

  it('asks for the copy of the version the file names when its content is no listed version\'s', () => {
    const vs = listed(NEH)
    expect(copyVersion(b(), vs)?.version).toBe(10)
    expect(copyVersion(JSON.parse(JSON.stringify(b())), vs)?.version).toBe(10)
    // none for a version DEEP does not offer, or does not list
    expect(copyVersion(b(), listed(NEH, (v) => { v.offered = false }))).toBeNull()
    expect(copyVersion({ ...b(), version: 99, library: { ...b().library, version: 99 }, assessmentRef: `${NEH}@v99` }, vs)).toBeNull()
  })
})

describe.skipIf(!have)('an assessment the library does not publish', () => {
  /** The same curves under an id of the file's own, self-consistent: nothing in it contradicts itself. */
  const own = (status: string | null, change: (a: Obj) => void = () => {}) => edited(saved(published(NEH, 10), values(published(NEH, 10))), (doc) => {
    const a = doc.toolData.assessment
    a.assessmentId = 'my-own-curves'
    a.assessmentName = 'My own curves'
    a.library.libraryId = 'my-own-curves'
    a.assessmentRef = 'my-own-curves@v10'
    if (status === null) delete a.lifecycle
    else a.lifecycle = status
    doc.toolData.provenance.assessmentId = 'my-own-curves'
    change(a)
    restamp(doc)
  })
  const none: LibraryFacts = { read: true, versions: [], published: null }

  it('is the file\'s own: scored on its curves, and a Draft whatever the file calls it', () => {
    for (const said of ['certified', 'preliminary', 'draft', null]) {
      const text = own(said)
      const st = load(text)
      const got = deepOpened(text, st, none)
      expect(got.stop).toBeNull()
      expect(got.standing).toBe('own')
      expect(lifecycleStatus(got.assessment)).toBe('draft')
      expect(got.notes).toHaveLength(1)
      expect(got.notes[0]).toMatch(/My own curves, version 10\) is not one the library publishes/)
      expect(got.notes[0]).toMatch(/shown as a Draft/)
      expect(got.notes[0].includes('the file calls it')).toBe(said === 'certified' || said === 'preliminary')
      if (said === 'certified') expect(got.notes[0]).toContain('(the file calls it Final)')
      // its curves are the file's: the same scores as the published version gives
      expect(got.assessment.metricsByFunction).toBe(st.assessment.metricsByFunction)
      expect(got.ref).toBe('my-own-curves@v10')
    }
  })

  it('has its own statement of its coverage held to its metrics', () => {
    const text = own('draft', (a) => { a.metricsByFunction = a.metricsByFunction.slice(0, 14) })
    const got = open(text, none)
    expect(got.stop).toBeNull()
    expect(got.notes.join(' ')).toMatch(/statement of its coverage does not match its metrics \(it states 20 of 20, and its metrics cover 14 of 20\)/)
    expect(got.assessment.functionCoverage).toBeUndefined()
    expect(coverageOf(got.assessment)).toMatchObject({ total: 20, covered: 14, declared: false })
    // and exclusions it counts and does not document
    const counted = open(own('draft', (a) => {
      a.metricsByFunction = a.metricsByFunction.slice(0, 14)
      a.functionCoverage = { total: 20, covered: 14, excluded: 99, missing: 0, exclusions: [] }
    }), none)
    expect(counted.notes.join(' ')).toMatch(/it states 99 documented exclusions, and documents 0 of the 6 functions it leaves out/)
    expect(counted.assessment.functionCoverage).toBeUndefined()
    // so is a total other than DEEP's 20 functions
    const fifteen = open(own('draft', (a) => { a.functionCoverage = { ...a.functionCoverage, total: 15 } }), none)
    expect(fifteen.notes.join(' ')).toMatch(/it states 20 of 15, and its metrics cover 20 of 20/)
    // a statement that does match is kept
    const kept = open(own('draft'), none)
    expect(kept.assessment.functionCoverage).toBeDefined()
    expect(kept.notes).toHaveLength(1)
  })

  it('says so each time, and no more than that, once the file is saved again', () => {
    const first = open(own('certified'), none)
    const again = dump(DELIN(), first.assessment, first.scenarios!, REGION)
    const second = open(again, none)
    expect(second.stop).toBeNull()
    expect(second.notes).toHaveLength(1)
    expect(second.notes[0]).toMatch(/is not one the library publishes/)
    expect(second.notes[0]).not.toContain('the file calls it')
  })

  it('a file that names no version is shown as the published version its curves are', () => {
    const b = published(NEH, 10)
    const bare = pyCopy(b)
    for (const k of ['contentDigest', 'library', 'version', 'lifecycle', 'assessmentRef']) delete bare[k]
    const text = pyDumps({ delineation: DELIN(), assessment: bare, measured_values: values(b) })
    const st = load(text)
    const lib = facts(NEH, 10)
    expect(contentVersion(st.assessment, lib.versions)?.version).toBe(10)
    const got = deepOpened(text, st, lib)
    expect(got.stop).toBeNull()
    expect(got.standing).toBe('published')
    expect(got.assessment).toBe(lib.published)
    expect(got.ref).toBe(`${NEH}@v10`)
    expect(got.notes).toHaveLength(2)
    expect(got.notes[0]).toMatch(/^This file is from before DEEP kept a record of the assessment its values were entered for/)
    expect(got.notes[1]).toMatch(/does not say which version .* published version 10, so it is shown as that version/)
    // saved again, it opens with nothing more to say
    const again = dump(DELIN(), got.assessment, got.scenarios!, REGION)
    expect(open(again, facts(NEH, 10)).notes).toEqual([])
  })

  it('a file that names no version is shown as the newest version with its content, one DEEP offers before one it does not', () => {
    const b = published(NEH, 10)
    const bare = pyCopy(b)
    for (const k of ['contentDigest', 'library', 'version', 'lifecycle', 'assessmentRef']) delete bare[k]
    const d = normDigest(b.contentDigest)
    const v = (version: number, offered: boolean): ListedVersion => ({ version, status: 'preliminary', digest: d, offered })
    expect(contentVersion(bare, [v(3, true), v(7, true), v(5, true)])?.version).toBe(7)
    expect(contentVersion(bare, [v(3, true), v(7, false), v(5, false)])?.version).toBe(3)
    expect(contentVersion(bare, [v(3, false), v(7, false), v(5, false)])?.version).toBe(7)
    expect(contentVersion(bare, [{ ...v(3, true), digest: 'ff' }])).toBeNull()
    // one that names a version is that version or none
    expect(contentVersion(b, [v(3, true), v(10, false)])?.version).toBe(10)
    expect(contentVersion(b, [v(3, true), v(7, true)])).toBeNull()
  })

  it('a file whose copy lacks only what the library stamps on it is given the published copy, with nothing said', () => {
    const b = published(NEH, 10)
    const text = edited(saved(b, values(b)), (doc) => { delete doc.toolData.assessment.assessmentRef })
    const lib = facts(NEH, 10)
    const got = open(text, lib)
    expect([got.stop, got.notes, got.standing]).toEqual([null, [], 'published'])
    expect(got.assessment).toBe(lib.published)
  })

  it('a file from before the shared format opens as the same published version', () => {
    const b = published(NEH, 10)
    // schema 2 kept the record: held to it, and nothing to say
    const v2 = pyDumps({ schemaVersion: 2, provenance: { assessmentId: NEH, version: 10, lifecycle: 'preliminary', contentDigest: b.contentDigest },
      delineation: DELIN(), assessment: b, measured_values: values(b) })
    const got2 = open(v2, facts(NEH, 10))
    expect([got2.stop, got2.notes, got2.standing, got2.ref]).toEqual([null, [], 'published', `${NEH}@v10`])
    const other = edited(v2, (doc) => { doc.provenance.version = 9 })
    expect(open(other, facts(NEH, 10)).stop?.join(' ')).toMatch(/record says its values were scored against northeastern-highlands, version 9/)
    // before that there was no record: the file opens, and Open says that it cannot tell
    const v1 = pyDumps({ delineation: DELIN(), assessment: b, measured_values: values(b) })
    const got1 = open(v1, facts(NEH, 10))
    expect([got1.stop, got1.standing, got1.ref]).toEqual([null, 'published', `${NEH}@v10`])
    expect(got1.notes).toEqual(['This file is from before DEEP kept a record of the assessment its values were entered for, so DEEP cannot tell whether the '
      + 'assessment it holds (Northeastern Highlands reference assessment, version 10) is that one. Saving writes the record from now on.'])
    // said once: the file Save then writes has its record
    expect(open(dump(DELIN(), got1.assessment, got1.scenarios!, REGION), facts(NEH, 10)).notes).toEqual([])
  })
})

describe.skipIf(!have)('a file with no assessment', () => {
  const none: LibraryFacts = { read: true, versions: [], published: null }
  const b = published(NEH, 10)

  it('a site saved before an assessment was taken opens with nothing said', () => {
    const text = dump(DELIN(), {}, { version: 1, active: 'existing', next: 2, items: [{ id: 'existing', name: 'Existing Conditions', description: '', state: { measured_values: {} } }] }, REGION)
    const st = load(text)
    const got = deepOpened(text, st, none)
    expect([got.stop, got.notes, got.standing, got.ref]).toEqual([null, [], 'none', null])
    expect(got.scenarios).toBe(st.scenarios)
  })

  it('what the reader left out of its scenario list is still said', () => {
    const text = dump(DELIN(), {}, { version: 1, active: 'existing', next: 2, items: [
      { id: 'existing', name: 'Existing Conditions', description: '', state: { measured_values: {} } },
      { name: 'No id here', description: '', state: { measured_values: {} } }] }, REGION)
    const got = open(text, none)
    expect([got.stop, got.standing]).toEqual([null, 'none'])
    expect(got.notes.join(' ')).toMatch(/Open left out one entry of the file's scenario list\. "No id here" has no id\./)
  })

  it('values with no assessment to score them against are left out, and that is said', () => {
    // the assessment taken out of a saved file, and the same as a file from before the shared format
    const cut = edited(saved(b, values(b), values(b)), (doc) => { delete doc.toolData.assessment })
    const old = pyDumps({ delineation: DELIN(), measured_values: values(b) })
    const gone = edited(saved(b, values(b)), (doc) => { doc.toolData = {} })
    const described = dump(DELIN(), {}, { version: 1, active: 'existing', next: 2, items: [{ id: 'existing', name: 'Existing Conditions', description: 'Before the culvert', state: { measured_values: {} } }] }, REGION)
    for (const text of [cut, old, gone, described]) {
      const got = open(text, none)
      expect(got.stop).toBeNull()
      expect(got.standing).toBe('none')
      expect(got.scenarios).toBeNull()
      expect(got.notes).toEqual(['The file holds no assessment to score its values against, so its scenarios and their values are left out. Saving writes the file without them.'])
    }
  })
})

describe.skipIf(!have)('what the library says of a version', () => {
  const b = () => published(NEH, 10)

  it('one it no longer offers in DEEP is said, and the file still opens on the published curves', () => {
    const text = saved(b(), values(b()))
    const retired = open(text, facts(NEH, null, (v) => { if (v.version === 10) Object.assign(v, { status: 'retired', offered: false }) }))
    expect(retired.stop).toBeNull()
    expect(retired.standing).toBe('withdrawn')
    expect(retired.notes).toHaveLength(1)
    expect(retired.notes[0]).toMatch(/no longer offers version 10 of Northeastern Highlands reference assessment in DEEP \(it lists it as Retired\)/)
    expect(retired.notes[0]).toMatch(/What else the file states of the assessment is the file's own, and was not checked\.$/)
    // Preliminary and Final are the library's words: under any other word of its, the version reads as a Draft
    expect(retired.notes[0]).toContain('It is shown as a Draft (the file calls it Preliminary).')
    expect(lifecycleStatus(retired.assessment)).toBe('draft')
    for (const word of ['retired', 'revised', 'under_review']) {
      const claimed = edited(text, (doc) => { doc.toolData.assessment.lifecycle = 'certified' })
      const got = open(claimed, facts(NEH, null, (v) => { if (v.version === 10) Object.assign(v, { status: word, offered: false }) }))
      expect(lifecycleStatus(got.assessment), word).toBe('draft')
      expect(got.notes[0], word).toContain('It is shown as a Draft (the file calls it Final).')
    }
    const hidden = open(text, facts(NEH, null, (v) => { if (v.version === 10) Object.assign(v, { status: 'draft', offered: false }) }))
    expect(hidden.notes[0]).toMatch(/no longer offers version 10 .* in DEEP\. /)
    expect(lifecycleStatus(hidden.assessment)).toBe('draft')
  })

  it('one it lists without a digest is said, and reads with the library\'s status', () => {
    const text = edited(saved(b(), values(b())), (doc) => { doc.toolData.assessment.lifecycle = 'certified' })
    const got = open(text, facts(NEH, null, (v) => { if (v.version === 10) v.digest = null }))
    expect(got.stop).toBeNull()
    expect(got.notes).toHaveLength(1)
    expect(got.notes[0]).toMatch(/lists Northeastern Highlands reference assessment, version 10 without a digest, so the file's copy of it could not be checked/)
    // unchecked, so a Draft, whatever the file and the library call it
    expect(got.notes[0]).toMatch(/shown as a Draft until it can be checked \(the file calls it Final\)\.$/)
    expect(lifecycleStatus(got.assessment)).toBe('draft')
  })

  it('out of reach, the file opens on its own curves and the page says it was not checked', () => {
    const text = saved(b(), values(b()))
    const st = load(text)
    const got = deepOpened(text, st, { read: false, versions: [], published: null })
    expect(got.stop).toBeNull()
    expect(got.standing).toBe('unchecked')
    expect(got.notes).toHaveLength(1)
    expect(got.notes[0]).toMatch(/library could not be reached, .* was not checked against the published one/)
    // Preliminary and Final are the library's words: unchecked, the file reads as a Draft, on its own curves
    expect(got.notes[0]).toMatch(/shown as a Draft until it can be checked \(the file calls it Preliminary\)\.$/)
    expect(lifecycleStatus(got.assessment)).toBe('draft')
    expect(got.assessment.metricsByFunction).toBe(st.assessment.metricsByFunction)
    expect(st.assessment.lifecycle).toBe('preliminary')
    // a Draft's file is handed on as it is, and nothing is said of what it is called
    const d = published(NEH, 5)
    const draft = saved(d, values(d))
    const sd = load(draft)
    const gd = deepOpened(draft, sd, { read: false, versions: [], published: null })
    expect(gd.assessment).toBe(sd.assessment)
    expect(gd.notes[0]).not.toContain('the file calls it')
    // checked again once the library is back, the file Save wrote meanwhile reads with the library's status
    const again = open(dump(DELIN(), got.assessment, got.scenarios!, REGION), facts(NEH, 10))
    expect([again.stop, again.notes, lifecycleStatus(again.assessment)]).toEqual([null, [], 'preliminary'])
  })

  it('statements the file changed outside its curves are the published ones again, and that is said once', () => {
    const text = edited(saved(b(), values(b())), (doc) => {
      const a = doc.toolData.assessment
      a.functionCoverage = { ...a.functionCoverage, covered: 20, excluded: 0 }
      a.insufficientReferenceSupport = []
      a.assessmentName = 'A better name'
    })
    const lib = facts(NEH, 10)
    const got = open(text, lib)
    expect(got.stop).toBeNull()
    expect(got.assessment).toBe(lib.published)
    expect(got.notes).toHaveLength(1)
    expect(got.notes[0]).toMatch(/differs from the published one outside its reference curves \(.*the metrics it does not score.*\)\. The published copy is shown/)
    expect(got.notes[0]).toContain('its name')
    // (named as the library names it: the file's own name is one of the things that differ)
    expect(got.notes[0]).toMatch(/^The file's copy of Northeastern Highlands reference assessment, version 10,/)
    expect(got.notes[0]).not.toContain('A better name')
    const again = dump(DELIN(), got.assessment, got.scenarios!, REGION)
    expect(open(again, facts(NEH, 10)).notes).toEqual([])
  })
})

describe.skipIf(!have)('the values of a file', () => {
  const b = published(NEH, 10)
  // (a metric that informs two functions is listed under both: each once here)
  const ms = metricsOf(b).filter((m, i, all) => all.findIndex((x) => x.metricId === m.metricId) === i)
  const strat = ms.find((m) => (m.curveLayers ?? []).length > 1)!
  const plain = ms.filter((m) => m !== strat)

  it('a value that is no number is left blank and named; one written as text is read as its number', () => {
    const text = edited(saved(b, values(b)), (doc) => {
      const mv = doc.scenarios.items[0].state.measured_values
      mv[plain[0].metricId].value = '12 ft'
      mv[plain[1].metricId].value = { amount: 12 }
      mv[plain[2].metricId].value = true
      mv[plain[3].metricId].value = [3]
      mv[plain[4].metricId].value = NaN
      mv[plain[5].metricId].value = ' 12.50 '
      mv[plain[6].metricId].value = '0x1A'
    })
    const st = load(text)
    const got = deepOpened(text, st, facts(NEH, 10))
    expect(got.stop).toBeNull()
    const mv = got.scenarios!.items[0].state.measured_values
    for (const i of [0, 1, 2, 3, 4, 6]) expect(mv[plain[i].metricId].value).toBeNull()        // "0x1A" is no number a person wrote
    expect(mv[plain[5].metricId].value).toBe(12.5)
    expect(isMarkedFloat(mv[plain[5].metricId], 'value')).toBe(true)
    expect(got.notes).toHaveLength(2)
    expect(got.notes[0]).toMatch(/^Open left 6 values blank\. DEEP scores a number, and the file holds "12 ft" for /)
    expect(got.notes[0]).toMatch(/ in Existing Conditions/)
    expect(got.notes[1]).toMatch(/^A value was written as text and is read as a number \("12\.50" for /)
    // none of them is scored: the reader's own values would have scored each at the far end of its curve
    const before = scoreSite(b, measuredFromState(st.scenarios!.items[0].state.measured_values))[1]
    const after = scoreSite(b, measuredFromState(mv))[1]
    const idx = (res: Obj, m: Obj) => Object.values(res).map((r: any) => r.metricIndices[m.metricId]).find((x) => x !== undefined)
    expect(idx(before, plain[0])).not.toBeNull()
    for (const i of [0, 1, 2, 3, 4]) expect(idx(after, plain[i])).toBeNull()
    // the file's own values are not changed
    expect(st.scenarios!.items[0].state.measured_values[plain[0].metricId].value).toBe('12 ft')
    // said once: the file Save then writes has nothing more to say
    expect(open(dump(DELIN(), got.assessment, got.scenarios!, REGION), facts(NEH, 10)).notes).toEqual([])
  })

  it('a curve set its metric does not have, an entry for another metric, a note and photos that are not what DEEP writes', () => {
    const text = edited(saved(b, values(b), values(b)), (doc) => {
      const mv = doc.scenarios.items[1].state.measured_values
      Object.assign(mv[strat.metricId], { stratum: 'no-such-class', stratumAuto: false })
      mv['no-such-metric'] = { value: 5.0, origin: 'field' }
      mv[plain[0].metricId].note = 12
      mv[plain[1].metricId].photos = 'IMG_0042.jpg'
      mv[plain[2].metricId].photos = [{ id: 'p1', uri: 'https://example.org/a.jpg' }, 'loose', { id: 'p2', uri: 'data:image/jpeg;base64,AAAA' }]
      mv[plain[3].metricId] = 7
    })
    const got = open(text, facts(NEH, 10))
    expect(got.stop).toBeNull()
    const mv = got.scenarios!.items[1].state.measured_values
    expect(mv[strat.metricId].stratum).toBeUndefined()
    expect(mv[strat.metricId].stratumAuto).toBeUndefined()
    expect('no-such-metric' in mv).toBe(false)
    expect(mv[plain[0].metricId].note).toBeUndefined()
    expect(mv[plain[1].metricId].photos).toBeUndefined()
    expect(mv[plain[2].metricId].photos).toHaveLength(2)
    expect(plain[3].metricId in mv).toBe(false)
    const said = got.notes.join(' | ')
    expect(said).toMatch(/A metric names a curve set it does not have \("no-such-class" for .* in Restored reach\)/)
    expect(said).toMatch(/Open left out an entry for a metric this assessment does not have \(no-such-metric in Restored reach\)/)
    expect(said).toMatch(/Open left out an entry that is not a value record/)
    expect(said).toMatch(/A note is not text, and is left out/)
    expect(said).toMatch(/The photos of a metric could not be read, and are left out/)
    expect(said).toMatch(/2 photos are not shown, because they are not saved in the file as images/)
    // the other scenario is as it was
    expect(pyDumps(got.scenarios!.items[0])).toBe(pyDumps(load(text).scenarios!.items[0]))
    // said once, but for the photo that is still no image
    const again = open(dump(DELIN(), got.assessment, got.scenarios!, REGION), facts(NEH, 10))
    expect(again.notes).toHaveLength(1)
    expect(again.notes[0]).toMatch(/^A photo is not shown/)
  })

  it('a mark that is neither true nor false is no mark, and a desktop value that is no number is computed again', () => {
    const text = edited(saved(b, values(b)), (doc) => {
      const mv = doc.scenarios.items[0].state.measured_values
      mv[plain[0].metricId].na = 'false'
      mv[plain[1].metricId].na = 1
      Object.assign(mv[plain[2].metricId], { origin: 'desktop', source: 'StreamCat lookup engine', value: '12 percent' })
      mv[plain[3].metricId].na = true
      mv[plain[4].metricId].na = false
    })
    const st = load(text)
    const got = deepOpened(text, st, facts(NEH, 10))
    const mv = got.scenarios!.items[0].state.measured_values
    // (read by whether it is empty, the text "false" took the value out of the score with nothing said)
    expect(measuredFromState(st.scenarios!.items[0].state.measured_values)[plain[0].metricId].na).toBe(true)
    expect('na' in mv[plain[0].metricId]).toBe(false)
    expect('na' in mv[plain[1].metricId]).toBe(false)
    expect([mv[plain[3].metricId].na, mv[plain[4].metricId].na]).toEqual([true, false])
    expect(got.notes).toHaveLength(2)
    expect(got.notes[0]).toMatch(/^Open left a value blank\. DEEP scores a number, and the file holds "12 percent" for .* in Existing Conditions\. It was a desktop value, and is computed again\.$/)
    expect(got.notes[1]).toMatch(/^2 metrics are marked not applicable by something that is neither true nor false \("false" for .* and 1 for .*\)\. DEEP takes each as applicable\.$/)
    expect(open(dump(DELIN(), got.assessment, got.scenarios!, REGION), facts(NEH, 10)).notes).toEqual([])
  })

  it('says what the reader left out of the scenario list, as SFARI and EASI do', () => {
    const text = edited(saved(b, values(b), values(b)), (doc) => { delete doc.scenarios.items[1].id })
    const got = open(text, facts(NEH, 10))
    expect(got.stop).toBeNull()
    expect(got.notes.join(' ')).toMatch(/Open left out one entry of the file's scenario list\. "Restored reach" has no id\./)
    expect(got.notes.join(' ')).toMatch(/saved on a scenario that was not read, so Existing Conditions is shown/)
  })

  it('a scenario whose values are not values is shown empty, and that is said once', () => {
    for (const bad of [7, null, 'none', [1], { measured_values: 'none' }, { measured_values: [] }]) {
      const text = edited(saved(b, values(b), values(b)), (doc) => { doc.scenarios.items[1].state = bad })
      const got = open(text, facts(NEH, 10))
      expect(got.stop).toBeNull()
      expect(got.notes).toEqual(['The values of Restored reach could not be read, so it is shown with nothing entered. Saving writes it so.'])
      expect(got.scenarios!.items[1].state).toEqual({ measured_values: {} })
      expect(pyDumps(got.scenarios!.items[0])).toBe(pyDumps(load(text).scenarios!.items[0]))
      expect(open(dump(DELIN(), got.assessment, got.scenarios!, REGION), facts(NEH, 10)).notes).toEqual([])
    }
    // a scenario with nothing entered yet is what DEEP writes
    const empty = edited(saved(b, values(b), values(b)), (doc) => { doc.scenarios.items[1].state = { measured_values: {} } })
    expect(open(empty, facts(NEH, 10)).notes).toEqual([])
  })

  it('a curve set the reach chose, a pooled one and a note that is text are left as they are', () => {
    const text = edited(saved(b, values(b)), (doc) => {
      const mv = doc.scenarios.items[0].state.measured_values
      Object.assign(mv[strat.metricId], { stratum: String(strat.curveLayers[1].stratum), stratumAuto: true, note: 'Measured at the riffle.' })
      Object.assign(mv[plain[0].metricId], { stratum: '', na: true, photos: [] })
    })
    const st = load(text)
    const got = deepOpened(text, st, facts(NEH, 10))
    expect(got.notes).toEqual([])
    expect(got.scenarios).toBe(st.scenarios)
  })
})

describe('the versions the catalog lists', () => {
  afterAll(() => resetCatalog())

  it('are all of an assessment\'s, offered in DEEP or not, with the digest each is recorded under', async () => {
    resetCatalog()
    const doc = { assessments: [
      { id: 'a-b', versions: [
        { version: 2, status: 'Preliminary', contentDigest: 'SHA256:ABCD', assets: { bundle: { name: 'a-b-v2.deep.json' } } },
        { version: 1, status: 'retired', contentDigest: 'sha256:0011', assets: { bundle: { name: 'a-b-v1.deep.json' } } },
        { version: 3, status: 'draft', visibleInDeep: false, contentDigest: 'ee', assets: { bundle: { name: 'a-b-v3.deep.json' } } },
        { version: 2, status: 'certified', contentDigest: 'ffff' },
        { version: 0, status: 'draft' }, { version: 4 },
      ] },
      { id: 'easi-screening', type: 'easi', versions: [{ version: 1, status: 'certified' }] },
      { id: 'mn-sqt-adapted', versions: [{ version: 1, status: 'preliminary', contentDigest: 'aa', assets: { bundle: { name: 'x.deep.json' } } }] },
    ] }
    const bytes = new TextEncoder().encode(JSON.stringify(doc)).buffer
    const src = { ready: async () => {}, bytesOf: async () => bytes } as unknown as DataSource
    expect(await listedVersions(src, 'a-b')).toEqual([
      { version: 1, status: 'retired', digest: '0011', offered: false },
      { version: 2, status: 'preliminary', digest: 'abcd', offered: true },
      { version: 3, status: 'draft', digest: 'ee', offered: false },
    ])
    expect(await listedVersions(src, 'mn-sqt-adapted')).toEqual([{ version: 1, status: 'preliminary', digest: 'aa', offered: false }])
    expect(await listedVersions(src, 'easi-screening')).toEqual([])
    expect(await listedVersions(src, 'nothing-here')).toEqual([])
    expect(await listedVersions(src, '')).toEqual([])
  })

  it('cannot be read without the library, and the reason is passed on', async () => {
    resetCatalog()
    const src = { ready: async () => {}, bytesOf: async () => { throw new TypeError('Failed to fetch') } } as unknown as DataSource
    await expect(listedVersions(src, 'a-b')).rejects.toThrow('Failed to fetch')
  })
})

describe.skipIf(!have)('the worksheet\'s check that a file can be shown whole', () => {
  // the worksheet registers its downloads and writes the page's outputs: a page that holds nothing
  const leaf = (): Obj => ({ addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {}, querySelector: () => null, querySelectorAll: () => [],
    setAttribute() {}, classList: { add() {}, remove() {}, contains: () => false }, style: {}, innerHTML: '', textContent: '' })
  // (an element a notice is written into has its own parts)
  const el = (): Obj => ({ ...leaf(), querySelector: () => leaf() })
  const touched: string[] = []
  const page = { addEventListener() {}, removeEventListener() {}, getElementById: (id: string) => { touched.push(id); return null }, querySelector: () => null,
    querySelectorAll: () => [], createElement: () => el(), body: el(), documentElement: el() }
  let drawCheck: any
  let DeepWorksheet: any

  beforeAll(async () => {
    vi.stubGlobal('document', page)
    vi.stubGlobal('addEventListener', () => {})
    vi.stubGlobal('removeEventListener', () => {})
    vi.stubGlobal('window', globalThis)
    ;({ drawCheck, DeepWorksheet } = await import('../src/tools/deep/worksheet'))
  }, 120_000)
  afterAll(() => vi.unstubAllGlobals())

  const b = published(NEH, 10)

  it('passes a file DEEP wrote, and one Open put right, without touching the page', () => {
    touched.length = 0
    const text = saved(b, values(b), values(b))
    const got = open(text, facts(NEH, 10))
    expect(() => drawCheck({}, got.assessment, load(text).delineation, got.scenarios)).not.toThrow()
    const odd = edited(text, (doc) => {
      const mv = doc.scenarios.items[0].state.measured_values
      const ids = Object.keys(mv)
      mv[ids[0]].value = '12 ft'
      mv[ids[1]].note = 12
      mv[ids[2]].photos = 'IMG_0042.jpg'
      mv[ids[3]] = 7
    })
    const fixed = open(odd, facts(NEH, 10))
    expect(() => drawCheck({}, fixed.assessment, load(odd).delineation, fixed.scenarios)).not.toThrow()
    // a file with no site and one with no assessment are drawn too
    expect(() => drawCheck({}, got.assessment, {}, got.scenarios)).not.toThrow()
    expect(() => drawCheck({}, null, load(text).delineation, null)).not.toThrow()
    expect(touched).toEqual([])
  })

  it('stops where the page would have stopped part way: the values as the reader takes them, a site that is no site', () => {
    const text = saved(b, values(b))
    const odd = edited(text, (doc) => { doc.scenarios.items[0].state.measured_values[metricsOf(b)[0].metricId].note = 12 })
    // (the reader's own values, without Open's settling: the note that is no text stops the function's page)
    expect(() => drawCheck({}, b, load(odd).delineation, load(odd).scenarios)).toThrow()
    expect(() => drawCheck({}, open(odd, facts(NEH, 10)).assessment, load(odd).delineation, open(odd, facts(NEH, 10)).scenarios)).not.toThrow()
  })

  it('draws every scenario and the report, not only the page shown', () => {
    const text = saved(b, values(b), values(b))
    // the scenario that is not the one shown (the reader's own values, without Open's settling)
    const other = edited(text, (doc) => { doc.scenarios.items[0].state.measured_values[metricsOf(b)[0].metricId].note = 12 })
    expect(load(other).scenarios!.active).toBe('s2')
    expect(() => drawCheck({}, b, load(other).delineation, load(other).scenarios)).toThrow()
    // a site the function pages take and the report does not: its latitude an object
    const site = edited(text, (doc) => { doc.delineation.delineation.snapped_lat = { deg: 43 } })
    expect(() => drawCheck({}, b, load(site).delineation, load(site).scenarios)).toThrow()
    // a stream's name that is no text stops the summary of the report
    const name = edited(text, (doc) => { doc.delineation.delineation.gnis_name = 7 })
    expect(() => drawCheck({}, b, load(name).delineation, load(name).scenarios)).toThrow()
    // a reach whose outline holds something that is no feature stops the report's GeoJSON, and nothing else here
    const reach = edited(text, (doc) => { doc.delineation.reach_geojson = { type: 'FeatureCollection', features: [null] } })
    expect(() => drawCheck({}, b, load(reach).delineation, load(reach).scenarios)).toThrow()
  })

  it('a file with no entry for Existing Conditions is said once: the page\'s own Save writes it with nothing entered', () => {
    const text = edited(saved(b, values(b), values(b)), (doc) => { doc.scenarios.items.shift() })
    const first = open(text, facts(NEH, 10))
    expect(first.stop).toBeNull()
    expect(first.notes.join(' ')).toMatch(/has no entry for Existing Conditions, so it is shown with nothing entered/)
    // the worksheet's own Save of what Open handed it
    const delin = load(text).delineation
    const ws = new DeepWorksheet({ data: {}, step: () => 'measure', delin: () => delin, engineState: () => null, engineLine: () => '', lookupStatus: () => '',
      sourceReady: () => false, loaded: () => first.assessment, ref: () => first.ref, setStep: () => {} }, true)
    ws.restore(first.scenarios)
    const again = ws.saveText(delin, first.assessment, REGION)
    expect(parseJson(again).scenarios.items[0]).toMatchObject({ id: 'existing', state: { measured_values: {} } })
    expect(open(again, facts(NEH, 10)).notes).toEqual([])
  })

  it('a value its assessor emptied is not filled in again by the desktop values', () => {
    const delin = DELIN()
    const ws = new DeepWorksheet({ data: {}, step: () => 'basin', delin: () => delin, engineState: () => null, engineLine: () => '', lookupStatus: () => '',
      sourceReady: () => true, loaded: () => b, ref: () => `${NEH}@v10`, setStep: () => {} }, true)
    const [m0, m1, m2, m3] = metricsOf(b).map((m) => m.metricId)
    ws.restore({ version: 1, active: 'existing', next: 3, items: [
      { id: 'existing', name: 'Existing Conditions', description: '', state: { measured_values: {
        [m0]: { value: null, origin: 'field', source: 'StreamCat lookup engine', basis: 'streamcat' },       // emptied by the assessor
        [m1]: { stratum: 'x', stratumAuto: true },                                                           // never entered
        [m2]: { value: null, na: true },                                                                     // not applicable
        [m3]: { value: 4.5, origin: 'field' } } } },                                                         // entered
      { id: 's2', name: 'Restored reach', description: '', state: { measured_values: { [m0]: { value: null, origin: 'field' }, [m1]: {} } } }] })
    const res = Object.fromEntries([m0, m1, m2, m3].map((mid, i) => [mid, { value: 1.5 + i, origin: 'desktop', source: 'desk', basis: 'streamcat', engine: false }]))
    ws.computeDone(ws.computeGen, ws.siteKey(), res)
    expect(ws.measured[m0].value).toBeNull()
    expect(ws.measured[m0].origin).toBe('field')
    expect(ws.measured[m1]).toMatchObject({ value: 2.5, origin: 'desktop' })
    expect(ws.measured[m2].value).toBeNull()
    expect(ws.measured[m3]).toMatchObject({ value: 4.5, origin: 'field' })
    const other = ws.scenarios.items[1].state.measured_values
    expect(other[m0].value).toBeNull()
    expect(other[m1]).toMatchObject({ value: 2.5, origin: 'desktop' })
  })
})
