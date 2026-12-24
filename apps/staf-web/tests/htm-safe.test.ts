// What a file holds is never markup (src/app/htm.ts): an object read from a file is not a tag's
// attributes, an attribute is written only under a name that is one, a handler only from markup the code
// wrote, and a value of the wrong kind never stops the page.
import { describe, expect, it } from 'vitest'
import { h, HTML, outputHtml, tag } from '../src/app/htm'
import { esc } from '../src/app/markup'
import { asRead, parseJson, pyClone, pyCopy, wasRead } from '../src/app/pyjson'
import { webAddress } from '../src/shared/embedded'
import { metricLive } from '../src/tools/easi/markup'
import { figure } from '../src/tools/easi/xsplot'
import { info } from '../src/tools/sfari/markup'

const read = (text: string): any => parseJson(text)
const html = (x: unknown): string => outputHtml(x as any)

describe('an object read from a file', () => {
  it('is known as one, and so is a copy of it', () => {
    const o = read('{"a": {"b": 1}, "list": [{"c": 2}]}')
    expect([wasRead(o), wasRead(o.a), wasRead(o.list[0])]).toEqual([true, true, true])
    expect([wasRead(pyClone(o)), wasRead(pyClone(o).a), wasRead(pyCopy(o.a))]).toEqual([true, true, true])
    expect([wasRead({ a: 1 }), wasRead(o.list), wasRead('x'), wasRead(null)]).toEqual([false, false, false, false])
  })

  it('is never a tag\'s attributes, and has no text', () => {
    const o = read('{"class": "from-the-file", "data-tip-html": "<img src=x onerror=alert(1)>", "style": "background:url(https://example.invalid/x)"}')
    expect(html(h.b(o, { class: 'staf-ev-val' }))).toBe('\n<b class="staf-ev-val"></b>\n')
    expect(html(h.span('text', pyClone(o)))).toBe('\n<span>text</span>\n')
    expect(html(h.div(['a', o, 'b']))).toBe('\n<div>\n  ab\n</div>\n')
    // the same object written in the code is attributes, as before
    expect(html(h.b({ class: 'from-the-code' }, 'x'))).toBe('\n<b class="from-the-code">x</b>\n')
  })

  it('cannot close a tag or open another through a name', () => {
    const o = read('{"x><img src=x onerror=alert(1)>": "y"}')
    // even copied by a spread, which is no longer known as read: the name is no attribute's name
    expect(html(h.b({ ...o }, { class: 'staf-ev-val' }))).toBe('\n<b class="staf-ev-val"></b>\n')
    expect(html(tag('span', { 'a b': '1', 'a"b': '2', '': '3', '1a': '4', 'ok-name_1:x.y': '5' }))).toBe('\n<span ok-name-1:x.y="5"></span>\n')
  })
})

describe('an attribute that runs script', () => {
  it('a handler is written only from markup the code wrote', () => {
    expect(html(h.b({ onmouseover: 'alert(1)', ONCLICK: 'alert(2)', onerror: 'alert(3)' }, 'x'))).toBe('\n<b>x</b>\n')
    expect(html(h.b({ onclick: new HTML('event.preventDefault();') }, 'x'))).toBe('\n<b onclick="event.preventDefault();">x</b>\n')
  })

  it('the tools\' own info mark is written as it was', () => {
    expect(html(info('a "tip" <here>'))).toBe('\n<span onclick="event.preventDefault();event.stopPropagation();" tabindex="0" data-tip="a &quot;tip&quot; &lt;here&gt;" class="easi-info">i</span>\n')
  })

  it('a frame\'s own document is not written from text, and an address only when the page may hold it', () => {
    expect(html(h.iframe({ srcdoc: '<script>alert(1)</script>', title: 't' }))).toBe('\n<iframe title="t"></iframe>\n')
    // a script, a page written into the address, another program's own scheme: not written
    for (const address of ['javascript:alert(1)', ' Java\tScript:alert(1)', 'vbscript:x', 'data:text/html,<script>alert(1)</script>', 'ms-msdt:/id x',
      'file:///C:/x', 'ftp://example.org/x']) {
      expect(html(h.a({ href: address }, 'x')), address).toBe('\n<a>x</a>\n')
    }
    // a web or mail address, a place in or beside the page, content the page itself holds: written
    for (const address of ['https://example.org/javascript:', 'http://example.org/', 'mailto:a@example.org', '#tab-1', '', 'forms/field-forms.pdf',
      '//example.org/x', 'blob:https://example.org/1-2', 'data:image/png;base64,AAAA']) {
      expect(html(h.a({ href: address }, 'x')), address).toBe(`\n<a href="${address}">x</a>\n`)
    }
    expect(html(h.img({ src: 'data:image/png;base64,AAAA' }))).toBe('\n<img src="data:image/png;base64,AAAA"/>\n')
    expect(html(h.img({ src: 'data:text/html;base64,AAAA' }))).toBe('\n<img/>\n')
  })

  it('a saved address is a link only when it is a web address', () => {
    expect(webAddress('https://waterdata.usgs.gov/monitoring-location/01144000/')).toBe('https://waterdata.usgs.gov/monitoring-location/01144000/')
    expect(webAddress(' http://example.org/x ')).toBe('http://example.org/x')
    for (const v of ['ms-msdt:/id x', 'javascript:alert(1)', 'data:text/html,x', '//example.org/x', 'example.org', '', null, 7, { href: 'https://example.org' }]) {
      expect(webAddress(v), String(v)).toBeNull()
    }
  })
})

