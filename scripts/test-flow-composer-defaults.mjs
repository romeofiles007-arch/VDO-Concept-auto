import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
const src = readFileSync(new URL('../extension/content-flow-agent.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const flowText = readFileSync(new URL('../extension/flow-text.js', import.meta.url), 'utf8')
function method(name) {
  const m = new RegExp('^(?:async )?function ' + name + '\\(', 'm').exec(src)
  assert.ok(m, name)
  return src.slice(m.index, src.indexOf('\n}', m.index) + 2)
}
const code = ['waitFor', 'waitSettled', 'verifyFreeSettings'].map(method).join('\n')
function page({ model = 'Nano Banana 2 Lite', ratio = '9:16', image = true, count = 'x2', credits = 0, mode = 'normal', disabled = false, duplicate = false, multipleChecked = false, missingModel = false, closedAt = Infinity, disabledImage = false } = {}) {
  let now = 0, opened = false, reverted = false
  const s = { model, ratio, image, count, credits }
  const clicks = [], pending = []
  const later = (ms, fn) => pending.push({ at: now + ms, fn })
  const sleep = async ms => { now += ms; for (let i = pending.length - 1; i >= 0; i--) if (pending[i].at <= now) { const p = pending.splice(i, 1)[0]; p.fn() } }
  const node = (label, group, value) => ({ innerText: label, isConnected: true, disabled: group === 'count' ? disabled : disabledImage,
    getAttribute: attr => attr === 'aria-checked' ? String(s[group] === value || (multipleChecked && value === 'x2')) : null,
    click() { activate(this, 'native') }, group, value
  })
  const activate = (el, type) => {
    if (el.group === 'open') { opened = true; return }
    clicks.push([el.innerText, type, now])
    if (el.group === 'count') {
      if (mode === 'blocked' || (mode === 'ignore-native' && type === 'native')) return
      s.count = el.value
      if ((mode === 'revert-once' || mode === 'late-revert') && !reverted) { reverted = true; later(mode === 'late-revert' ? 1600 : 600, () => { s.count = 'x2' }) }
    } else s[el.group] = el.value
  }
  const radios = () => [node('Image', 'image', true), node('x1', 'count', 'x1'), node('x2', 'count', 'x2'), ...(duplicate ? [node('x1', 'count', 'x1')] : [])]
  const p = { isConnected: true, get innerText() { return 'Generating will use ' + s.credits + ' credits' }, get innerHTML() { return JSON.stringify(s) } }
  const modelBtn = () => ({ innerText: 'image ' + s.model, isConnected: true })
  const trigger = node('settings', 'open', true)
  const L = { modelFamily: ['model'], image: ['Image'], creditsPane: /Generating will use/, credits: /Generating will use\s*(\d+)\s*credits/ }
  const scope = { Date: { now: () => now }, sleep, L, jobCancelled: false, running: false,
    visible: el => !!el?.isConnected, text: el => el?.innerText ?? '',
    $$: (selector) => selector === '.cdk-overlay-pane' ? (opened && now < closedAt ? [p] : []) : selector === 'button[role="radio"]' ? radios() : [],
    SEL: { agentPanel: () => null, settingsTrigger: () => trigger },
    byAria: labels => labels === L.modelFamily ? [modelBtn()] : [],
    lastWordIs: (el, labels) => [labels].flat().includes(el?.innerText?.split(' ').pop()),
    setAgent: async () => {}, currentRatio: () => s.ratio,
    setRatio: async (_root, wanted) => { if (s.ratio !== wanted) { clicks.push(['ratio:' + wanted]); s.ratio = wanted; later(600, () => { s.count = 'x2' }) } return true },
    pickModelFromMenu: async (_button, wanted) => { if (missingModel) return false; clicks.push(['model:' + wanted]); s.model = wanted; s.ratio = '16:9'; later(600, () => { s.count = 'x2' }); return true },
    realClick: el => activate(el, 'events'), escapeMenus: () => { opened = false }
  }
  vm.createContext(scope); vm.runInContext(flowText + '\nconst { sameModel, labelText } = CartoonFlowText;\n' + code + '\nglobalThis.go = verifyFreeSettings;', scope)
  return { s, clicks, go: () => scope.go('Nano Banana 2 Lite', '9:16') }
}
test('composer uses native x1 activation and keeps an already correct Lite', async () => {
  const h = page(); assert.equal(await h.go(), 0); assert.deepEqual(h.clicks.map(c => c[0]), ['x1'])
})
test('composer falls back to pointer events without changing Lite', async () => {
  const h = page({ mode: 'ignore-native' }); assert.equal(await h.go(), 0); assert.deepEqual(h.clicks.map(c => c[1]), ['native', 'events'])
})
test('a delayed output reset is retried without model switching', async () => {
  const h = page({ mode: 'revert-once' }); assert.equal(await h.go(), 0); assert.equal(h.s.count, 'x1'); assert.ok(h.clicks.every(c => c[0] === 'x1'))
})
test('a blocked x1 cannot pass as verified free settings', async () => {
  const h = page({ mode: 'blocked' }); await assert.rejects(h.go()); assert.equal(h.clicks.length, 4)
})
test('a reset during the final credit-read delay fails before returning success', async () => {
  const h = page({ mode: 'late-revert' }); await assert.rejects(h.go(), /เปลี่ยนก่อนตรวจเครดิต/)
})
test('model changes finish before setting the ratio and output count', async () => {
  const h = page({ model: 'Nano Banana 3', ratio: '16:9', count: 'x1' }); assert.equal(await h.go(), 0); assert.deepEqual(h.clicks.map(c => c[0]), ['model:Nano Banana 2 Lite', 'ratio:9:16', 'x1']); assert.equal(h.s.model, 'Nano Banana 2 Lite')
})
test('a missing Lite model never falls back to Banana 3', async () => {
  const h = page({ model: 'Nano Banana 3', missingModel: true }); await assert.rejects(h.go(), /ไม่มีรุ่น Nano Banana 2 Lite/); assert.deepEqual(h.clicks, [])
})
for (const options of [{ disabled: true }, { duplicate: true }]) test('disabled or ambiguous x1 is not clicked: ' + JSON.stringify(options), async () => {
  const h = page(options); await assert.rejects(h.go()); assert.deepEqual(h.clicks, [])
})
test('multiple checked output values cannot pass', async () => {
  const h = page({ count: 'x1', multipleChecked: true }); await assert.rejects(h.go());
})
test('a disabled Image button is never forced', async () => {
  const h = page({ image: false, disabledImage: true }); await assert.rejects(h.go(), /Image.*ไม่พร้อม/); assert.deepEqual(h.clicks, [])
})
test('positive credits are returned for the existing zero-credit generation guard to reject', async () => {
  const h = page({ count: 'x1', credits: 20 }); assert.equal(await h.go(), 20); assert.deepEqual(h.clicks, [])
})
test('a panel closing during configuration stops the operation', async () => {
  const h = page({ closedAt: 1800 }); await assert.rejects(h.go(), /ปิดไปเอง/)
})

function menuPage({ labels = ['Nano Banana 3', 'Nano Banana 2 Lite'], disabled = false, disconnected = false, quota = false } = {}) {
  const clicks = [];
  const trigger = { isConnected: true, click() { clicks.push('open:native') } };
  const items = labels.map(label => ({ innerText: label, isConnected: !disconnected, disabled, click() { clicks.push(label + ':native') } }));
  const ctx = vm.createContext({ document: {}, sleep: async () => {}, closeStrayMenus: async () => {}, menuItems: () => items,
    realClick: el => clicks.push((el === trigger ? 'open' : el.innerText) + ':events'), escapeMenus: () => clicks.push('close'),
    waitFor: async fn => { if (quota) throw Object.assign(new Error('quota'), { code: 'quota' }); const v = fn(); if (!v) throw Object.assign(new Error('timeout'), { code: 'FLOW_WAIT_TIMEOUT' }); return v }
  });
  vm.runInContext(flowText + '\nconst { sameModel, labelText } = CartoonFlowText;\n' + method('pickModelFromMenu') + '\nglobalThis.go = pickModelFromMenu;', ctx);
  return { clicks, go: attempt => ctx.go(trigger, 'Nano Banana 2 Lite', attempt) };
}
test('model menu selects only exact Lite with native activation', async () => {
  const h = menuPage(); assert.equal(await h.go(1), true); assert.deepEqual(h.clicks, ['open:native', 'Nano Banana 2 Lite:native']);
});
test('model menu uses pointer events on a retry without selecting Banana 3', async () => {
  const h = menuPage(); assert.equal(await h.go(2), true); assert.deepEqual(h.clicks, ['open:events', 'Nano Banana 2 Lite:events']);
});
for (const options of [{ labels: ['Nano Banana 3'] }, { labels: ['Nano Banana 2 Lite', 'Nano Banana 2 Lite'] }, { disabled: true }, { disconnected: true }]) test('unsafe model-menu target is not selected: ' + JSON.stringify(options), async () => {
  const h = menuPage(options); assert.equal(await h.go(1), false); assert.deepEqual(h.clicks, ['open:native', 'close']);
});
test('model menu preserves quota or cancellation errors', async () => {
  const h = menuPage({ quota: true }); await assert.rejects(h.go(1), e => e.code === 'quota');
});

function ratioPage({ dropdown = false, disabled = false, disabledItem = false, duplicate = false, ambiguous = false, quota = false, missingRoot = false } = {}) {
  let now = 0, selected = '16:9', opened = false;
  const clicks = [];
  const node = (name, action, off = false) => ({ innerText: name, isConnected: true, disabled: off,
    getAttribute: key => key === 'aria-checked' ? String(ambiguous || selected === name) : key === 'aria-label' ? 'Aspect ratio: ' + selected : null,
    click() { clicks.push(name); action(); }
  });
  const root = {};
  const radios = () => dropdown ? [] : ['16:9', '9:16', ...(duplicate ? ['9:16'] : [])].map(name => node(name, () => { selected = name; }, disabled));
  const trigger = node('ratio menu', () => { opened = true; }, disabled);
  const scope = { document: {}, Date: { now: () => now }, sleep: async ms => { now += ms; }, jobCancelled: false, running: false,
    RATIO_RE: /(\d{1,2}:\d{1,2})/,
    text: el => el?.innerText ?? '', visible: el => !!el?.isConnected,
    $$: selector => selector === 'button[role="radio"]' ? radios() : selector === 'button.aspect-ratio-menu-trigger' && dropdown ? [trigger] : [],
    ratioMenuItems: () => opened ? ['16:9', '9:16'].map(name => node(name, () => { selected = name; opened = false; }, disabledItem)) : [],
    realClick: el => el.click(), escapeMenus: () => { opened = false; }
  };
  vm.createContext(scope);
  vm.runInContext(['waitFor', 'ratioTrigger', 'ratioRadio', 'currentRatio', 'setRatio'].map(method).join('\n') + '\nglobalThis.goRatio = setRatio; globalThis.readRatio = currentRatio;', scope);
  if (quota) scope.waitFor = async () => { throw Object.assign(new Error('quota'), { code: 'quota' }); };
  return { clicks, go: () => scope.goRatio(() => missingRoot ? null : root, '9:16'), read: () => scope.readRatio(root) };
}
for (const dropdown of [false, true]) test('ratio controls support ' + (dropdown ? 'dropdowns' : 'radios'), async () => {
  const h = ratioPage({ dropdown }); assert.equal(await h.go(), true); assert.equal(h.read(), '9:16');
});
for (const options of [{ disabled: true }, { dropdown: true, disabled: true }, { duplicate: true }, { missingRoot: true }]) test('unavailable ratio target is not clicked: ' + JSON.stringify(options), async () => {
  const h = ratioPage(options); assert.equal(await h.go(), false); assert.deepEqual(h.clicks, []);
});
test('a disabled ratio menu item is not forced with synthetic events', async () => {
  const h = ratioPage({ dropdown: true, disabledItem: true }); assert.equal(await h.go(), false); assert.deepEqual(h.clicks, ['ratio menu']);
});
test('multiple checked ratios are not read as a valid ratio', () => {
  assert.equal(ratioPage({ ambiguous: true }).read(), '');
});
test('ratio menu preserves quota and cancellation errors', async () => {
  const h = ratioPage({ dropdown: true, quota: true }); await assert.rejects(h.go(), e => e.code === 'quota');
});
