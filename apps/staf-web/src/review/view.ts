// The review as markup (model.ts drawn): the scenarios, the functions with what each holds, one
// function's score and metrics with their evidence, the index of the scenario shown and how a blank
// function reaches it, the scenarios side by side, and what was read with what. Text only, built with the
// tools' own tag writer (app/htm.ts): no inputs, no links out, no inline styles.
import { type Attrs, type Child, h, type Tag, tag, TagList } from '../app/htm'
import { pyFixed, pyG } from '../app/pyfmt'
import { deltaSign, fmtDelta, fmtMeasure } from '../shared/scenarios'
import { CATEGORY_ORDER, FN_LIST, FUNCTION_SCORE_MAX, indexBandLabel, OUTCOMES, WEIGHTS } from '../tools/sfari/method'
import type { ReviewEvidence, ReviewFunction, ReviewMetric, ReviewModel, ReviewScenario } from './model'

export interface ReviewUi { scenarioId: string, functionId: string }

/** What the page was built from (written into the page by its build). */
export interface BuildIdentity {
  commit: string
  digest: string
  files: { path: string, sha256: string }[]
}

const el = (name: string) => (...args: (Attrs | Child)[]): Tag => tag(name, ...args)
const h1 = el('h1')
const h2 = el('h2')
const section = el('section')
const nav = el('nav')
const dl = el('dl')
const dt = el('dt')
const dd = el('dd')
const caption = el('caption')
const blockquote = el('blockquote')
const footer = el('footer')
const header = el('header')

const OUTCOME_NAME: Record<string, string> = { physical: 'Physical', chemical: 'Chemical', biological: 'Biological' }
const LINK_WORD: Record<string, string> = { D: 'direct', i: 'indirect', '-': 'not linked' }
const CONFIDENCE: Record<string, string> = { H: 'high', M: 'medium', L: 'low' }
const BAND_CLASS: Record<string, string> = { F: 'rv-band-f', AR: 'rv-band-ar', NF: 'rv-band-nf' }
const BAND_SHORT: Record<string, string> = { Functioning: 'F', 'Functioning-at-Risk': 'AR', 'Non-Functioning': 'NF' }

/** A table that scrolls sideways in its own box on a narrow screen, so the page itself never does. */
const scroll = (table: Tag): Tag => h.div(table, { class: 'rv-scroll' })

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)
const list = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)
const fnName = (id: string) => FN_LIST.find((f) => f.id === id)?.name ?? id

/** The scenario and function shown (the first of each when the page's choice is not there). */
export function shown(model: ReviewModel, ui: ReviewUi): { scenario: ReviewScenario, fn: ReviewFunction } {
  const scenario = model.scenarios.find((s) => s.id === ui.scenarioId) ?? model.scenarios[0]
  const fn = scenario.functions.find((f) => f.id === ui.functionId) ?? scenario.functions[0]
  return { scenario, fn }
}

/** The function a file opens on: the first with no score, since that is what a reviewer asks about. */
export function firstFunction(model: ReviewModel, scenarioId: string): string {
  const scenario = model.scenarios.find((s) => s.id === scenarioId) ?? model.scenarios[0]
  return (scenario.functions.find((f) => f.score.state === 'blank') ?? scenario.functions[0]).id
}

/** What the page says when the view changes (its live line). */
export function statusText(model: ReviewModel, ui: ReviewUi): string {
  const { scenario, fn } = shown(model, ui)
  return `Showing ${fn.name} in ${scenario.name}.`
}

// ---------------------------------------------------------------- the lists

function scoreWord(f: ReviewFunction): string {
  if (f.score.state === 'blank') return 'no score'
  if (f.score.state === 'invalid') return 'not usable'
  return String(f.score.value)
}

