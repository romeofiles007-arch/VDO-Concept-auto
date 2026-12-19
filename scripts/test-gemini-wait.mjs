import { parseTopics } from '../extension/prompts.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const extension = file => readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8')
const common = extension('content-common.js')
const gemini = extension('content-gemini.js')

function mockResponse({ count = 5, staleStop = false, copy = false, detached = false, numbered = true, old = false, user = false } = {}) {
  let now = 0
  const rows = [['#', 'Video Title', 'Genre'], ...Array.from({ length: count }, (_, index) =>
    [String(index + 1), 'ชื่อหัวข้อที่ ' + (index + 1), 'ตลก'])]
  if (!numbered) for (const row of rows) row.shift()
  const table = {
    closest: () => user ? {} : null,
    innerText: rows.map(row => row.join('\t')).join('\n'),
    rows: rows.map(row => ({ cells: row.map(innerText => ({ innerText })) })),
  }
  const button = name => ({ offsetParent: {}, getAttribute: () => name })
  const response = {
    querySelector: () => ({ innerText: table.innerText, querySelectorAll: () => [table] }),
    querySelectorAll: () => copy ? [button('Copy response')] : [],
  }
  const context = vm.createContext({
    Date: { now: () => now },
    document: { querySelectorAll: selector => selector === 'table' ? [table] : staleStop ? [button('Stop response')] : [] },
    chrome: { runtime: { onMessage: { addListener() {} } } },
  })
  vm.runInContext(common, context)
  context.bridgeHelpers.waitFor = async (condition, { timeout, interval, label }) => {
    for (; now <= timeout; now += interval) if (condition()) return
    throw new Error('หมดเวลารอ ' + label)
  }
  vm.runInContext(gemini.replace(/\}\)\(\)\s*$/, 'globalThis.waitForGeminiResponse = waitForResponse\n})()'), context)
  return { wait: expectTopics => context.waitForGeminiResponse(() => detached ? [] : [response], expectTopics, new Set(old ? [table] : [])), elapsed: () => now }
}

test('Gemini ตาราง HTML ครบห้าแถวและไม่มีปุ่มคัดลอก → คืนหัวข้อเมื่อข้อความนิ่ง', async () => {
  const page = mockResponse()
  assert.match(await page.wait(true), /\| 5 \| ชื่อหัวข้อที่ 5 \| ตลก \|/)
  assert.equal(page.elapsed(), 15_000)
})

test('Gemini ตารางครบและปุ่มหยุดค้าง → ยังคืนหัวข้อได้', async () => {
  const page = mockResponse({ staleStop: true })
  assert.match(await page.wait(true), /\| 5 \|/)
  assert.equal(page.elapsed(), 15_000)
})

test('Gemini ตารางสี่แถวที่ยังไม่มีสัญญาณว่าตอบจบ → ไม่รับเป็นผลสำเร็จ', async () => {
  const page = mockResponse({ count: 4 })
  await assert.rejects(page.wait(true), /หมดเวลารอ Gemini ส่งตารางหัวข้อ.*5 แถว × 3 ช่อง/)
  assert.ok(page.elapsed() <= 301_000)
})

test('Gemini ใช้การตรวจคำตอบปกติกับงานอื่น', async () => {
  const page = mockResponse({ count: 1, copy: true })
  assert.match(await page.wait(false), /ชื่อหัวข้อที่ 1/)
  assert.equal(page.elapsed(), 4000)
})

test('แผงข้างส่งรูปแบบตารางไปทั้ง Gemini ที่เลือกเองและ Gemini ที่รับช่วงต่อ', async () => {
  const source = extension('sidepanel.js')
  const start = source.indexOf('async function askWriter(')
  const end = source.indexOf('async function askChatGPTNow(', start)
  const jobs = []
  const ctx = vm.createContext({
    AbortController, Date, chrome: { runtime: { sendMessage: async () => {} }, storage: { session: { set: async () => {} } } },
    selectedWriter: () => ({ agent: 'gemini' }), writerOf: () => ({ agent: 'gemini' }),
    askChatGPTNow: async () => { throw new Error('ChatGPT แจ้งว่าใช้เกินโควตา') },
    chatQuotaReached: () => true, stopRequested: false, stopIfRequested() {},
    writerRequest: null, fallbackActive: false, localApp: async () => ({}),
    applyAiInstructions: (prompt, notes) => prompt + ' ' + notes, aiNotes: { flush: async () => 'คำแนะนำจากลูกค้า' },
    api: async (_app, path, body) => {
      if (path === '/enqueue') { jobs.push(body); return { id: 'test' } }
      return { status: 'done', result: { text: 'ตาราง' } }
    },
    encodeURIComponent,
  })
  vm.runInContext(source.slice(start, end), ctx)
  const options = { expectTopicTable: true }
  await ctx.askWriter('หาหัวข้อ', options)
  await ctx.askChatGPT('หาหัวข้อ', undefined, options)
  assert.equal(jobs.length, 2)
  for (const job of jobs) {
    assert.equal(job.agent, 'gemini')
    assert.equal(job.payload.expectTopicTable, true)
    assert.match(job.payload.prompt, /คำแนะนำจากลูกค้า/)
  }
})

for (const numbered of [true, false]) {
  test('Gemini ตารางอยู่นอก model-response มีเลขลำดับ=' + numbered, async () => {
    const page = mockResponse({ detached: true, numbered })
    const topics = parseTopics(await page.wait(true))
    assert.equal(topics.length, 5)
    assert.deepEqual(topics[4], { n: 5, title: 'ชื่อหัวข้อที่ 5' })
    assert.equal(page.elapsed(), 15_000)
  })
}

test('Gemini ไม่หยิบตารางเก่าหรือตารางในคำถามมาใช้', async () => {
  for (const options of [{ old: true }, { user: true }]) {
    await assert.rejects(mockResponse({ detached: true, ...options }).wait(true), /หมดเวลารอ/)
  }
})
