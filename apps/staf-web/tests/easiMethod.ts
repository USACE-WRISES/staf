// EASI's adopted scoring method for a test that has no data layout: the method files the assessment
// library keeps in this repository (apps/library/assessments/easi-screening/v<N>), packed as the
// release's package is and read through the app's own loadMethod.
//
// loadMethod still holds the method files to the digest the app pins (content/easi/adopted-method.json),
// so a test never scores with files other than the adopted ones. Only the package file's own checksum,
// which names the release's zip, is the packed one's here. ``haveMethod`` is false where the library
// folder is not (the tests that need it are then skipped).
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DataSource } from '../src/data/source'
import { newInfo, ZipWriter } from '../src/files/zip'
import { loadMethod, METHOD_FILES, PIN } from '../src/tools/easi/method'

const FOLDER = join(__dirname, '..', '..', 'library', 'assessments', PIN.assessmentId, `v${PIN.version}`)
export const haveMethod = existsSync(join(FOLDER, 'method.json')) && METHOD_FILES.every((name) => existsSync(join(FOLDER, 'method', name)))

/** The adopted method loaded from the library's own files (once: loadMethod keeps it). */
export async function loadLibraryMethod(): Promise<void> {
  const zip = new ZipWriter()
  zip.writestr(newInfo('method.json'), new Uint8Array(readFileSync(join(FOLDER, 'method.json'))))
  for (const name of METHOD_FILES) zip.writestr(newInfo(`method/${name}`), new Uint8Array(readFileSync(join(FOLDER, 'method', name))))
  const bytes = zip.finish()
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  ;(PIN as { package: { sha256: string } }).package.sha256 = sha256
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  await loadMethod({ ready: async () => {}, entry: () => ({ sha256 }), bytesOf: async () => buf } as unknown as DataSource)
}
