import { parseTopics } from '../extension/prompts.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const extension = file => readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8')
const common = extension('content-common.js')
const gemini = extension('content-gemini.js')

function mockResponse({ count = 5, staleStop = false, copy = false, detached = false, numbered = true, old = false, user = false, narration = null, narrationNodes = [] } = {}) {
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
    querySelector: () => narration
      ? { innerText: narration(now), querySelectorAll: () => [] }
      : { innerText: table.innerText, querySelectorAll: () => [table] },
    querySelectorAll: () => copy ? [button('Copy response')] : [],
  }
  const nodes = narrationNodes.map(({ text, excluded, visible = true }) => ({
    innerText: text,
    closest: () => excluded ? {} : null,
    getClientRects: () => visible ? [{}] : [],
  }))
  const context = vm.createContext({
    Date: { now: () => now },
    document: { querySelectorAll: selector => selector === 'table' ? [table] : selector.includes('message-content') ? nodes : staleStop ? [button('Stop response')] : [] },
    chrome: { runtime: { onMessage: { addListener() {} } } },
  })
  vm.runInContext(common, context)
  context.bridgeHelpers.waitFor = async (condition, { timeout, interval, label }) => {
    for (; now <= timeout; now += interval) if (condition()) return
    throw new Error('หมดเวลารอ ' + label)
  }
  vm.runInContext(gemini.replace(/\}\)\(\)\s*$/, 'globalThis.waitForGeminiResponse = waitForResponse\n})()'), context)
  return { wait: (expectTopics, expectNarration) => context.waitForGeminiResponse(() => detached ? [] : [response], expectTopics, new Set(old ? [table] : []), expectNarration ? '[[END_NARRATION_TEST]]' : ''), elapsed: () => now }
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

test('แผงข้างส่งตัวเลือกชนิดคำตอบไปทั้ง Gemini ที่เลือกเองและ Gemini ที่รับช่วงต่อ', async () => {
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
  const options = { expectTopicTable: true, expectNarration: true }
  await ctx.askWriter('หาหัวข้อ', options)
  await ctx.askChatGPT('หาหัวข้อ', undefined, options)
  assert.equal(jobs.length, 2)
  for (const job of jobs) {
    assert.equal(job.agent, 'gemini')
    assert.equal(job.payload.expectTopicTable, true)
    assert.equal(job.payload.expectNarration, true)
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

test('Gemini คืนบทพากย์เมื่อเจอบรรทัดปิดท้าย แม้ไม่มีปุ่มคัดลอกหรือปุ่มหยุดค้าง', async () => {
  const body = 'บทพากย์บรรทัดแรก\nบทพากย์บรรทัดสุดท้าย\n\nคำอ่าน:\nGemini = เจมิไน'
  for (const staleStop of [false, true]) {
    const page = mockResponse({ staleStop, narration: now => now < 28_000 ? 'บทพากย์บรรทัดแรก' : body + '\n[[END_NARRATION_TEST]]' })
    assert.equal(await page.wait(false, true), body)
    assert.equal(page.elapsed(), 32_000)
  }
})

test('Gemini ยังรอเมื่อมีบทบางส่วนกับปุ่มหยุด แต่ไม่มีบรรทัดปิดท้าย', async () => {
  const page = mockResponse({ staleStop: true, narration: () => 'บทพากย์ที่ยังเขียนไม่จบ' })
  await assert.rejects(page.wait(false, true), /Gemini เขียนบทพากย์จบ.*พบคำตอบ 1 ชุด.*ปุ่มหยุด ยังแสดง/)
})

test('Gemini รับบทที่ไม่มีบรรทัดปิดท้ายเมื่อเว็บแสดงว่าตอบจบ', async () => {
  const body = 'บทพากย์ที่เขียนเสร็จแล้ว'
  const page = mockResponse({ copy: true, narration: () => body })
  assert.equal(await page.wait(false, true), body)
  assert.equal(page.elapsed(), 4_000)
})

test('Gemini อ่านบทจากกล่องคำตอบนอก model-response แม้บรรทัดถูกยุบเป็นช่องว่าง', async () => {
  const page = mockResponse({ detached: true, narrationNodes: [
    { text: 'บทใหม่\u00a0[[END_NARRATION_TEST]]' },
    { text: 'ข้อความในคำถาม [[END_NARRATION_TEST]]', excluded: true },
    { text: 'ข้อความที่ซ่อน [[END_NARRATION_TEST]]', visible: false },
    { text: 'บทเก่า [[END_NARRATION_PREVIOUS]]' },
  ] })
  assert.equal(await page.wait(false, true), 'บทใหม่')
  assert.equal(page.elapsed(), 4000)
})

test('Gemini ไม่คืนบทเก่าหรือกล่องที่มีแต่เครื่องหมายจบบท', async () => {
  const page = mockResponse({ detached: true, narrationNodes: [
    { text: 'บทเก่า [[END_NARRATION_PREVIOUS]]' },
    { text: '[[END_NARRATION_TEST]]' },
  ] })
  await assert.rejects(page.wait(false, true), /Gemini เขียนบทพากย์จบ/)
})
