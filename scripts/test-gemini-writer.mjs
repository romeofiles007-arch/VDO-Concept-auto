// ใช้ bridge แยกพอร์ตและโฟลเดอร์ชั่วคราว ไม่แตะคิวจริงหรือบัญชี Google
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { ROOT } from '../pipeline/lib/config.mjs'
import { generateText, textModel } from '../bridge/gemini-text.js'
import { writerOf } from '../extension/writer.js'

test('ค่าเดิมและค่าที่ไม่รองรับยังใช้ ChatGPT', () => {
  for (const id of [undefined, 'other', '__proto__']) assert.equal(writerOf(id).agent, 'chatgpt')
  assert.equal(writerOf('gemini-web').agent, 'gemini')
  assert.equal(writerOf('gemini').agent, 'gemini-api')
})

test('จำผู้เขียนและส่งหัวข้อกับบทผ่านคิว Gemini เว็บ', { timeout: 20000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cartoon-writer-'))
  const children = []
  t.after(async () => {
    for (const proc of children) {
      if (proc.exitCode === null && proc.signalCode === null) {
        const done = once(proc, 'exit')
        proc.kill()
        await done
      }
    }
    if (dirname(dir) === resolve(tmpdir())) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const files = ['package.json', 'config/project.config.json', 'pipeline/lib/edge_voices.json', 'extension/manifest.json', 'extension/VDO Concept.txt']
  for (const folder of ['bridge', 'pipeline', 'pipeline/lib', 'extension']) {
    for (const file of readdirSync(join(ROOT, folder))) if (/\.m?js$/.test(file)) files.push(join(folder, file))
  }
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    copyFileSync(join(ROOT, file), join(dir, file))
  }
  mkdirSync(join(dir, 'projects'))
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const token = randomUUID()
  const run = (...args) => {
    const proc = spawn(process.execPath, args, {
      cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, BRIDGE_PORT: String(port), BRIDGE_TOKEN: token, GEMINI_API_KEY: '' },
    })
    children.push(proc)
    return proc
  }
  const call = async (path, body) => {
    const res = await fetch('http://127.0.0.1:' + port + path, {
      headers: { 'x-bridge-token': token, 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000),
    })
    const data = await res.json()
    assert.ok(res.ok, JSON.stringify(data.error))
    return data
  }
  const server = run('bridge/server.js')
  await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(() => { throw new Error('bridge exited') })])
  const settings = '/api/clip-settings'
  await call(settings, { writer: 'gemini-web' })
  await call(settings, { writer: 'other', minutes: 1 })
  assert.equal((await call(settings)).writer, 'gemini-web')
  const version = JSON.parse(readFileSync(join(dir, 'extension/manifest.json'))).version
  const next = agent => call('/job?agent=' + agent + '&v=' + version)
  const auto = run('pipeline/autopilot.mjs', '--auto-topic')
  const finished = once(auto, 'exit')
  const topic = await next('gemini')
  assert.equal(topic.payload.newChat, true)
  assert.match(topic.payload.label, /คิดหัวข้อ/)
  await call('/result', { id: topic.id, text: '| 1 | เรื่องทดสอบ | 9 | 9 | 8 | 86 | น่าสนใจ |' })
  const script = await next('gemini')
  assert.match(script.payload.prompt, /เรื่องทดสอบ/)
  assert.match(script.payload.label, /เขียนบท/)
  // หยุดที่งานเขียนบทเพื่อไม่เริ่มสร้างเสียงและภาพ
  await call('/error', { id: script.id, message: 'Gemini ยังไม่ได้ลงชื่อเข้าใช้ (ทดสอบ)' })
  assert.equal((await finished)[0], 2)
  const last = JSON.parse(readFileSync(join(dir, 'projects/_autopilot_last.json')))
  const state = JSON.parse(readFileSync(join(dir, 'projects', last.slug, 'autopilot.json')))
  assert.equal(state.writer, 'gemini-web')
  assert.match(state.error, /ลงชื่อเข้าใช้/)
  const manual = await call('/api/topics', {})
  assert.equal((await next('gemini')).id, manual.id)
  await call('/result', { id: manual.id, text: '| 1 | ทดสอบเลือกหัวข้อเอง |' })
  assert.equal((await call('/api/topics?id=' + manual.id)).status, 'done')
  await call('/api/select', { n: 1 })
  const narration = await call('/api/script', { language: 'th' })
  assert.equal((await next('gemini')).id, narration.id)
  const text = 'วันนี้เราจะพาไปสำรวจโลกใต้ทะเลด้วยกัน'
  await call('/result', { id: narration.id, text })
  const saved = await call('/api/script?id=' + narration.id)
  assert.equal(saved.status, 'done')
  assert.equal(readFileSync(saved.file, 'utf8'), text)
  await call(settings, { writer: 'chatgpt' })
  const { id } = await call('/api/topics', {})
  assert.equal((await next('chatgpt')).id, id)
  await call('/error', { id, message: 'ChatGPT แจ้งว่าใช้เกินโควตา' })
  assert.equal((await next('gemini')).id, id)
  await call('/result', { id, text: '| 1 | งานที่สลับสำเร็จ |' })
  assert.equal((await call('/api/topics?id=' + id)).topics[0].title, 'งานที่สลับสำเร็จ')
  const normal = await call('/api/topics', {})
  assert.equal((await next('chatgpt')).id, normal.id)
  await call('/error', { id: normal.id, message: 'ChatGPT ตอบไม่สำเร็จ' })
  assert.equal((await call('/status?id=' + normal.id)).status, 'error')
  const fallback = run('pipeline/autopilot.mjs', '--auto-topic')
  const done = once(fallback, 'exit')
  const first = await next('chatgpt')
  await call('/error', { id: first.id, message: 'ChatGPT แจ้งว่าใช้เกินโควตา' })
  assert.equal((await next('gemini')).id, first.id)
  await call('/result', { id: first.id, text: '| 1 | ทดสอบโควตา | 9 | 9 | 8 | 86 | เลือก |' })
  const afterLimit = await next('gemini')
  assert.match(afterLimit.payload.prompt, /ทดสอบโควตา/)
  await call('/error', { id: afterLimit.id, message: 'หยุดก่อนสร้างเสียง' })
  assert.equal((await done)[0], 2)
  assert.equal((await call(settings)).writer, 'chatgpt')
  const api = await call(settings, { writer: 'gemini' })
  assert.equal(api.writerHasKey, false)
  const missing = await call('/api/topics', {})
  const failed = await call('/status?id=' + missing.id)
  assert.equal(failed.agent, 'gemini-api')
  assert.match(failed.error, /API key/)
})