function scenarioList(model: ReviewModel, ui: ReviewUi): Tag {
  const items = model.scenarios.map((s) => {
    const on = s.id === ui.scenarioId
    const tags: Child[] = []
    if (s.isExisting) tags.push(h.span('baseline', { class: 'rv-tag' }))
    if (s.isShownInFile) tags.push(h.span('shown when saved', { class: 'rv-tag rv-tag-saved' }))
    return h.li(h.button({ type: 'button', 'data-scenario': s.id, 'aria-pressed': on ? 'true' : 'false' },
      h.span(s.name, { class: 'rv-item-name' }), ...tags,
      h.span(`${s.scoredCount} of ${s.functions.length} scored`, { class: 'rv-item-sub' }),
      { class: 'rv-item' + (on ? ' rv-on' : '') }))
  })
  return nav({ 'aria-label': 'Scenarios', class: 'rv-scenarios' }, h2('Scenarios'), h.ul(...items))
}

function functionList(scenario: ReviewScenario, ui: ReviewUi): Tag {
  const groups: Child[] = []
  for (const cat of CATEGORY_ORDER) {
    const fns = scenario.functions.filter((f) => f.category === cat)
    if (!fns.length) continue
    groups.push(h.h3(cat))
    groups.push(h.ul(...fns.map((f) => {
      const on = f.id === ui.functionId
      return h.li(h.button({ type: 'button', 'data-function': f.id, 'aria-current': on ? 'true' : null },
        h.span(f.name, { class: 'rv-item-name' }),
        h.span(scoreWord(f), { class: 'rv-state rv-state-' + f.score.state + (f.band ? ' ' + BAND_CLASS[f.band.short] : '') }),
        { class: 'rv-item' + (on ? ' rv-on' : '') }))
    })))
  }
  return nav({ 'aria-label': `Functions of ${scenario.name}`, class: 'rv-functions' }, h2('Functions'), ...groups)
}

// ---------------------------------------------------------------- one function

function pair(label: string, value: Child): Child[] {
  return [dt(label), dd(value)]
}

function scoreBlock(f: ReviewFunction): Tag {
  const s = f.score
  const rated = f.metrics.filter((m) => m.rating.state === 'rated').length
  const na = f.metrics.filter((m) => m.rating.state === 'na').length
  const unrated = f.metrics.filter((m) => m.rating.state === 'blank').length
  let head: Child
  let explain: Child = null
  if (s.state === 'blank') {
    head = h.span('No score entered', { class: 'rv-score-value rv-state-blank' })
    explain = h.p(h.strong('This function is blank.'),
      ' No score was entered for it. SFARI counts a function with no score as zero in the index. Nobody entered a zero.',
      { class: 'rv-explain' })
  } else if (s.state === 'invalid') {
    head = h.span('Not usable', { class: 'rv-score-value rv-state-invalid' })
    explain = h.p(h.strong('This entry is not a score.'),
      ` The file holds ${s.saved} where the score should be. SFARI writes a whole number from 0 to ${FUNCTION_SCORE_MAX}, so this page does not use it.`,
      { class: 'rv-explain' })
  } else {
    head = [h.span(`${s.value} of ${FUNCTION_SCORE_MAX}`, { class: 'rv-score-value' }),
      h.span(f.band!.label, { class: 'rv-band ' + BAND_CLASS[f.band!.short] })]
    if (s.state === 'zero') explain = h.p('The assessor entered 0. It is a score, not a blank.', { class: 'rv-explain rv-explain-plain' })
  }
  const facts = dl(
    ...pair('Suggested from the rated metrics', f.suggestion === null ? 'none, since no metric is rated' : pyG(f.suggestion)),
    ...pair('Metrics rated', `${rated} of ${f.metrics.length}`),
    ...(na ? pair('Marked Not Applicable', `${na}, left out of the suggestion`) : []),
    ...(unrated ? pair('Not rated', String(unrated)) : []),
    { class: 'rv-facts' })
  const links = h.table(caption('How this function counts toward each outcome'),
    h.thead(h.tr(h.th('Outcome', { scope: 'col' }), h.th('Link', { scope: 'col' }), h.th('Weight', { scope: 'col' }))),
    h.tbody(...OUTCOMES.map((k) => {
      const code = f.links[k] ?? '-'
      return h.tr(h.th(OUTCOME_NAME[k], { scope: 'row' }), h.td(LINK_WORD[code] ?? code), h.td(String(WEIGHTS[code] ?? 0)))
    })),
    { class: 'rv-table rv-links' })
  return section({ class: 'rv-scoreblock', 'aria-label': 'Function score' },
    h.div(h.span('Function score', { class: 'rv-label' }), head, { class: 'rv-score' }),
    explain,
    f.note ? h.div(h.span("Assessor's note", { class: 'rv-label' }), blockquote(f.note), { class: 'rv-note' }) : null,
    facts, links)
}

