// DEEP's field worksheet against DEEP's own report.build_field_forms_pdf (parity/make_deep_fieldform_fixtures.py):
// library bundles with desk and field values and a delineated site, compared as whole files.
import { readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseJson } from '../src/app/pyjson'
import { COMPUTABLE } from '../src/tools/deep/computed'
import { buildFieldFormsPdf } from '../src/tools/deep/fieldform'

const FIX = join(__dirname, 'fixtures', 'deep_fieldform')
const REPO = join(__dirname, '..', '..', '..')
const index = JSON.parse(readFileSync(join(FIX, 'index.json'), 'utf8'))
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('')

describe("DEEP's field worksheet", () => {
  it('knows the metrics the desk computes', () => {
    expect([...COMPUTABLE].sort()).toEqual(index.computable)
  })

  for (const name of index.cases as string[]) {
    it(`${name}: byte for byte as DEEP makes it`, () => {
      const c = parseJson(readFileSync(join(FIX, `${name}.json`), 'utf8'))
      const bundle = parseJson(readFileSync(join(REPO, c.bundle), 'utf8'))
      const got = latin1(buildFieldFormsPdf(bundle, c.ref, c.measured, c.delineation))
      const want = latin1(new Uint8Array(readFileSync(join(FIX, `${name}.pdf`))))
      if (got !== want) {
        const out = join(tmpdir(), `staf-deep-fieldform-${name}.pdf`)
        writeFileSync(out, Uint8Array.from(got, (ch) => ch.charCodeAt(0)))
        expect(got.length, `differs; parity/pdf_compare.py tests/fixtures/deep_fieldform/${name}.pdf ${out}`).toBe(-1)
      }
      expect(got).toBe(want)
    })
  }

  it('takes no link from the version a file gives its assessment', () => {
    const c = parseJson(readFileSync(join(FIX, `${index.cases[0]}.json`), 'utf8'))
    const bundle = parseJson(readFileSync(join(REPO, c.bundle), 'utf8'))
    // (printed where the worksheet is made without a ref: a paragraph's text is markup)
    bundle.library = { ...(bundle.library ?? {}), version: '<a href="https://example.invalid/pdf">3</a>' }
    const got = latin1(buildFieldFormsPdf(bundle, '', c.measured, c.delineation))
    expect(got.length).toBeGreaterThan(1000)
    expect(got).not.toContain('example.invalid/pdf')
    // nor from the ref it is made for
    const withRef = latin1(buildFieldFormsPdf(bundle, '<a href="https://example.invalid/ref">x@v3</a>', c.measured, c.delineation))
    expect(withRef.length).toBeGreaterThan(1000)
    expect(withRef).not.toContain('example.invalid/ref')
  })
})