test('Gemini API ใช้คีย์เฉพาะใน header แยกคำตอบจากความคิดและไม่ลองซ้ำเมื่อโควตาหมด', async () => {
  const models = ['gemini-2.5-flash', 'gemini-2.5-flash-tts', 'gemini-3-pro-preview']
    .map(name => ({ name: 'models/' + name, supportedGenerationMethods: ['generateContent'] }))
  assert.equal(textModel(models), 'gemini-2.5-flash')
  const key = 'test-only-secret'
  const calls = []
  const request = async (url, opts) => {
    calls.push(url)
    assert.equal(opts.headers['x-goog-api-key'], key)
    assert.ok(!url.includes(key))
    if (opts.method === 'GET') return Response.json({ models })
    assert.equal(JSON.parse(opts.body).contents[0].parts[0].text, 'เขียนบท')
    return Response.json({ candidates: [{ content: { parts: [{ thought: true, text: 'ซ่อน' }, { text: 'บทพากย์' }] }, finishReason: 'STOP' }] })
  }
  assert.equal((await generateText('เขียนบท', { key, request })).text, 'บทพากย์')
  assert.equal(calls.length, 2)
  let count = 0
  await assert.rejects(generateText('ทดสอบ', { key, model: 'gemini-2.5-flash', request: async () => {
    count++
    return Response.json({}, { status: 429 })
  } }), /เกินโควตา/)
  assert.equal(count, 1)
})