function ratingCell(m: ReviewMetric): Child {
  const r = m.rating
  if (r.state === 'blank') return h.span('Not rated', { class: 'rv-state-blank' })
  if (r.state === 'na') return [h.span('Not Applicable'), h.span('left out of the suggested score', { class: 'rv-sub' })]
  if (r.state === 'unknown') return [h.span(String(r.value)), h.span('not a rating SFARI has', { class: 'rv-sub' })]
  return h.span(String(r.value))
}

function evidenceCell(e: ReviewEvidence, capability: string | null): Child {
  const undated = pair('Date looked up', 'not recorded in the file')
  if (e.state === 'none') {
    return capability
      ? [h.p(h.strong('No record in the file.')),
        h.p(`The method lists a desktop source for this metric (${capability}). That is what the tool can look up. It is not an observation.`, { class: 'rv-sub' })]
      : [h.p(h.strong('No record in the file.')),
        h.p('The method lists no desktop source for this metric. It is a field observation.', { class: 'rv-sub' })]
  }
  if (e.state === 'unreadable') {
    return h.p(h.strong('A record this page cannot read.'), e.status ? ` Its status is saved as "${e.status}".` : '')
  }
  if (e.state === 'pending') {
    return [h.p(h.strong('A record with no value yet.')),
      h.p('The file was saved while the value was still being worked out.', { class: 'rv-sub' })]
  }
  if (e.state === 'unavailable') {
    return [h.p(h.strong('A record with no value.')),
      dl(...pair('Saved with it', e.note || 'no reason'), ...(e.source ? pair('Source', e.source) : []), ...undated, { class: 'rv-facts' })]
  }
  return [h.p(h.strong(e.shown || 'a record with an empty value')),
    dl(
      ...(e.valueText && e.valueText !== e.shown ? pair('As saved', e.valueText) : []),
      ...(e.source ? pair('Source', e.source) : []),
      ...pair('Confidence', e.confidence ? CONFIDENCE[e.confidence] ?? e.confidence : 'not saved'),
      ...pair('Suggested rating', e.suggested ?? 'none given'),
      ...(e.note ? pair('Saved with it', e.note) : []),
      ...(e.describes ? pair('Describes', e.describes) : []),
      ...(e.fallbackReason ? pair('Stands in because', e.fallbackReason) : []),
      ...undated,
      { class: 'rv-facts' }),
    e.attached ? h.p('The assessor attached this from the cross-section tool.', { class: 'rv-sub' }) : null]
}

function photoCell(m: ReviewMetric, scenario: ReviewScenario, model: ReviewModel): Child {
  const out: Child[] = []
  if (m.note) out.push(blockquote(m.note))
  for (const p of m.photos) {
    out.push(p.ok
      ? h.img({ src: p.uri, alt: `Photo ${p.id} of ${m.name}, saved with ${scenario.name}`, class: 'rv-photo' })
      : h.p(`Photo ${p.id} is not drawn. ${p.problem}`, { class: 'rv-sub rv-warn' }))
  }
  if (m.photos.length) out.push(h.p(`${plural(m.photos.length, 'photo', 'photos')}, saved with ${scenario.name}.`, { class: 'rv-sub' }))
  else {
    // the photos of the same metric in another scenario: a copy never brings them
    const elsewhere = model.scenarios.filter((s) => s.id !== scenario.id)
      .map((s) => [s.name, s.functions.flatMap((f) => f.metrics).find((x) => x.id === m.id)?.photos.length ?? 0] as [string, number])
      .filter(([, n]) => n > 0)
    if (elsewhere.length) {
      out.push(h.p(`No photo in ${scenario.name}. ${list(elsewhere.map(([name, n]) => `${name} holds ${n}`))} for this metric. A copied scenario starts without photos.`,
        { class: 'rv-sub' }))
    }
  }
  return out.length ? out : h.span('none', { class: 'rv-sub' })
}

