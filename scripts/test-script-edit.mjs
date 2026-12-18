import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, utimesSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { createScriptEditor } from '../extension/script-editor.js'
import { cleanScript } from '../pipeline/lib/prompts.mjs'
import { estimateMinutes } from '../pipeline/lib/segment.mjs'
import { shipsToCustomer } from '../bridge/package-rules.js'
import * as storyPrompts from '../extension/prompts.js'
function element() {
  const handlers = {}
  return { value: '', disabled: false, readOnly: false, addEventListener: (event, fn) => { handlers[event] = fn }, fire: (event) => handlers[event]?.() }
}
function editor({ source = { text: 'บทเดิม' }, save, proceed, busy = false } = {}) {
  const input = element(), saveButton = element(), resetButton = element(), continueButton = element(), statuses = [], calls = [], continuations = [], events = []
  const state = { source, key: 'เรื่องแรก', busy }
  const instance = createScriptEditor({ input, saveButton, resetButton, continueButton, getSource: () => state.source, getKey: () => state.key, isBusy: () => state.busy,
    onDraft: text => { if (state.source) state.source.draft = text }, onStatus: (...args) => statuses.push(args),
    onSave: async snapshot => { calls.push(snapshot); events.push('save'); const value = save ? await save(snapshot) : snapshot.text.trim(); if (state.key === snapshot.key) state.source = { text: value }; events.push('saved'); return value },
    onContinue: async snapshot => { events.push('continue'); continuations.push(snapshot); if (proceed) await proceed(snapshot) }
  })
  instance.render()
  return { ...instance, state, input, saveButton, resetButton, continueButton, statuses, calls, continuations, events, continue: () => continueButton.fire('click'), type: text => { input.value = text; input.fire('input') }, commit: () => saveButton.fire('click') }
}
test('the script is editable and can be saved even without changes', () => {
  const h = editor(); assert.equal(h.input.readOnly, false); assert.equal(h.input.value, 'บทเดิม'); assert.equal(h.saveButton.disabled, false)
})
test('polling and blur do not overwrite a draft', () => {
  const h = editor(); h.type('บทที่ลูกค้าแก้'); h.state.source = { ...h.state.source }; h.render(); h.render(); assert.equal(h.input.value, 'บทที่ลูกค้าแก้'); assert.equal(h.dirty(), true); assert.equal(h.text(), 'บทที่ลูกค้าแก้')
})
test('a restored draft is detected before the first render and survives reopening', () => {
  const h = editor({ source: { text: 'บทเดิม', draft: 'ร่างที่ยังไม่ได้บันทึก' } }); assert.equal(h.input.value, 'ร่างที่ยังไม่ได้บันทึก'); assert.equal(h.dirty(), true)
})
test('saving updates the source, clears dirty state, and retains the previous text for conflict checking', async () => {
  const h = editor(); h.type('บทแก้แล้ว'); await h.commit(); assert.equal(h.state.source.text, 'บทแก้แล้ว'); assert.equal(h.dirty(), false); assert.equal(h.calls[0].previous, 'บทเดิม'); assert.equal(h.saveButton.disabled, false)
})
test('failed saves retain the draft and allow retry', async () => {
  let attempts = 0; const h = editor({ save: async ({ text }) => { if (!attempts++) throw new Error('network unavailable'); return text } }); h.type('ห้ามหาย'); await h.commit(); assert.equal(h.input.value, 'ห้ามหาย'); assert.equal(h.dirty(), true); assert.equal(h.saveButton.disabled, false); await h.commit(); assert.equal(h.dirty(), false)
})
test('a conflict keeps local edits even if the server copy changes', async () => {
  const h = editor({ save: async () => { throw new Error('conflict') } }); h.type('ร่างของฉัน'); h.state.source.text = 'บทจากอีกหน้าต่าง'; h.render(); await h.commit(); assert.equal(h.input.value, 'ร่างของฉัน'); assert.equal(h.calls[0].previous, 'บทเดิม'); assert.equal(h.dirty(), true)
})
test('reset uses the latest saved source', () => {
  const h = editor(); h.type('ร่าง'); h.state.source.text = 'ฉบับล่าสุด'; h.resetButton.fire('click'); assert.equal(h.input.value, 'ฉบับล่าสุด'); assert.equal(h.dirty(), false)
})
test('blank scripts cannot be committed', async () => {
  const h = editor(); h.type('  \n  '); await h.commit(); assert.equal(h.saveButton.disabled, true); assert.equal(h.calls.length, 0)
})
test('active jobs allow drafting but block saving into a running project', async () => {
  const h = editor(); h.type('แก้'); h.state.busy = true; h.render(); h.type('ร่างระหว่างรอ'); await h.commit(); assert.equal(h.input.readOnly, false); assert.equal(h.input.value, 'ร่างระหว่างรอ'); assert.equal(h.calls.length, 0)
})
test('switching projects while a save is pending does not replace the new project', async () => {
  let release; const h = editor({ save: snapshot => new Promise(resolve => { release = () => resolve(snapshot.text) }) }); h.type('บทเรื่องแรก'); const pending = h.commit(); h.state.key = 'เรื่องสอง'; h.state.source = { text: 'บทเรื่องสอง' }; h.render(); release(); await pending; assert.equal(h.input.value, 'บทเรื่องสอง'); assert.equal(h.state.source.text, 'บทเรื่องสอง')
})
const stageSource = readFileSync(new URL('../pipeline/lib/stage2.mjs', import.meta.url), 'utf8').replace(/^import[^\n]*\r?\n/gm, '').replace(/^export /gm, '')
const uiSource = readFileSync(new URL('../bridge/ui.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const routeStart = uiSource.indexOf("      if (req.method === 'POST' && (path === '/api/import'")
const routeEnd = uiSource.indexOf('\n      }', routeStart) + 8
assert.ok(routeStart >= 0 && routeEnd > routeStart)
function storage() {
  const root = mkdtempSync(join(tmpdir(), 'script-edit-'))
  const config = { script: { language: 'th', titleLanguage: 'th', targetMinutes: 1, wordsPerMinute: 150 } }
  const state = { running: false, producing: false, jobs: new Map(), result: null, readings: [] }
  const context = vm.createContext({ ROOT: root, join, writeFileSync, readFileSync, existsSync, cleanScript, estimateMinutes,
    readProfile: () => ({}), paceOf: storyPrompts.paceOf ?? (() => 'normal'),
    projectDir: slug => { const dir = join(root, 'projects', slug, '01_script'); mkdirSync(dir, { recursive: true }); return dir },
    slugify: () => 'test-story', parseReadingsBlock: () => ({ readings: { old: 'reading' } }), saveProjectReadings: (...args) => state.readings.push(args)
  })
  vm.runInContext(stageSource + '\nglobalThis.disk = { saveScript, loadScript };', context)
  Object.assign(context, { TOPICS_FILE: join(root, 'projects', 'topics.json'), SELECTED_FILE: join(root, 'projects', 'selected_topic.json'), mkdirSync,
    loadConfig: () => ({ script: { ...config.script } }), runner: { snapshot: () => ({ status: state.running ? 'running' : 'idle' }) }, production: { active: () => state.producing }, jobs: state.jobs,
    readBody: async req => req.body, json: (_res, status, data) => { state.result = { status, data } }
  })
  vm.runInContext('globalThis.route = async (req, path = "/api/import") => { const res = {};\n' + uiSource.slice(routeStart, routeEnd) + '\n};', context)
  const title = 'เรื่องทดสอบ'
  const body = { topics: [{ n: 1, title }], n: 1, language: 'th', targetMinutes: 1 }
  return { state, config, context, root,
    save: (text, manual = false) => context.disk.saveScript(config, title, text, { manual }),
    load: () => context.disk.loadScript(config, title),
    request: async (extra, path = '/api/import') => { await context.route({ method: 'POST', body: { ...body, ...extra } }, path); return state.result },
    cleanup: () => { assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep)); assert.ok(root.includes('script-edit-')); rmSync(root, { recursive: true, force: true }) }
  }
}
test('manual edits preserve exact narration, make a backup, and retain pronunciation overrides', async () => {
  const h = storage(); try { const old = h.save('บทเดิม'); const count = h.state.readings.length; const draft = 'บทใหม่\r\n[ข้อความที่ตั้งใจเก็บ]\r\nOUTPUT 2: ตัวอย่าง'; const out = await h.request({ manual: true, expectedScript: old.script, script: draft }); assert.equal(out.status, 200); assert.equal(h.load().script, draft.replace(/\r\n/g, '\n')); assert.equal(readFileSync(old.file + '.bak', 'utf8'), old.script); assert.equal(h.state.readings.length, count + 1) } finally { h.cleanup() }
})
test('an unchanged manual save preserves the script timestamp', async () => {
  const h = storage(); try { const old = h.save('บทเดิม'); const fixed = new Date('2020-01-01'); utimesSync(old.file, fixed, fixed); const result = await h.request({ manual: true, expectedScript: old.script, script: old.script }); assert.equal(result.status, 200); assert.equal(statSync(old.file).mtimeMs, +fixed); assert.equal(existsSync(old.file + '.bak'), false) } finally { h.cleanup() }
})
test('blank edits cannot replace a saved script', async () => {
  const h = storage(); try { h.save('บทเดิม'); const out = await h.request({ manual: true, script: ' \n ' }); assert.equal(out.status, 400); assert.equal(h.load().script, 'บทเดิม') } finally { h.cleanup() }
})
test('concurrent edits are rejected before writing script or topic selection', async () => {
  const h = storage(); try { h.save('บทจากอีกหน้าต่าง'); const out = await h.request({ manual: true, expectedScript: 'บทเก่า', script: 'ร่างของฉัน' }); assert.equal(out.status, 409); assert.equal(h.load().script, 'บทจากอีกหน้าต่าง'); assert.equal(existsSync(h.load().file + '.bak'), false) } finally { h.cleanup() }
})
test('retrying an already saved edit succeeds without changing its timestamp', async () => {
  const h = storage(); try { const old = h.save('บทใหม่'); const fixed = new Date('2020-01-01'); utimesSync(old.file, fixed, fixed); const out = await h.request({ manual: true, expectedScript: 'บทเก่า', script: 'บทใหม่' }); assert.equal(out.status, 200); assert.equal(statSync(old.file).mtimeMs, +fixed) } finally { h.cleanup() }
})
for (const active of ['running', 'producing', 'jobs']) test('saving is rejected while ' + active + ' is active', async () => {
  const h = storage(); try { h.save('บทเดิม'); if (active === 'jobs') h.state.jobs.set('j', { status: 'queued' }); else h.state[active] = true; const out = await h.request({ manual: true, script: 'บทใหม่' }); assert.equal(out.status, 409); assert.equal(h.load().script, 'บทเดิม') } finally { h.cleanup() }
})
test('ordinary resync does not strip manually saved narration', async () => {
  const h = storage(); try { const raw = 'บทที่แก้เอง\nOUTPUT 2: ข้อความตั้งใจ'; const old = h.save(raw, true); const fixed = new Date('2020-01-01'); utimesSync(old.file, fixed, fixed); const out = await h.request({ script: raw }); assert.equal(out.status, 200); assert.equal(h.load().script, raw); assert.equal(statSync(old.file).mtimeMs, +fixed) } finally { h.cleanup() }
})
test('generated scripts still use the existing cleanup', async () => {
  const h = storage(); try { const raw = 'OUTPUT 2\n\nบทพากย์ที่ส่งจาก ChatGPT'; await h.request({ script: raw }); assert.equal(h.load().script, cleanScript(raw)) } finally { h.cleanup() }
})
test('both interfaces use the shared editor and do not overwrite its value during rendering', () => {
  for (const file of ['extension/sidepanel.html', 'ui/index.html']) { const s = readFileSync(new URL('../' + file, import.meta.url), 'utf8'); assert.match(s, /<textarea[^>]*id="scriptText"/); assert.match(s, /id="saveScriptEdits"/); assert.match(s, /id="resetScriptEdits"/) }
  for (const file of ['extension/sidepanel.js', 'ui/index.html']) { const s = readFileSync(new URL('../' + file, import.meta.url), 'utf8'); assert.ok(s.includes('createScriptEditor')); assert.ok(!s.includes("$('scriptText').textContent =")) }
  assert.ok(uiSource.includes("'/assets/script-editor.js': ['script-editor.js'"))
})

