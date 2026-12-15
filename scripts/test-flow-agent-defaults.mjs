import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
const driver = readFileSync(new URL('../extension/content-flow-agent.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const flowText = readFileSync(new URL('../extension/flow-text.js', import.meta.url), 'utf8')
function method(name) {
  const match = new RegExp('^( *)(?:async )?function ' + name + '\\(', 'm').exec(driver)
  assert.ok(match, name)
  const end = driver.indexOf('\n' + match[1] + '}', match.index)
  return driver.slice(match.index, end + match[1].length + 2)
}
const code = ['waitFor', 'waitSettled', 'setAgentImageDefaults'].map(method).join('\n')
function page({ model = 'Nano Banana 2 Lite', ratio = '9:16', count = 'x2', countMode = 'normal', missingModel = false, hiddenDuplicate = false, modelSave = false, ratioSave = false, duplicateModel = false, duplicateCount = false, multipleChecked = false, disappearAt = Infinity, enabledAt = 0, disconnected = false, cancelAt = Infinity, quotaAt = Infinity } = {}) {
  let now = 0
  const pending = []
  const clicks = []
  let reverted = false
  const later = (ms, fn) => pending.push({ at: now + ms, fn })
  const sleep = async (ms) => {
    now += ms
    for (let i = pending.length - 1; i >= 0; i--) if (pending[i].at <= now) { const [p] = pending.splice(i, 1); p.fn() }
  }
  const chooseCount = (mode) => {
    clicks.push({ name: 'x1', mode, at: now })
    if (countMode === 'blocked' || (countMode === 'ignore-native' && mode === 'native')) return
    count = 'x1'
    if (countMode === 'revert-once' && !reverted) { reverted = true; later(600, () => { count = 'x2' }) }
    if (countMode === 'changes-model') model = 'Nano Banana 3'
  }
  const models = () => (missingModel ? ['Nano Banana 3'] : ['Nano Banana 2 Lite', 'Nano Banana 2.1', 'Nano Banana 3']).map((name) => ({
    innerText: '🍌 ' + name, visible: true,
    classList: { contains: () => model === name },
    click() { clicks.push({ name, mode: 'native', at: now }); model = name; if (modelSave) later(900, () => { count = 'x2' }) }
  }))
  const radios = () => ['x1', 'x2', 'x3', 'x4'].map((name) => ({
    innerText: name, visible: true, isConnected: !disconnected,
    get disabled() { return now < enabledAt },
    getAttribute: (attr) => attr === 'aria-checked' ? String(count === name || (multipleChecked && name === 'x2')) : null,
    click() { if (name === 'x1') chooseCount('native') }
  }))
  const root = { get innerHTML() { return '<model>' + model + '</model><ratio>' + ratio + '</ratio><count>' + count + '</count>' } }
  const ctx = vm.createContext({
    Date: { now: () => now }, sleep, get jobCancelled() { return now >= cancelAt }, running: Number.isFinite(quotaAt),
    JobCancelled: class extends Error { constructor() { super('cancelled') } },
    checkAccountQuota: () => { if (now >= quotaAt) throw new Error('quota exhausted') },
    AGENT: { sub: () => now >= disappearAt ? null : root, models: () => hiddenDuplicate ? [{ innerText: 'Nano Banana 3', visible: false, classList: { contains: () => true } }, ...models()] : duplicateModel ? [...models(), models()[0]] : models(), radios: () => duplicateCount ? [...radios(), radios()[0]] : radios() },
    $$: () => [], visible: (el) => !!el && el.visible !== false,
    text: (el) => el?.innerText ?? '',
    currentRatio: () => ratio,
    setRatio: async (_get, target) => { clicks.push({ name: target, at: now }); ratio = target; if (ratioSave) later(900, () => { count = 'x2' }); return true },
    realClick: (el) => { if (el.innerText === 'x1') chooseCount('events'); else el.click() }
  })
  vm.runInContext(flowText + '\nconst { sameModel, labelText } = CartoonFlowText;\n' + code + '\nglobalThis.apply = setAgentImageDefaults;', ctx)
  return { apply: () => ctx.apply('Nano Banana 2 Lite', '9:16'), clicks }
}
test('sets x1 with native activation without touching a correct Lite model', async () => {
  const h = page(); const st = await h.apply(); assert.equal(st.count, 'x1'); assert.deepEqual(h.clicks.map(c => c.name), ['x1'])
})
test('falls back to mouse events when the control ignores native activation', async () => {
  const h = page({ countMode: 'ignore-native' }); await h.apply(); assert.deepEqual(h.clicks.map(c => c.mode), ['native', 'events'])
})
test('a delayed x2 reset is detected and retried without changing models', async () => {
  const h = page({ countMode: 'revert-once' }); const st = await h.apply(); assert.equal(st.count, 'x1'); assert.equal(h.clicks.length, 2); assert.ok(h.clicks.every(c => c.name === 'x1'))
})
test('a blocked count control stops after three attempts and reports x2', async () => {
  const h = page({ countMode: 'blocked' }); await assert.rejects(h.apply(), /x2/); assert.equal(h.clicks.length, 3); assert.ok(h.clicks.every(c => c.name === 'x1'))
})
test('model saving completes before the count is changed', async () => {
  const h = page({ model: 'Nano Banana 3', count: 'x1', modelSave: true }); const st = await h.apply(); assert.equal(st.model, '🍌 Nano Banana 2 Lite'); assert.equal(st.count, 'x1'); assert.deepEqual(h.clicks.map(c => c.name), ['Nano Banana 2 Lite', 'x1']); assert.ok(h.clicks[1].at - h.clicks[0].at >= 1200)
})
test('ratio saving completes before the count is changed', async () => {
  const h = page({ ratio: '16:9', count: 'x1', ratioSave: true }); const st = await h.apply(); assert.equal(st.ratio, '9:16'); assert.equal(st.count, 'x1'); assert.deepEqual(h.clicks.map(c => c.name), ['9:16', 'x1'])
})
test('correct defaults are left alone', async () => {
  const h = page({ count: 'x1' }); await h.apply(); assert.deepEqual(h.clicks, [])
})
test('a missing Lite option never falls back to Nano Banana 3', async () => {
  const h = page({ model: 'Nano Banana 3', missingModel: true }); await assert.rejects(h.apply(), /Nano Banana 2 Lite/); assert.deepEqual(h.clicks, [])
})
test('hidden selections cannot cause a correct Lite model to be reselected', async () => {
  const h = page({ count: 'x1', hiddenDuplicate: true }); await h.apply(); assert.deepEqual(h.clicks, [])
})
test('unexpected model changes fail the final check before generation', async () => {
  const h = page({ countMode: 'changes-model' }); await assert.rejects(h.apply(), /Nano Banana 3/); assert.deepEqual(h.clicks.map(c => c.name), ['x1'])
})
test('settling detects selected-state changes even when HTML length stays equal', async () => {
  let now = 0
  const old = '<x1 checked="true"></x1><x2 checked="false"></x2>'
  const next = '<x1 checked="false"></x1><x2 checked="true"></x2>'
  assert.equal(old.length, next.length)
  const root = { get innerHTML() { return now < 800 ? old : next } }
  const ctx = vm.createContext({ Date: { now: () => now }, sleep: async (ms) => { now += ms }, $$: () => [], text: () => 'x1 x2' })
  vm.runInContext(method('waitSettled') + '\nglobalThis.settle = waitSettled;', ctx)
  await ctx.settle(() => root)
  assert.ok(now >= 2000, 'quiet window starts again when the selected value changes')
})

test('ambiguous model targets are not clicked', async () => {
  const h = page({ model: 'Nano Banana 3', duplicateModel: true }); await assert.rejects(h.apply(), /ไม่พบตัวเลือก/); assert.deepEqual(h.clicks, [])
})
test('ambiguous output controls are not clicked', async () => {
  const h = page({ duplicateCount: true }); await assert.rejects(h.apply(), /ไม่พบตัวเลือก/); assert.deepEqual(h.clicks, [])
})
test('multiple checked output values cannot pass as x1', async () => {
  const h = page({ count: 'x1', multipleChecked: true }); await assert.rejects(h.apply()); assert.ok(h.clicks.every(c => c.name === 'x1'))
})
test('a panel disappearing mid-change stops before other controls are touched', async () => {
  const h = page({ disappearAt: 1800 }); await assert.rejects(h.apply(), /ปิดไปเอง/); assert.deepEqual(h.clicks.map(c => c.name), ['x1'])
})
test('strict settling stops on a panel that never becomes stable', async () => {
  let now = 0
  const root = { get innerHTML() { return 'change-' + now } }
  const ctx = vm.createContext({ Date: { now: () => now }, sleep: async (ms) => { now += ms }, $$: () => [], text: () => '' })
  vm.runInContext(method('waitSettled') + '\nglobalThis.settle = waitSettled;', ctx)
  await assert.rejects(ctx.settle(() => root, { requireStable: true, timeout: 3000 }), /ยังเปลี่ยนค่า/)
})

test('waits until x1 is enabled before clicking a fresh control', async () => {
  const h = page({ enabledAt: 2400 }); const st = await h.apply(); assert.equal(st.count, 'x1'); assert.equal(h.clicks.length, 1); assert.ok(h.clicks[0].at >= 2400)
})
test('a permanently disabled x1 is never forced with synthetic events', async () => {
  const h = page({ enabledAt: Infinity }); await assert.rejects(h.apply(), /พร้อมกด/); assert.deepEqual(h.clicks, [])
})
test('a detached x1 is not clicked', async () => {
  const h = page({ disconnected: true }); await assert.rejects(h.apply(), /พร้อมกด/); assert.deepEqual(h.clicks, [])
})

if (driver.includes('if (jobCancelled) throw new JobCancelled()')) {
  test('cancellation during a wait is preserved and prevents clicks', async () => {
    const h = page({ enabledAt: 3000, cancelAt: 2000 }); await assert.rejects(h.apply(), /cancelled/); assert.deepEqual(h.clicks, [])
  })
  test('quota errors during a wait are not swallowed as a button timeout', async () => {
    const h = page({ enabledAt: 3000, quotaAt: 2000 }); await assert.rejects(h.apply(), /quota exhausted/); assert.deepEqual(h.clicks, [])
  })
}