function functionPanel(model: ReviewModel, scenario: ReviewScenario, f: ReviewFunction): Tag {
  const rows = f.metrics.map((m) => h.tr(
    h.th(h.span(m.name), h.span(m.scale === 'W' ? 'watershed scale' : 'reach scale', { class: 'rv-sub' }), { scope: 'row' }),
    h.td(ratingCell(m)), h.td(evidenceCell(m.evidence, m.capability)), h.td(photoCell(m, scenario, model))))
  return section({ class: 'rv-function', 'aria-labelledby': 'rv-fn-title' },
    h.div(`Function ${f.position} of ${scenario.functions.length} · ${f.category} · ${scenario.name}`, { class: 'rv-eyebrow' }),
    h2(f.name, { id: 'rv-fn-title' }),
    scoreBlock(f),
    scroll(h.table(caption('Metrics of this function'),
      h.thead(h.tr(h.th('Metric', { scope: 'col' }), h.th('Rating', { scope: 'col' }), h.th('Desktop evidence', { scope: 'col' }),
        h.th('Note and photos', { scope: 'col' }))),
      h.tbody(...rows), { class: 'rv-table rv-metrics' })),
    h.p('The desktop evidence belongs to the reach. It is the same in every scenario. Ratings, notes and photos belong to the scenario shown.',
      { class: 'rv-sub' }))
}

// ---------------------------------------------------------------- the index

function indexPanel(scenario: ReviewScenario): Tag {
  const total = scenario.functions.length
  const body: Child[] = []
  const sc = scenario.scored
  if (scenario.held) body.push(h.p(h.strong('No index for this scenario.'), ' ' + scenario.held, { class: 'rv-explain' }))
  else if (!sc) body.push(h.p('No function has a score, so there is no index yet.', { class: 'rv-explain rv-explain-plain' }))
  else {
    const eci = sc.ecosystemConditionIndex
    body.push(h.div(
      h.span(pyFixed(eci, 2), { class: 'rv-eci' }),
      h.span(indexBandLabel(eci), { class: 'rv-band ' + BAND_CLASS[BAND_SHORT[indexBandLabel(eci)]] }),
      { class: 'rv-eci-row' }))
    body.push(h.div('Ecosystem Condition Index', { class: 'rv-label' }))
    body.push(h.p(`Unrounded ${pyFixed(sc.ecosystemConditionIndexRaw, 6)}. It is the mean of the three sub-indices below.`, { class: 'rv-sub' }))
    body.push(scroll(h.table(caption('Sub-indices'),
      h.thead(h.tr(h.th('Outcome', { scope: 'col' }), h.th('Sub-index', { scope: 'col' }), h.th('Unrounded', { scope: 'col' }),
        h.th('Weighted sum of its maximum', { scope: 'col' }))),
      h.tbody(...OUTCOMES.map((k) => h.tr(h.th(OUTCOME_NAME[k], { scope: 'row' }), h.td(pyFixed(sc.subIndices[k], 2)),
        h.td(pyFixed(sc.subIndicesRaw[k], 6)), h.td(`${pyG(sc.outcomes[k].weighted)} of ${pyG(sc.outcomes[k].max)}`)))),
      { class: 'rv-table rv-numbers' })))
  }
  body.push(h.p(`${scenario.scoredCount} of ${total} functions have a score.`))
  if (scenario.blank.length) {
    body.push(h.div(
      h.p(h.strong(scenario.blank.length === 1 ? 'One function is blank.' : `${scenario.blank.length} functions are blank.`),
        ` ${list(scenario.blank.map(fnName))}.`),
      h.p(sc
        ? 'Each blank function counts as zero in the index, against the full maximum. Nobody entered those zeros.'
        : 'A blank function would count as zero in the index.'),
      { class: 'rv-explain' }))
  }
  if (scenario.zero.length) {
    body.push(h.p(`${scenario.zero.length === 1 ? 'One function has' : `${scenario.zero.length} functions have`} an entered score of 0. ${list(scenario.zero.map(fnName))}.`))
  }
  if (sc) {
    const rows = CATEGORY_ORDER.map((cat) => {
      const label = sc.categoryLabels[cat]
      return h.tr(h.th(cat, { scope: 'row' }),
        h.td(label === undefined ? 'none scored' : pyFixed(sc.categorySubIndices[cat], 2)),
        h.td(label === undefined ? '' : h.span(label, { class: 'rv-band ' + BAND_CLASS[BAND_SHORT[label]] })))
    })
    body.push(scroll(h.table(caption('Functional categories'),
      h.thead(h.tr(h.th('Category', { scope: 'col' }), h.th('Mean of its scored functions', { scope: 'col' }), h.th('Label', { scope: 'col' }))),
      h.tbody(...rows), { class: 'rv-table rv-numbers' })))
    body.push(h.p('A category uses only the functions that have a score. The index counts every function. A blank and an entered 0 give the same index, and they can give different category labels.',
      { class: 'rv-sub' }))
  }
  return section({ class: 'rv-index', 'aria-labelledby': 'rv-index-title' }, h2(`Index of ${scenario.name}`, { id: 'rv-index-title' }), ...body)
}