test('the new editor ships in customer updates', () => {
  assert.equal(shipsToCustomer('extension/script-editor.js'), true)
})

if (stageSource.includes('function scriptProblem(')) test('manually saved narration is not rejected as an AI-generated clarification', () => {
  const h = storage(); try { const result = h.save('ประโยคสั้นที่ลูกค้าตั้งใจแก้เอง', true); assert.equal(result.problem, null); assert.equal(h.load().problem, null) } finally { h.cleanup() }
})

test('the dedicated edit endpoint always saves manual narration and requires no older-server fallback', async () => {
  const h = storage(); try { h.save('บทเดิม'); const raw = 'บทใหม่\nOUTPUT 2: ข้อความที่ต้องเก็บ'; const out = await h.request({ script: raw, expectedScript: 'บทเดิม' }, '/api/script/edit'); assert.equal(out.status, 200); assert.equal(h.load().script, raw) } finally { h.cleanup() }
})
test('saving unchanged text is actionable and displays success beside the button', async () => {
  const h = editor(); assert.equal(h.saveButton.disabled, false); await h.commit(); assert.equal(h.calls.length, 1); assert.match(h.statuses.at(-1)[0], /บันทึกบทแล้ว/)
})
test('both interfaces expose a nearby rewrite button and edit status', () => {
  for (const file of ['extension/sidepanel.html', 'ui/index.html']) { const html = readFileSync(new URL('../' + file, import.meta.url), 'utf8'); assert.match(html, /id="rewriteScript"/); assert.match(html, /id="scriptEditStatus"/) }
  for (const file of ['extension/sidepanel.js', 'ui/index.html']) { const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8'); assert.ok(source.includes("$('rewriteScript').addEventListener('click', writeScript)")); assert.ok(source.includes("'/api/script/edit'")) }
})

const panelSource = readFileSync(new URL('../extension/sidepanel.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const writerStart = panelSource.indexOf('async function writeScript() {')
const writerCode = panelSource.slice(writerStart, panelSource.indexOf('\n}', writerStart) + 2)
function writer(ask) {
  const S = { selected: { n: 1, title: 'เรื่องเดิม' }, script: { text: 'บทเดิม', draft: 'ร่างเดิม' }, language: 'th', minutes: 1 }
  const statuses = [], reloads = []
  const elements = new Map()
  const ctx = vm.createContext({ S, busy: false, workBusy: () => false, clip: { engage: 'on' }, WORDS_PER_MINUTE: 150,
    $: id => { if (!elements.has(id)) elements.set(id, { value: '1' }); return elements.get(id) },
    selfMode: () => false, readLength: () => 1, resolveMood: () => 'normal', resolveScare: () => 'normal', paceOf: storyPrompts.paceOf ?? (() => 'normal'),
    scriptPrompt: () => '', blueprint: async () => '', askWriter: ask, selectedWriter: () => ({ label: 'Gemini เว็บ' }), cleanScript,
    withBusy: async (_id, _message, fn) => fn(), parseReadingsBlock: () => ({ readings: {} }),
    scriptEditor: { reload: () => reloads.push(S.script) }, save: async () => {}, render: () => {},
    setStatus: (...args) => statuses.push(args), failStatus: (...args) => statuses.push(args)
  })
  vm.runInContext(writerCode + '\nglobalThis.write = writeScript;', ctx)
  return { S, statuses, reloads, go: ctx.write }
}
test('rewrite keeps the existing script and draft if the writer fails', async () => {
  const h = writer(async () => { throw new Error('writer unavailable') }); await h.go(); assert.equal(h.S.script.text, 'บทเดิม'); assert.equal(h.S.script.draft, 'ร่างเดิม'); assert.equal(h.reloads.length, 0)
})
test('a successful rewrite replaces the old draft only after receiving the new script', async () => {
  const h = writer(async () => 'บทใหม่ที่เขียนสำเร็จ'); await h.go(); assert.equal(h.S.script.text, 'บทใหม่ที่เขียนสำเร็จ'); assert.equal(h.S.script.draft, undefined); assert.equal(h.reloads.length, 1)
})
test('edits typed while rewriting are retained alongside the new script', async () => {
  let release; const h = writer(() => new Promise(resolve => { release = resolve })); const pending = h.go(); await new Promise(resolve => setImmediate(resolve)); h.S.script.draft = 'แก้เพิ่มระหว่างรอ'; release('บทใหม่'); await pending; assert.equal(h.S.script.text, 'บทใหม่'); assert.equal(h.S.script.draft, 'แก้เพิ่มระหว่างรอ')
})
test('an empty writer response does not erase the existing script', async () => {
  const h = writer(async () => ''); await h.go(); assert.equal(h.S.script.text, 'บทเดิม'); assert.equal(h.reloads.length, 0)
})

if (stageSource.includes('function scriptProblem(')) test('explicitly accepting an unchanged generated script also marks it as user-approved narration', async () => {
  const h = storage(); try { const old = h.save('บทสั้นที่ผู้ใช้ยืนยัน'); const out = await h.request({ script: old.script, expectedScript: old.script }, '/api/script/edit'); assert.equal(out.status, 200); assert.equal(h.load().problem, null) } finally { h.cleanup() }
})

test('one click saves the edited draft before continuing with the exact saved narration', async () => {
  const h = editor(); h.type('  บทที่ลูกค้าเลือกใช้  '); await h.continue(); assert.deepEqual(h.events, ['save', 'saved', 'continue']); assert.equal(h.state.source.text, 'บทที่ลูกค้าเลือกใช้'); assert.equal(h.continuations[0].text, 'บทที่ลูกค้าเลือกใช้'); assert.equal(h.dirty(), false)
})
test('a failed save never starts the pipeline and retains the draft', async () => {
  const h = editor({ save: async () => { throw new Error('offline') } }); h.type('ร่างที่ต้องเก็บ'); await h.continue(); assert.equal(h.continuations.length, 0); assert.equal(h.input.value, 'ร่างที่ต้องเก็บ'); assert.equal(h.dirty(), true)
})
test('a failed pipeline start leaves the successfully saved script available to retry', async () => {
  const h = editor({ proceed: async () => { throw new Error('busy') } }); h.type('บทที่บันทึกแล้ว'); await h.continue(); assert.equal(h.state.source.text, 'บทที่บันทึกแล้ว'); assert.equal(h.dirty(), false); assert.equal(h.continueButton.disabled, false); assert.match(h.statuses.at(-1)[0], /บันทึกบทแล้ว แต่เริ่มทำคลิปไม่ได้/)
})
test('continuing twice during one save cannot launch duplicate pipelines', async () => {
  let release; const h = editor({ save: snap => new Promise(resolve => { release = () => resolve(snap.text) }) }); h.type('บทใหม่'); const first = h.continue(); await h.continue(); assert.equal(h.calls.length, 1); release(); await first; assert.equal(h.continuations.length, 1)
})
test('a project change during save prevents starting the wrong project', async () => {
  let release; const h = editor({ save: snap => new Promise(resolve => { release = () => resolve(snap.text) }) }); h.type('เรื่องแรก'); const first = h.continue(); h.state.key = 'เรื่องสอง'; h.state.source = { text: 'บทเรื่องสอง' }; h.render(); release(); await first; assert.equal(h.continuations.length, 0); assert.equal(h.state.source.text, 'บทเรื่องสอง')
})
test('busy or empty editors cannot start automatic generation', async () => {
  const h = editor({ busy: true }); await h.continue(); assert.equal(h.calls.length, 0); assert.equal(h.continuations.length, 0); h.state.busy = false; h.type('   '); await h.continue(); assert.equal(h.continuations.length, 0)
})
const autopilotRouteStart = uiSource.indexOf("      if (req.method === 'POST' && (path === '/api/autopilot'")
const autopilotRouteEnd = uiSource.indexOf('\n      }', autopilotRouteStart) + 8
assert.ok(autopilotRouteStart >= 0 && autopilotRouteEnd > autopilotRouteStart)
function pipelineStorage() {
  const h = storage(), starts = []
  Object.assign(h.context, {
    clipSettings: () => ({ enabled: false }), hasKey: () => false, GENRES: [],
    categoryOf: () => ({ id: 'mix' }), selfMonkReady: () => true, SELF_NOT_READY: 'not ready',
    panelPick: () => null, currentGenre: () => null,
    readJson: (file, fallback) => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback,
    updateConfig: fn => fn(h.config),
  })
  h.context.runner.start = (step, slug, options) => { starts.push({ step, slug, options }); h.state.running = true; return { status: 'running', step, slug } }
  h.context.production.current = () => null
  vm.runInContext('globalThis.startRoute = async (req, path = "/api/autopilot/from-script") => { const res = {};\n' + uiSource.slice(autopilotRouteStart, autopilotRouteEnd) + '\n};', h.context)
  return { ...h, starts, start: async extra => { await h.context.startRoute({ method: 'POST', body: { title: 'เรื่องทดสอบ', expectedScript: h.load()?.script, language: 'th', minutes: 1, ...extra } }); return h.state.result } }
}
test('approved narration starts at voice even if a caller asks to restart the script', async () => {
  const h = pipelineStorage(); try { const saved = h.save('บทสั้นที่ลูกค้ารับรอง', true); assert.equal(h.load().manual, true); const out = await h.start({ restartFrom: 'script' }); assert.equal(out.status, 200); assert.equal(h.starts.length, 1); assert.equal(h.starts[0].step, 'autopilot'); assert.equal(h.starts[0].options.restartFrom, 'voice'); assert.equal(h.starts[0].options.autoTopic, false); assert.equal(h.load().script, saved.script) } finally { h.cleanup() }
})
test('a script changed after saving is rejected before launching a process', async () => {
  const h = pipelineStorage(); try { h.save('บทฉบับใหม่', true); const out = await h.start({ expectedScript: 'บทฉบับเก่า' }); assert.equal(out.status, 409); assert.equal(h.starts.length, 0) } finally { h.cleanup() }
})
test('missing or unapproved scripts cannot start through the edited-script endpoint', async () => {
  const h = pipelineStorage(); try { let out = await h.start(); assert.equal(out.status, 409); h.save('บทที่ยังไม่ได้ยืนยัน'); out = await h.start(); assert.equal(out.status, 409); assert.equal(h.starts.length, 0) } finally { h.cleanup() }
})
test('the edited-script endpoint cannot choose a different topic automatically', async () => {
  const h = pipelineStorage(); try { h.save('บทที่รับรอง', true); const out = await h.start({ title: '', autoTopic: true }); assert.equal(out.status, 400); assert.equal(h.starts.length, 0) } finally { h.cleanup() }
})
for (const active of ['running', 'producing', 'jobs']) test('automatic continuation does not overlap ' + active, async () => {
  const h = pipelineStorage(); try { h.save('บทที่รับรอง', true); if (active === 'jobs') h.state.jobs.set('j', { status: 'running' }); else h.state[active] = true; const out = await h.start(); assert.equal(out.status, 409); assert.equal(h.starts.length, 0) } finally { h.cleanup() }
})
test('normal resync may not replace narration while a pipeline is running', async () => {
  const h = storage(); try { h.save('บทที่กำลังใช้', true); h.state.running = true; const out = await h.request({ script: 'บทค้างจากอีกหน้าต่าง' }); assert.equal(out.status, 409); assert.equal(h.load().script, 'บทที่กำลังใช้') } finally { h.cleanup() }
})
test('pipeline script department never rewrites approved narration even when its length is far from target', async () => {
  const source = readFileSync(new URL('../pipeline/autopilot.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('async function scriptDepartment() {')
  const code = source.slice(start, source.indexOf('\n}', start) + 2)
  const calls = []
  const ctx = vm.createContext({ config: {}, title: 'เรื่องทดสอบ', loadScript: () => ({ manual: true, script: 'คำที่ลูกค้าแก้', minutes: 0.01, target: 10, problem: 'short' }), dept: (id, value) => calls.push([id, value]), askChatGPT: () => { throw new Error('must not rewrite narration') } })
  vm.runInContext(code + '\nglobalThis.go = scriptDepartment;', ctx); await ctx.go(); assert.equal(calls.length, 1); assert.equal(calls[0][0], 'script'); assert.equal(calls[0][1].status, 'done')
})
test('both interfaces provide the single-action continuation button', () => {
  for (const file of ['extension/sidepanel.html', 'ui/index.html']) assert.match(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), /id="continueScriptAuto"/)
  for (const file of ['extension/sidepanel.js', 'ui/index.html']) assert.ok(readFileSync(new URL('../' + file, import.meta.url), 'utf8').includes("'/api/autopilot/from-script'"))
})
