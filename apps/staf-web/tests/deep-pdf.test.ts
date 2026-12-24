// DEEP's report and metrics PDFs against DEEP's own report.build_pdf and build_metrics_pdf
// (parity/make_deep_pdf_fixtures.py; the report in invariant mode, the basemap a fixed PNG or none).
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseJson } from '../src/app/pyjson'
import { buildMetricsPdf, buildPdf } from '../src/tools/deep/reportpdf'

const FIX = join(__dirname, 'fixtures', 'deep_pdf')
const REPO = join(__dirname, '..', '..', '..')
const index = JSON.parse(readFileSync(join(FIX, 'index.json'), 'utf8'))
const basemap = new Uint8Array(readFileSync(join(FIX, 'basemap.png')))
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('')

function same(got: Uint8Array, file: string): void {
  const g = latin1(got)
  const want = latin1(new Uint8Array(readFileSync(join(FIX, file))))
  if (g !== want) {
    const out = join(tmpdir(), `staf-${file}`)
    writeFileSync(out, got)
    expect(g.length, `differs; parity/pdf_compare.py tests/fixtures/deep_pdf/${file} ${out}`).toBe(-1)
  }
  expect(g).toBe(want)
}

describe("DEEP's report and metrics PDFs", () => {
  for (const name of index.cases as string[]) {
    const c = parseJson(readFileSync(join(FIX, `${name}.json`), 'utf8'))
    const bundle = () => parseJson(readFileSync(join(REPO, c.bundle), 'utf8'))
    it(`${name}: the report byte for byte`, async () => {
      same(await buildPdf(c.delineation, bundle(), c.measured, c.scored, c.region, c.scenario,
        { invariant: true, basemapPng: c.basemap ? basemap : null }), `${name}.report.pdf`)
    })
    it(`${name}: the metrics PDF byte for byte`, () => {
      same(buildMetricsPdf(bundle(), c.ref, c.measured, c.delineation), `${name}.metrics.pdf`)
    })
  }

  it('take no link, and no other markup, from what an opened file holds', async () => {
    const c = parseJson(readFileSync(join(FIX, `${index.cases[0]}.json`), 'utf8'))
    const b = parseJson(readFileSync(join(REPO, c.bundle), 'utf8'))
    // a link written wherever a file holds text the report prints in a paragraph (a paragraph's text is
    // markup): the assessment's names and statements, the site, each value's source
    const link = (n: number) => `<a href="https://example.invalid/pdf${n}">Cedar Run</a>`
    let n = 0
    b.assessmentName = link(n++)
    b.referenceMethod = { ...(b.referenceMethod ?? {}), statement: link(n++) }
    for (const w of b.insufficientReferenceSupport ?? []) Object.assign(w, { metricName: link(n++), statement: link(n++) })
    for (const fn of b.metricsByFunction) {
      fn.functionName = link(n++)
      for (const m of fn.metrics ?? []) {
        m.metricName = link(n++)
        if (m.curve) m.curve.layerName = link(n++)
        for (const k of ['basisLabel', 'basisStatement', 'basisLimit', 'confidenceLabel']) if (k in m) m[k] = link(n++)
      }
    }
    c.delineation.delineation.gnis_name = link(n++)
    // (a value reaches the report as a number once Open has read the file: here as the text a file can hold)
    for (const rec of Object.values(c.measured as Record<string, Record<string, unknown>>)) Object.assign(rec, { origin: 'desktop', source: link(n++), value: link(n++) })
    const report = latin1(await buildPdf(c.delineation, b, c.measured, c.scored, c.region, ['Existing Conditions', link(n++)], { invariant: true, basemapPng: null }))
    const metrics = latin1(buildMetricsPdf(b, link(n++), c.measured, c.delineation))
    expect(report).not.toContain('example.invalid/pdf')
    expect(metrics).not.toContain('example.invalid/pdf')
    // the photos' captions, in the case that has photos
    const withPhotos = (index.cases as string[]).find((name) => name === 'photos')
    expect(withPhotos).toBe('photos')
    const p = parseJson(readFileSync(join(FIX, 'photos.json'), 'utf8'))
    const pb = parseJson(readFileSync(join(REPO, p.bundle), 'utf8'))
    for (const fn of pb.metricsByFunction) {
      fn.functionName = link(n++)
      for (const m of fn.metrics ?? []) m.metricName = link(n++)
    }
    const gallery = latin1(await buildPdf(p.delineation, pb, p.measured, p.scored, p.region, p.scenario, { invariant: true, basemapPng: null }))
    expect(gallery).toContain('/DCTDecode')                // the photos are in it
    expect(gallery).not.toContain('example.invalid/pdf')
    // a paragraph that is no well-formed markup would stop the build: text that only looks like a tag prints
    b.assessmentName = 'Reach <2 km & "upper" fork'
    c.delineation.delineation.gnis_name = '</b> Mink Brook <font'
    expect((await buildPdf(c.delineation, b, c.measured, c.scored, c.region, null, { invariant: true, basemapPng: null })).length).toBeGreaterThan(1000)
  })
})
