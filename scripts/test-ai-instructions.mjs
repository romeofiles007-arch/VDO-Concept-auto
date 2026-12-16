import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { normalizeAiInstructions, aiInstructionsRule, applyAiInstructions, createAiInstructions } from '../extension/ai-instructions.js'
import * as shared from '../extension/prompts.js'
import * as prompts from '../pipeline/lib/prompts.mjs'
import { loadConfig } from '../pipeline/lib/config.mjs'
import { shipsToCustomer } from '../bridge/package-rules.js'
const marker = '[CARTOON_USER_INSTRUCTIONS]'
const notes = 'ใช้ภาษาพูด และยกตัวอย่างจากชีวิตประจำวัน'
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
function element() { const handlers = {}; return { value: '', disabled: false, readOnly: false, textContent: '', addEventListener: (key, fn) => { handlers[key] = fn }, fire: key => handlers[key]?.() } }
function panel(options = {}) {
  const input = element(), saveButton = element(), clearButton = element(), writes = [], caches = [], statuses = []
  let persisted = options.saved ?? ''
  const editor = createAiInstructions({ input, saveButton, clearButton,
    read: options.read ?? (async () => ({ text: persisted })),
    write: options.write ?? (async text => { writes.push(text); persisted = text; return { text } }),
    cache: value => caches.push(value), onStatus: (...status) => statuses.push(status) })
  return { ...editor, input, saveButton, clearButton, writes, caches, statuses, type(text) { input.value = text; input.fire('input') } }
}
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

