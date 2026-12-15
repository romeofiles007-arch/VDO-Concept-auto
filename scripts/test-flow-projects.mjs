// Regression: Flow may open Quick Flows before the Projects list is visible.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL("../extension/content-flow-agent.js", import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function method(name) {
  const match = new RegExp('^( *)(?:async )?function ' + name + '\\(', 'm').exec(source);
  assert.ok(match, name + ' exists');
  const end = source.indexOf('\n' + match[1] + '}', match.index);
  assert.ok(end > match.index);
  return source.slice(match.index, end + match[1].length + 2);
}
const code = method('projectsTab') + '\n' + method('openProject');
const readiness = /const (?:inside|looksIn) = ([^\n;]+)/.exec(source)?.[1];
assert.ok(readiness, 'readiness check exists');
function page({ label = 'grid_view Projects', legacy = false, selected = false, delay = 0, tabDelay = 0, hidden = false, inside = false, notFound = false, signIn = false } = {}) {
  const clicks = [];
  let ticks = 0;
  let switchedAt = null;
  const location = { pathname: inside ? '/project/existing' : notFound ? '/404' : '/', href: 'https://flow.google.com/' };
  const create = { innerText: 'New project', click() { clicks.push('create'); location.pathname = '/project/new'; } };
  const tab = { innerText: label, visible: !hidden, getAttribute: (name) => name === 'aria-selected' ? String(selected) : null,
    click() { clicks.push('projects'); selected = true; switchedAt = ticks; } };
  const back = { innerText: 'Back to projects', click() { clicks.push('back'); location.pathname = '/'; } };
  const ctx = vm.createContext({ location, console: { warn() {} },
    visible: (el) => !!el && el.visible !== false,
    text: (el) => el?.innerText ?? '',
    $$: () => signIn ? [{ innerText: 'Sign in' }] : location.pathname === '/404' ? [back] : ticks < tabDelay ? [] : [tab],
    SEL: {
      newProject: () => legacy || (selected && ticks >= (switchedAt ?? 0) + delay) ? create : null,
      editor: () => ({})
    },
    realClick: (el) => el.click(),
    inProject: () => /\/project\//.test(location.pathname),
    inProjectSubview: () => false,
    projectNotFound: () => location.pathname === '/404',
    sleep: async () => {},
    waitFor: async (read) => { for (let i = 0; i < 12; i++) { ticks++; const value = read(); if (value) return value; } throw new Error('test timeout'); }
  });
  vm.runInContext(code + '\nglobalThis.open = openProject;', ctx);
  return { open: ctx.open, clicks, location, ready: () => !!vm.runInContext(readiness, ctx) };
}
test('existing Projects page creates a project without switching tabs', async () => {
  const h = page({ legacy: true }); await h.open(); assert.deepEqual(h.clicks, ['create']);
});
for (const label of ['grid_view Projects', 'Projects', 'โปรเจ็กต์', 'โปรเจกต์', 'โครงการ']) {
  test('Quick Flows switches to ' + label + ' before creating', async () => {
    const h = page({ label }); await h.open(); assert.deepEqual(h.clicks, ['projects', 'create']);
    assert.equal(h.location.pathname, '/project/new');
  });
}
test('waits for a late Projects tab and a slow list, clicking the tab once', async () => {
  const h = page({ tabDelay: 3, delay: 5 }); await h.open(); assert.deepEqual(h.clicks, ['projects', 'create']);
});
test('already selected Projects tab waits for its list without toggling it', async () => {
  const h = page({ selected: true, delay: 5 }); await h.open(); assert.deepEqual(h.clicks, ['create']);
});
test('an existing project is reused without creating another', async () => {
  const h = page({ inside: true }); await h.open(); assert.deepEqual(h.clicks, []);
});
test('hidden Projects controls are ignored', async () => {
  const h = page({ hidden: true }); await assert.rejects(h.open()); assert.deepEqual(h.clicks, []);
});
test('Quick Flows is not clicked as the Projects tab', async () => {
  const h = page({ label: 'Quick Flows' }); await assert.rejects(h.open()); assert.deepEqual(h.clicks, []);
});
test('readiness recognizes Projects without a New project button', () => {
  const h = page(); assert.equal(h.ready(), true); assert.deepEqual(h.clicks, []);
});
test('unrelated landing controls do not imply readiness', () => {
  assert.equal(page({ label: 'Quick Flows' }).ready(), false);
});
if (source.includes('if (projectNotFound())')) {
  test('a missing project returns to Projects before creating', async () => {
    const h = page({ notFound: true }); await h.open(); assert.deepEqual(h.clicks, ['back', 'projects', 'create']);
  });
}
