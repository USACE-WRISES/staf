// The read-only SFARI review page (review.html, src/review), built on its own into ONE file that opens
// from a folder on disk, with no server:
//
//     npx vite build --config vite.review.config.ts
//
// It writes dist/review/review.html (dist/ is ignored by git; STAF_REVIEW_OUT names another folder) and
// never the website's docs/app, which only `npm run build` writes. The page's script and stylesheet are
// folded into the HTML, since a browser will not load a module script beside a page opened from disk.
// The page then carries:
//
// - a content security policy that allows that one script and that one stylesheet by their hashes,
//   images only from the file's own embedded data, and nothing else: no request can leave the page;
// - what it was built from, as data (the commit, and each source file in the build with its sha256):
//   the reader, the scenario set, the scoring and the method files are the app's own, unchanged.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const OUT = resolve(ROOT, process.env.STAF_REVIEW_OUT ?? 'dist/review')
if (OUT.split(sep).includes('docs')) throw new Error(`the review page is never built into the website (${OUT})`)

const sha256 = (data: string | Uint8Array, encoding: 'hex' | 'base64' = 'hex') => createHash('sha256').update(data).digest(encoding)

function singleFile(): Plugin {
  let modules: string[] = []
  return {
    name: 'staf-review-single-file',
    generateBundle(_options, bundle) {
      // every source file the build put in the page
      modules = Object.values(bundle).flatMap((item) => (item.type === 'chunk' ? item.moduleIds : []))
    },
    closeBundle() {
      const page = resolve(OUT, 'review.html')
      let html = readFileSync(page, 'utf8')
      const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g)]
      const sheets = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)]
      if (scripts.length !== 1 || sheets.length !== 1) {
        throw new Error(`the review page should have one script and one stylesheet, not ${scripts.length} and ${sheets.length}`)
      }
      const href = /\bhref="([^"]+)"/.exec(sheets[0][0])
      if (!href) throw new Error('the stylesheet has no address')
      const scriptFile = resolve(OUT, scripts[0][1])
      const sheetFile = resolve(OUT, href[1])
      // a closing script tag inside the code would end the element early
      const code = readFileSync(scriptFile, 'utf8').replace(/<\/script/gi, '<\\/script').trim()
      const css = readFileSync(sheetFile, 'utf8').trim()
      if (/<\/style/i.test(css)) throw new Error('the stylesheet cannot go into a style element')

      const files = [...new Set(modules)].filter((id) => !id.startsWith('\0') && existsSync(id.split('?')[0]))
        .map((id) => id.split('?')[0])
        .map((file) => ({ path: relative(ROOT, file).split(sep).join('/'), sha256: sha256(readFileSync(file)) }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      if (!files.some((f) => f.path === 'src/tools/sfari/method.ts')) throw new Error('the build did not report its source files')
      const identity = {
        commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
        digest: 'sha256:' + sha256(files.map((f) => `${f.path}\0${f.sha256}\n`).join('')),
        files,
      }
      const policy = [
        "default-src 'none'", `script-src 'sha256-${sha256(code, 'base64')}'`, `style-src 'sha256-${sha256(css, 'base64')}'`, 'img-src data:',
        "base-uri 'none'", "form-action 'none'",
      ].join('; ')
      const data = JSON.stringify(identity).replace(/</g, '\\u003c')
      for (const mark of ['<!--review:policy-->', '<!--review:build-->']) {
        if (!html.includes(mark)) throw new Error(`the page lost its ${mark} mark`)
      }
      html = html
        .replace(scripts[0][0], '')
        .replace(sheets[0][0], '')
        .replace(/[ \t]*<link\b[^>]*\brel="modulepreload"[^>]*>\n?/g, '')
        .replace('<!--review:policy-->', `<meta http-equiv="Content-Security-Policy" content="${policy}" />\n    <style>${css}</style>`)
        .replace('<!--review:build-->', `<script type="application/json" id="rv-build">${data}</script>\n    <script type="module">${code}</script>`)
      if (/<script\b[^>]*\bsrc=|<link\b/.test(html)) throw new Error('the page still asks for another file')
      writeFileSync(page, html)
      rmSync(resolve(OUT, 'assets'), { recursive: true, force: true })
      const digest = sha256(readFileSync(page))
      writeFileSync(resolve(OUT, 'review.html.sha256'), `${digest}  review.html\n`)
      console.log(`review.html: one file, ${readFileSync(page).length} bytes, sha256 ${digest}; ${files.length} source files at ${identity.commit.slice(0, 12)}`)
    },
  }
}

export default defineConfig({
  root: ROOT,
  base: './',
  publicDir: false,
  plugins: [singleFile()],
  build: {
    outDir: OUT,
    emptyOutDir: true,
    // no preload helper (it would bring the page a network call it never makes) and readable output
    modulePreload: false,
    minify: false,
    cssMinify: false,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: { input: resolve(ROOT, 'review.html') },
  },
})