function comparisonPanel(model: ReviewModel): Tag | null {
  const cmp = model.comparison
  if (!cmp) {
    if (model.scenarios.length > 1) {
      return section({ class: 'rv-compare' }, h2('The scenarios side by side'),
        h.p('The scenarios are not compared while a score cannot be used.', { class: 'rv-explain' }))
    }
    return null
  }
  const head: Tag[] = [h.th(h.span('Measure', { class: 'rv-hidden' }), { scope: 'col' }), h.th(cmp.names[0], { scope: 'col' })]
  for (const name of cmp.names.slice(1)) head.push(h.th(name, { scope: 'col' }), h.th('Change', { scope: 'col' }))
  const body: Tag[] = []
  let group: string | null = null
  const span = 2 + 2 * (cmp.names.length - 1)
  for (const row of cmp.rows) {
    if (row.group !== group) {
      group = row.group
      body.push(h.tr(h.th(group || 'Functions', { colspan: String(span), scope: 'colgroup' }), { class: 'rv-group' }))
    }
    const cells: Tag[] = [h.th(row.label, { scope: 'row' }), h.td(fmtMeasure(row.values[0], row.digits) || 'blank')]
    row.values.slice(1).forEach((v, i) => {
      const d = row.deltas[i]
      const sign = deltaSign(d)
      cells.push(h.td(fmtMeasure(v, row.digits) || 'blank'),
        h.td(fmtDelta(d, row.digits), { class: sign > 0 ? 'rv-up' : sign < 0 ? 'rv-down' : null }))
    })
    body.push(h.tr(...cells))
  }
  return section({ class: 'rv-compare', 'aria-labelledby': 'rv-compare-title' },
    h2('The scenarios side by side', { id: 'rv-compare-title' }),
    scroll(h.table(caption('The index, the sub-indices and each function score, by scenario'), h.thead(h.tr(...head)), h.tbody(...body),
      { class: 'rv-table rv-numbers' })),
    h.p('A change is the difference of the two rounded values, as SFARI shows it. A blank cell has no change.', { class: 'rv-sub' }))
}

// ---------------------------------------------------------------- the page

