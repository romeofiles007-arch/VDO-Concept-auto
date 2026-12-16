import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync, existsSync } from 'node:fs'
import * as prompts from '../extension/prompts.js'
import * as pipeline from '../pipeline/lib/prompts.mjs'
import { loadConfig } from '../pipeline/lib/config.mjs'
import { pickClip, cleanSettings } from '../bridge/production.js'
import { bindCustomGenre, customGenreRule } from '../extension/custom-category.js'
import { shipsToCustomer } from '../bridge/package-rules.js'
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const notes = 'หมวด: วิทยาศาสตร์สัตว์เลี้ยง อธิบายเรื่องแมวด้วยภาษาพูดเข้าใจง่าย'
const options = { genre: 'custom', aiInstructions: notes, language: 'th', titleLanguage: 'th', targetMinutes: 1, minutes: 1 }

test('custom category uses instructions without selecting built-in categories or themes', () => {
  for (const output of [prompts.topicsPrompt('BUILTIN_BLUEPRINT', options), prompts.scoredTopicsPrompt('BUILTIN_BLUEPRINT', options), prompts.scriptPrompt('BUILTIN_BLUEPRINT', 'ทำไมแมวชอบกล่อง', options)]) {
    assert.ok(output.includes(notes)); assert.ok(output.includes('กำหนดหมวดหมู่เอง'))
    assert.ok(!output.includes('BUILTIN_BLUEPRINT'))
    assert.ok(!output.includes('หัวข้อต้องคละหมวด'))
    assert.ok(!output.includes('โครงนิทานการค้า 8 จังหวะ'))
    assert.ok(!output.includes('คนทำชั่วต้องรับกรรม'))
  }
})
test('custom mode requires details, while notes remain optional for normal or unset categories', () => {
  for (const build of [o => prompts.topicsPrompt('', o), o => prompts.scoredTopicsPrompt('', o), o => prompts.scriptPrompt('', 'แมว', o)]) {
    assert.throws(() => build({ ...options, aiInstructions: '  ' }), /กรุณาระบุหมวด/)
    assert.ok(build({ ...options, genre: 'mix', aiInstructions: '' }))
    assert.ok(build({ ...options, genre: undefined, aiInstructions: notes }).includes(notes))
    assert.ok(build({ ...options, genre: prompts.GENRES[0] }).includes(notes))
  }
})
test('custom topics keep the existing parsers and score ordering usable', () => {
  const raw = '| # | Video Title | Genre | Hook | Search | Visual | Score | Why |\n|---|---|---|---|---|---|---|---|\n| 1 | ทำไมแมวชอบกล่อง | วิทยาศาสตร์สัตว์เลี้ยง | 9 | 8 | 9 | 87 | เห็นภาพชัด |'
  const rows = prompts.parseScoredTopics(raw)
  assert.equal(rows.length, 1); assert.equal(rows[0].title, 'ทำไมแมวชอบกล่อง'); assert.equal(rows[0].genre, 'วิทยาศาสตร์สัตว์เลี้ยง'); assert.equal(rows[0].score, 87)
  assert.equal(prompts.parseTopics('| # | Video Title | Genre |\n|---|---|---|\n| 1 | ทำไมแมวชอบกล่อง | วิทยาศาสตร์สัตว์เลี้ยง |')[0].title, rows[0].title)
  if (prompts.topicInGenre) assert.equal(prompts.topicInGenre(rows[0], 'custom'), true)
})
test('pipeline uses custom notes for topics, narration, shotlist and Flow', () => {
  const config = structuredClone(loadConfig()); config.script.genre = 'custom'; config.script.aiInstructions = notes
  const profile = { category: 'custom' }
  for (const output of [pipeline.topicsPrompt(config), pipeline.scoredTopicsPrompt(config), pipeline.scriptPrompt(config, 'ทำไมแมวชอบกล่อง', profile), pipeline.shotlistPrompt(config, { title: 'แมว', slots: [], timecodeText: '', slug: null }), pipeline.flowPrompt('brief', config)]) {
    assert.ok(output.includes(notes)); assert.ok(output.includes('กำหนดหมวดหมู่เอง'))
  }
  if (prompts.categoryRule) assert.equal(prompts.categoryRule(profile, 'image'), customGenreRule())
})
test('continuous production keeps custom category even when genre randomization is enabled', () => {
  const config = structuredClone(loadConfig()); config.script.genre = 'custom'
  const settings = cleanSettings({ random: { genre: true } })
  for (const value of [0, 0.5, 0.999]) assert.equal(pickClip(settings, config, () => value).genre, 'custom')
  assert.ok(!prompts.GENRES.includes('custom')) // custom never enters random built-in picks
})
test('custom selection points to the existing notes field; other categories keep comments available', () => {
  const handlers = {}, select = { value: 'mix', addEventListener: (key, fn) => { handlers[key] = fn } }
  const hint = {}, notesHint = {}, notesLabel = {}; let focused = 0, scrolled = 0
  const input = { value: notes, focus: () => focused++ }, box = { hidden: false, scrollIntoView: () => scrolled++ }
  const control = bindCustomGenre({ select, hint, input, box, notesHint, notesLabel })
  control.render(); assert.match(hint.textContent, /ทุกหมวด/)
  select.value = 'custom'; handlers.change(); assert.equal(focused, 1); assert.equal(scrolled, 1); assert.match(notesLabel.textContent, /ระบุหมวดของคุณ/)
  select.value = prompts.GENRES[0]; handlers.change(); assert.match(hint.textContent, /ทุกหมวด/)
  assert.equal(input.value, notes); assert.equal(box.hidden, false); assert.equal(focused, 1)
})
test('category normalization and profile migration preserve custom instead of mapping it back', async () => {
  if (existsSync(new URL('../extension/category-themes.js', import.meta.url))) {
    const { categoryGenre } = await import('../extension/category-themes.js'); assert.equal(categoryGenre('custom'), 'custom')
  }
  if (prompts.currentGenre) assert.equal(prompts.currentGenre('custom'), 'custom')
  if (!existsSync(new URL('../pipeline/lib/clip_profile.mjs', import.meta.url))) return
  const source = read('pipeline/lib/clip_profile.mjs'), start = source.indexOf('export async function ensureProfile'), end = source.indexOf('\n}', start) + 2
  let stored = null
  const context = vm.createContext({ CONCEPT: prompts.CONCEPT, readProfile: () => stored, categoryOf: prompts.categoryOf, detectCategory: () => { throw Error('must not guess category') }, loadConfig: () => ({ script: { genre: 'custom' } }), clipStyle: () => ({ artStyle: 'doodle' }), resolveMood: () => 'off', resolveScare: () => 'medium', process: { env: {} }, saveProfile: (slug, value) => { stored = value }, figuresOf: () => [], nextIssueNumber: () => 1, scareApplies: () => false, console })
  vm.runInContext(source.slice(start, end).replace('export ', '') + '\nglobalThis.ensure = ensureProfile', context)
  const profile = await context.ensure('test', { title: 'แมว', genre: 'custom', log: () => {} })
  assert.equal(profile.category, 'custom'); assert.equal((await context.ensure('test', { title: 'แมว', log: () => {} })).category, 'custom')
  const module = await import('../pipeline/lib/clip_profile.mjs')
  if (module.migrateProfile) assert.equal(module.migrateProfile({ category: 'custom', title: 'แมว' }).category, 'custom')
})
test('customer package includes the new module and UI offers custom without restricting comments', () => {
  assert.equal(shipsToCustomer('extension/custom-category.js'), true)
  assert.match(read('extension/sidepanel.js'), /\['mix', \.\.\.GENRES, 'custom'\]/)
  assert.match(read('extension/sidepanel.html'), /id="customGenreHint"/)
  assert.match(read('extension/sidepanel.js'), /genre: S.genre, language: S.language, targetMinutes:/)
})