describe('a value of the wrong kind', () => {
  it('never stops the page: a number is its text, anything else that is no text is dropped', () => {
    expect(html(h.b(12 as any))).toBe('\n<b>12</b>\n')
    expect(html(h.b(1.5 as any, ' ft'))).toBe('\n<b>1.5 ft</b>\n')
    expect(html(h.b(true as any))).toBe('\n<b></b>\n')
    expect(html(h.b([read('{"a": 1}'), 'kept'] as any))).toBe('\n<b>kept</b>\n')
    expect(html(h.b({ title: read('{"a": 1}'), id: ['x'] as any, class: 'c' }))).toBe('\n<b class="c"></b>\n')
  })

  it('a copy made through JSON can be marked as read again', () => {
    const o = read('{"onmouseover": "alert(1)", "list": [{"class": "x"}]}')
    const copy = JSON.parse(JSON.stringify(o))
    expect(wasRead(copy)).toBe(false)
    expect([wasRead(asRead(copy)), wasRead(copy.list[0])]).toEqual([true, true])
    expect(html(h.b(copy, 'x'))).toBe('\n<b>x</b>\n')
    expect(asRead('text')).toBe('text')
  })

  it('the page\'s plain escape writes any value as its text', () => {
    expect(esc('a <b> & "c"')).toBe('a &lt;b&gt; &amp; &quot;c&quot;')
    expect([esc(5), esc(null), esc(undefined), esc(true)]).toEqual(['5', '', '', 'true'])
  })

  it('the cross-section plot reads no tag from its source line', () => {
    const stations = [0, 5, 10, 15, 20]
    const elevs = [3, 1, 0, 1, 3]
    const source = '<a href="https://example.invalid/x">USGS 3DEP 1 m DEM</a><span style="font-size:30px">!</span>'
    const note = figure(stations, elevs, 0, 1, 2, 'ft', source).layout.annotations.at(-1)
    expect(note.text).toBe('&lt;a href="https://example.invalid/x">USGS 3DEP 1 m DEM&lt;/a>&lt;span style="font-size:30px">!&lt;/span>')
    // a source line as the tools write it is as it was
    expect(figure(stations, elevs, 0, 1, 2, 'ft', 'USGS 3DEP 1 m DEM').layout.annotations.at(-1).text).toBe('USGS 3DEP 1 m DEM')
  })

  it('EASI\'s evidence line takes no markup from a screening row', () => {
    const row = read('{"metricId": "m", "valueText": {"x><img src=x onerror=alert(1)>": "y"}, "generatedRating": {"onmouseover": "alert(1)"}, "rating": "Good", "status": "ok"}')
    const out = html(metricLive('m', row, null))
    expect(out).not.toContain('<img')
    expect(out).not.toContain('onerror')
    expect(out).not.toContain('onmouseover')
    expect(out).toContain('<b class="staf-ev-val"></b>')
  })
})