function ownership(model: ReviewModel): Tag {
  const counts = model.scenarios.map((s) => `${s.name} holds ${s.photoCount ? s.photoCount : 'none'}`)
  return section({ class: 'rv-owners' }, h2('What belongs to what'),
    h.p(`Photos are saved with a scenario. ${list(counts)}.`),
    h.p(`The desktop evidence belongs to the reach (${plural(model.evidenceCount, 'record', 'records')} in this file)`
      + (model.reach.hasCrossSection ? ', and so does the cross-section the file holds.' : '. The file holds no cross-section.')))
}

function fmtNumber(v: unknown, digits: number, unit: string): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${pyFixed(v, digits)} ${unit}` : 'not in the file'
}

function fileFooter(model: ReviewModel, build: BuildIdentity | null, digest: string | null): Tag {
  const read = build
    ? [h.p(`This page reads the file with STAF's SFARI reader, scoring and method files at commit ${build.commit.slice(0, 12)}. A SFARI file does not record the method it was scored with.`),
      h.details(h.summary('The files this page was built from'),
        h.p(`Together ${build.digest}`, { class: 'rv-mono' }),
        h.ul(...build.files.map((f) => h.li(h.span(f.path), ' ', h.span(f.sha256.slice(0, 16), { class: 'rv-mono' })))))]
    : [h.p('This page reads the file with STAF\'s SFARI reader, scoring and method files. A SFARI file does not record the method it was scored with.')]
  return footer({ class: 'rv-foot' }, h2('The file and this page'),
    dl(...pair('File', model.file.name), ...pair('Size', `${model.file.bytes} bytes`),
      ...pair('SHA-256', h.span(digest ?? 'working it out', { class: 'rv-mono', id: 'rv-digest' })),
      ...pair('Saved', model.file.savedAt ?? 'not recorded in the file'), { class: 'rv-facts' }),
    ...read,
    h.p('The file is read on this computer. This page sends nothing, saves nothing and cannot change the file.'))
}

/** The whole review, for the scenario and function shown. */
export function renderReview(model: ReviewModel, ui: ReviewUi, build: BuildIdentity | null, digest: string | null): string {
  const { scenario, fn } = shown(model, ui)
  const existing = model.scenarios.find((s) => s.isExisting)
  const saved = model.scenarios.find((s) => s.isShownInFile)
  const which = [
    scenario.isShownInFile ? `${scenario.name} is shown. It is the scenario the file was saved on.` : `${scenario.name} is shown.`,
    scenario.isExisting ? 'It is the baseline.' : existing ? `${existing.name} is the baseline.` : '',
    !scenario.isShownInFile && saved ? `The file was saved on ${saved.name}.` : '',
  ].filter(Boolean).join(' ')
  const page = new TagList(
    header({ class: 'rv-head' },
      h1(model.reach.name),
      dl(...pair('Tool', 'SFARI'), ...pair('Reach length', fmtNumber(model.reach.lengthFt, 0, 'ft')),
        ...pair('Drainage area', fmtNumber(model.reach.drainageAreaSqkm, 2, 'km2')),
        ...pair('Scenarios', String(model.scenarios.length)), { class: 'rv-facts rv-facts-row' }),
      h.p(which, { class: 'rv-which' })),
    model.notices.length
      ? section({ class: 'rv-notices', 'aria-labelledby': 'rv-notices-title' }, h2('What the reader changed or left out', { id: 'rv-notices-title' }),
        h.ul(...model.notices.map((n) => h.li(n.text, { 'data-notice': n.kind }))))
      : null,
    h.div(
      h.div(scenarioList(model, ui), functionList(scenario, ui), { class: 'rv-side' }),
      h.div(functionPanel(model, scenario, fn), { class: 'rv-center' }),
      h.div(indexPanel(scenario), { class: 'rv-right' }),
      { class: 'rv-layout' }),
    comparisonPanel(model),
    ownership(model),
    fileFooter(model, build, digest))
  return page.render()
}

/** A file the reader refuses, in the tool's own words. */
export function renderRefusal(said: string, keptView: boolean): string {
  return new TagList(h.p(h.strong(said)),
    h.p(keptView ? 'The file was not opened. The review below is still the file opened before.' : 'The file was not opened.')).render()
}