test('normalizes notes, validates type and size, permits clearing', () => {
  assert.equal(normalizeAiInstructions('  ก\r\nข  '), 'ก\nข')
  assert.equal(normalizeAiInstructions(undefined), '')
  assert.equal(normalizeAiInstructions('  '), '')
  assert.throws(() => normalizeAiInstructions({}), /ข้อความ/)
  assert.throws(() => normalizeAiInstructions('ก'.repeat(6001)), /6,000/)
  assert.equal(normalizeAiInstructions('ก'.repeat(6000)).length, 6000)
})
test('adds one instruction block, replaces old notes, and removes cleared notes', () => {
  assert.equal(applyAiInstructions('original', ''), 'original')
  const first = applyAiInstructions('original', 'เก่า')
  const replaced = applyAiInstructions(first, notes)
  assert.equal(replaced.split(marker).length, 2)
  assert.ok(replaced.includes(notes)); assert.ok(!replaced.includes('\nเก่า\n'))
  assert.equal(applyAiInstructions(replaced, ''), 'original')
  assert.match(aiInstructionsRule(notes), /ห้ามนำรายการคำแนะนำนี้ไปอ่านเป็นบทพากย์/)
  assert.match(aiInstructionsRule(notes), /รุ่นโมเดล และเงื่อนไขเครดิต/)
})
test('loads saved instructions after reopening without another write', async () => {
  const p = panel({ saved: notes }); await p.load(); assert.equal(p.input.value, notes)
  assert.equal(await p.flush(), notes); assert.deepEqual(p.writes, [])
  const reopened = panel({ saved: notes }); await reopened.load(p.caches.at(-1)); assert.equal(reopened.text(), notes)
})
test('typing during a slow server load preserves the newer draft', async () => {
  const request = deferred(), p = panel({ read: () => request.promise })
  const loading = p.load(); p.type(notes); request.resolve({ text: 'เก่า' }); await loading
  assert.equal(p.text(), notes); assert.equal(p.caches.at(-1).pending, true)
  await p.flush(); assert.deepEqual(p.writes, [notes])
})
test('a cached unsaved draft wins over the stored value and flush saves it', async () => {
  const p = panel({ saved: 'เก่า' }); await p.load({ text: notes, pending: true })
  assert.equal(p.text(), notes); await p.flush(); assert.deepEqual(p.writes, [notes])
  assert.equal(p.caches.at(-1).pending, false)
})
test('save button persists notes; clear button persists an empty value', async () => {
  const p = panel(); await p.load(); p.type(notes); p.saveButton.fire('click'); await p.flush()
  assert.deepEqual(p.writes, [notes]); p.clearButton.fire('click'); await p.flush()
  assert.deepEqual(p.writes, [notes, '']); assert.equal(p.text(), '')
})
test('write failure keeps draft and permits retry even for synchronous errors', async () => {
  let fail = true
  const p = panel({ write: text => { if (fail) throw Error('offline'); return { text } } })
  await p.load(); p.type(notes); await assert.rejects(p.flush(), /offline/)
  assert.equal(p.text(), notes); assert.equal(p.caches.at(-1).pending, true)
  assert.equal(p.input.readOnly, false); fail = false
  assert.equal(await p.flush(), notes); assert.equal(p.caches.at(-1).pending, false)
})
test('read failure blocks generation without overwriting server notes and permits retry', async () => {
  let fail = true
  const p = panel({ read: () => { if (fail) throw Error('offline'); return { text: notes } } })
  await assert.rejects(p.flush(), /offline/); assert.deepEqual(p.writes, [])
  fail = false; assert.equal(await p.flush(), notes)
})
test('concurrent start/save waits for a single write and locks editing while saving', async () => {
  const request = deferred(); let calls = 0
  const p = panel({ write: async text => { calls++; await request.promise; return { text } } })
  await p.load(); p.type(notes); const a = p.flush(), b = p.flush()
  await Promise.resolve(); assert.equal(p.input.readOnly, true); assert.equal(calls, 1)
  request.resolve(); assert.deepEqual(await Promise.all([a, b]), [notes, notes]); assert.equal(p.input.readOnly, false)
})
test('API persists to disk, reloads, clears, and rejects invalid input without overwriting', async () => {
  const base = resolve(tmpdir()), root = mkdtempSync(join(base, 'codex-ai-notes-'))
  const file = join(root, 'config.json'); writeFileSync(file, JSON.stringify({ script: { language: 'th' } }))
  const source = read('bridge/ui.js'), start = source.indexOf("if (path === '/api/ai-instructions')"), end = source.indexOf("if (req.method === 'GET' && path === '/api/state')", start)
  const ctx = vm.createContext({ normalizeAiInstructions, readBody: async req => req.body, json: (res, status, body) => { res.status = status; res.body = body }, loadConfig: () => JSON.parse(readFileSync(file, 'utf8')), updateConfig: mutate => { const c = JSON.parse(readFileSync(file, 'utf8')); mutate(c); writeFileSync(file, JSON.stringify(c)) } })
  vm.runInContext('globalThis.route = async (req) => { const path="/api/ai-instructions", res={}; ' + source.slice(start, end) + '; return res }', ctx)
  // The real handler returns true; capture the HTTP response in json instead.
  let response
  ctx.json = (res, status, body) => { response = { status, body } }
  const run = async (method, body) => { await ctx.route({ method, body }); return response }
  try {
    assert.equal((await run('GET')).body.text, '')
    assert.equal((await run('POST', { text: notes })).status, 200)
    assert.equal((await run('GET')).body.text, notes)
    assert.equal(JSON.parse(readFileSync(file)).script.language, 'th')
    for (const value of [undefined, 9, {}, 'ก'.repeat(6001)]) assert.equal((await run('POST', { text: value })).status, 400)
    assert.equal((await run('GET')).body.text, notes)
    assert.equal((await run('POST', { text: '' })).body.text, '')
    assert.equal(JSON.parse(readFileSync(file)).script.aiInstructions, '')
  } finally {
    assert.ok(root.startsWith(base + sep)); rmSync(root, { recursive: true })
  }
})
test('all shared topic and script builders include notes and keep empty behavior', () => {
  for (const build of [opts => shared.topicsPrompt('blueprint', opts), opts => shared.scoredTopicsPrompt('blueprint', opts), opts => shared.scriptPrompt('blueprint', 'หัวข้อ', opts)]) {
    assert.ok(build({ aiInstructions: notes }).includes(notes))
    assert.ok(!build({ aiInstructions: '' }).includes(marker))
  }
})
test('real pipeline builders pass saved notes to topics, scripts, shotlists and Flow', () => {
  const config = structuredClone(loadConfig()); config.script.aiInstructions = notes
  for (const output of [prompts.topicsPrompt(config), prompts.scoredTopicsPrompt(config), prompts.scriptPrompt(config, 'หัวข้อ'), prompts.shotlistPrompt(config, { title: 'หัวข้อ', slots: [], timecodeText: '', slug: null }), prompts.flowPrompt('brief', config)]) assert.ok(output.includes(notes))
})
test('autopilot retries reapply instructions without duplicating the original block', async () => {
  const source = read('pipeline/autopilot.mjs'), start = source.indexOf('async function askChatGPT('), end = source.indexOf('\n}', start) + 2
  const sent = [], ctx = vm.createContext({ config: { script: { aiInstructions: notes } }, applyAiInstructions, promptChatGPT: async prompt => { sent.push(prompt); return 'บท' } })
  vm.runInContext(source.slice(start, end) + '\nglobalThis.ask = askChatGPT', ctx)
  await ctx.ask('แก้ความยาวบท', 'test'); await ctx.ask(applyAiInstructions('บทเดิม', 'เก่า'), 'test')
  for (const prompt of sent) { assert.ok(prompt.includes(notes)); assert.equal(prompt.split(marker).length, 2) }
  if (source.includes('const writer = (() =>')) assert.match(source, /async ask\(prompt, label,[^\n]+\n\s+prompt = applyAiInstructions/)
})
test('shotlist followup wrapper applies notes to every round including repair rounds', () => {
  const source = read('pipeline/lib/shotlist.mjs'), start = source.indexOf('export function nextRoundPrompt('), end = source.indexOf('\n}', start) + 2
  let next = { prompt: 'เติมช็อตที่ขาด', round: 2 }
  const ctx = vm.createContext({ applyAiInstructions, buildNextRoundPrompt: () => next })
  vm.runInContext(source.slice(start, end).replace('export ', '') + '\nglobalThis.next = nextRoundPrompt', ctx)
  const config = { script: { aiInstructions: notes } }
  assert.ok(ctx.next(config).prompt.includes(notes)); next = { prompt: 'แก้ช็อตซ้ำ' }; assert.ok(ctx.next(config).prompt.includes(notes))
  next = null; assert.equal(ctx.next(config), null)
})
test('customer UI exposes persistent instructions beside Auto and flushes before starting work', () => {
  const html = read('extension/sidepanel.html'), js = read('extension/sidepanel.js'), web = read('ui/index.html')
  assert.ok(html.indexOf('id="aiInstructionsBox"') < html.indexOf('id="startAuto"'))
  assert.match(html, /\.aiNotes\s*\{[^}]*border:1px solid var\(--line\)/)
  assert.match(html, /for="aiInstructions"/); assert.match(html, /id="aiInstructions"[^>]*maxlength="6000"/)
  assert.match(js, /'\/api\/autopilot\/from-script'[^\n]*await aiNotes.flush\(\)/)
  assert.match(js, /prompt = applyAiInstructions\(prompt, await aiNotes.flush\(\)\)/)
  if (js.includes('const PANEL_SETTINGS')) assert.match(js, /const PANEL_SETTINGS = \['aiInstructions', 'aiInstructionsPending'/)
  assert.match(web, /createAiInstructions/); assert.match(read('bridge/ui.js'), /'\/assets\/ai-instructions.js'/)
  assert.equal(shipsToCustomer('extension/ai-instructions.js'), true)
})
