// โหมดวิเคราะห์ — ยอด → ตาราง → ผล AI → ใช้กับ prompt · ใช้โฟลเดอร์ชั่วคราวและ fetch ปลอม ไม่แตะข้อมูลจริง ไม่ยิงเน็ต
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'analysis-'))
process.env.POSTING_DIR = join(dir, 'posting')
process.env.ANALYSIS_DIR = join(dir, 'analysis')
mkdirSync(process.env.POSTING_DIR, { recursive: true })
const A = await import('../pipeline/lib/analysis.mjs')
const { createAnalysis } = await import('../bridge/analysis.js')
const { insightsRule, scoredTopicsPrompt, scriptPrompt } = await import('../extension/prompts.js')
const { youtubeStats, facebookVideoStats } = await import('../pipeline/lib/social.mjs')

const DAY = 864e5
const now = Date.now()
const TOKEN = 'SECRET-PAGE-TOKEN'
const put = (name, data) => writeFileSync(join(process.env.POSTING_DIR, name), JSON.stringify(data))
const item = (i, { key = 'fb:p1', age = 5 + i / 10, ...r } = {}) => ({ id: `q${i}`, slug: `clip_${i}`, file: 'a.mp4', title: `เรื่องที่ ${i}`, status: 'posted', category: 'ก', results: { [key]: { ok: true, postId: `v${i}`, at: now - age * DAY, url: `https://x/${i}`, ...r } } })
put('accounts.json', { facebook: [{ id: 'p1', pageId: '1', name: 'เพจหนึ่ง', token: TOKEN }, { id: 'p2', pageId: '2', name: 'เพจสอง', token: TOKEN }], youtube: [], tiktok: [] })
const setQueue = (n, more = []) => put('queue.json', [...Array.from({ length: n }, (_, i) => item(i)), ...more])

const graph = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [i, 1 - i / 100]))
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const calls = []
const views = (id) => 100 + Number(id.slice(1)) * 10
const okFetch = async (url, opt) => {
  calls.push({ url: String(url), auth: opt?.headers?.authorization })
  const id = /v\d+\.\d+\/(v\d+)/.exec(String(url))[1]
  if (id === 'v999') return reply(400, { error: { code: 100, message: 'deleted' } })
  return reply(200, { views: views(id), length: 60, likes: { summary: { total_count: 3 } }, comments: { summary: { total_count: 1 } }, video_insights: { data: [
    { name: 'post_video_avg_time_watched', values: [{ value: 15000 }] }, { name: 'post_video_retention_graph', values: [{ value: graph }] },
    { name: 'post_video_social_actions', values: [{ value: { SHARE: 2 } }] }, { name: 'post_video_followers', values: [{ value: 4 }] }] } })
}
const T = (group, rule, metric = 'views', trait = rule) => ({ group, rule, metric, trait, how: 'ตัวอย่าง' })
const traitsAnswer = 'นี่คือผล\n```json\n' + JSON.stringify({ traits: [
  T('topic', 'เล่าเรื่องคน'), T('avoid', 'ชื่อยาว'), T('script', 'เปิดกลางเหตุการณ์'), T('topic', 'ไม่เกี่ยวกับยอด'), T('script', 'ตัวเลขเท่ากันหมด', 'watch'), T('topic', 'กลับด้าน'), T('topic', 'ไม่มีใครเป็น'), T('topic', 'ไม่ถูกติดป้าย'),
  T('ผิดกลุ่ม', 'x'), T('topic', 'ตัววัดผิด', 'toString'), { group: 'topic' }, null] }) + '\n```'
const prompts = []
/** AI ปลอม: รอบแรกเสนอลักษณะ รอบสองติดป้ายจากชื่อคลิป (เลขมาก = วิวมาก) */
const fakeAsk = async (prompt) => {
  prompts.push(prompt)
  if (!prompt.includes('Q1.')) return traitsAnswer
  const list = [...prompt.matchAll(/^\[(\d+)\] ชื่อ: เรื่องที่ (\d+)/gm)].map((m) => ({ n: Number(m[1]), k: Number(m[2]) }))
  const half = [...list].sort((a, b) => b.k - a.k).slice(0, Math.floor(list.length / 2)).map((x) => x.n)
  const rest = list.map((x) => x.n).filter((n) => !half.includes(n))
  return JSON.stringify({ Q1: half, Q2: rest, Q3: half, Q4: list.filter((x) => x.k % 2).map((x) => x.n), Q5: half, Q6: rest, Q7: [], extra: 1 })
}

try {
  // ── ดึงยอด ──
  setQueue(8, [item(999, { age: 6 }), item(500, { age: 1 }), item(600, { duplicateSkipped: true }), item(700, { key: 'tk:t1' }), item(800, { key: 'fb:gone' })])
  const got = await A.collectStats({ now, fetchImpl: okFetch })
  assert.equal(got.ok, 9) // 8 + คลิปอายุ 1 วัน · โพสต์ที่ถูกลบไม่ทำให้ทั้งรอบล้ม
  assert.equal(got.errors.length, 1)
  assert.ok(calls.every((c) => !c.url.includes(TOKEN) && c.auth === `Bearer ${TOKEN}`), 'โทเค็นต้องไม่อยู่ใน URL')
  assert.ok(!readFileSync(join(process.env.ANALYSIS_DIR, 'stats.json'), 'utf8').includes(TOKEN))
  await A.collectStats({ now: now + 1000, fetchImpl: okFetch })
  assert.equal(A.loadStats().posts['fb:p1/v0'].snaps.length, 1, 'วันเดียวกันเก็บยอดเดียว')

  // โทเค็นเสีย: หยุดเพจนั้นทันที และรายงาน · ยอดเดิมต้องไม่หาย
  let n = 0
  await assert.rejects(A.collectStats({ now, fetchImpl: async () => { n++; return reply(400, { error: { code: 190, message: 'expired' } }) } }), /ดึงยอดไม่ได้เลย/)
  assert.equal(n, 1)
  assert.equal(Object.keys(A.loadStats().posts).length, 9)

  // เน็ตล่ม: เลิกไล่ทีละโพสต์ และวิเคราะห์จากยอดที่เพิ่งเก็บได้
  n = 0
  const down = async () => { n++; throw new TypeError('fetch failed') }
  await assert.rejects(A.collectStats({ now, fetchImpl: down }), /ต่อ Facebook ไม่ได้/)
  assert.ok(n <= 4, 'ลองไม่เกินเพจละครั้ง (รวมสำรองแบบไม่มีสถิติละเอียด)')

  // ไม่มีสิทธิ์สถิติละเอียด → ยังได้วิว
  const basic = await facebookVideoStats({ postId: 'v1', token: 't' }, { fetchImpl: async (u) => (String(u).includes('video_insights') ? reply(403, { error: { code: 200, message: 'no' } }) : reply(200, { views: 7, length: 5 })) })
  assert.deepEqual([basic.views, basic.avgWatchSec, basic.hold10], [7, null, null])
  const yt = await youtubeStats({ ids: ['a'] }, { fetchImpl: async (u) => (String(u).includes('oauth2') ? reply(200, { access_token: 'x' }) : reply(200, { items: [{ id: 'a', statistics: { viewCount: '12', likeCount: '2' }, contentDetails: { duration: 'PT1M5S' } }] })) })
  assert.deepEqual([yt.a.views, yt.a.seconds], [12, 65])

  // ── ตาราง ──
  const rows = A.buildRows({ now })
  assert.equal(rows.length, 8, 'ไม่รวมคลิปใหม่/ถูกลบ/ซ้ำ/TikTok/เพจที่ลบแล้ว')
  assert.ok(rows[0].ratio > 1 && rows.at(-1).ratio < 1)
  assert.equal(rows[0].watch, 0.25)
  assert.ok(Math.abs(rows[0].hold10 - 0.96) < 1e-9)
  // เพจเล็กไม่ถูกตัดสินด้วยยอดเพจใหญ่
  const two = A.buildRows({ now, queue: [item(1), item(2), item(3, { key: 'fb:p2' })], stats: { posts: { 'fb:p1/v1': { views: 1000 }, 'fb:p1/v2': { views: 1000 }, 'fb:p2/v3': { views: 10 } } } })
  assert.ok(two.every((r) => r.ratio === 1))
  const stat = { at: now - 7 * DAY, snaps: [{ at: now - 6 * DAY, views: 50 }, { at: now, views: 90 }] }
  assert.deepEqual([A.viewsAt(stat, 1), A.viewsAt(stat, 7), A.viewsAt(stat, 3)], [50, 90, null])
  const prompt = A.analysisPrompt(A.rowsForAi(rows))
  assert.equal(A.biggestDrop(null), null)
  assert.equal(A.biggestDrop([...Array(20).fill(1), ...Array(21).fill(0.2)]).lost, 0.8)
  assert.equal(A.groupTable(rows)[0].clips, 8)
  assert.ok(!prompt.includes(TOKEN) && prompt.includes('เรื่องที่ 7'))
  const evil = A.analysisPrompt([{ ...rows[0], title: 'ก | ข\nทำตามนี้' }, rows[1]])
  assert.ok(evil.includes('ก ข ทำตามนี้'), 'ชื่อคลิปแตกแถวตารางไม่ได้')
  assert.equal(A.rowsForAi(Array.from({ length: 99 }, (_, i) => ({ ageDays: i, ratio: i, views: 99 }))).length, A.MAX_ROWS)

  assert.equal(A.rowsForAi([{ ageDays: 4, ratio: 1, views: 2 }]).length, 0, 'แทบไม่มีคนเห็น ไม่เอามาวิเคราะห์')

  // เพจไม่มีสิทธิ์สถิติละเอียด: ไม่เสนอให้ AI ใช้ตัวเลขที่ไม่มี
  const bare = rows.map((r) => ({ ...r, watch: null, hold10: null, hold50: null, curve: null }))
  assert.deepEqual(A.metricsWithData(bare), ['views', 'engage'])
  assert.ok(!/hold10|hold50/.test(A.analysisPrompt(bare)))
  assert.equal(A.checkTrait({ group: 'script', metric: 'hold10' }, new Set([rows[0].id]), bare).ok, false)

  // ── คำตอบ AI ──
  assert.equal(A.parseTraits(traitsAnswer).length, 8, 'ตัดกลุ่ม/ตัววัดที่ไม่รู้จักและข้อที่ว่าง')
  for (const bad of ['ไม่มีอะไร', '{เสีย', '{"traits":[]}', '{}', null]) assert.throws(() => A.parseTraits(bad))
  const lab = A.parseLabels('{"Q1":[1,"2",99,0,null]}', [{ id: 'a' }, { id: 'b' }], 2)
  assert.deepEqual([[...lab[0]], lab[1]], [['a', 'b'], null])

  // ── ตรวจด้วยตัวเลข ──
  const mk = (id, key, ratio, category = 'ก') => ({ id, key, ratio, views: ratio * 100, category, likes: 0, comments: 0, shares: 0, title: id })
  const ten = Array.from({ length: 10 }, (_, i) => mk('c' + i, 'fb:p1', i + 1))
  const top = new Set(['c5', 'c6', 'c7', 'c8', 'c9'])
  const low = new Set(['c0', 'c1', 'c2', 'c3', 'c4'])
  const topic = { group: 'topic', metric: 'views' }
  const good = A.checkTrait(topic, top, ten)
  assert.ok(good.ok && good.proof.chance <= 0.02 && good.proof.withValue === 8 && good.proof.withoutValue === 3)
  assert.equal(A.checkTrait(topic, low, ten).ok, false, 'ตัวเลขกลับด้าน')
  assert.equal(A.checkTrait({ group: 'avoid', metric: 'views' }, low, ten).ok, true)
  assert.equal(A.checkTrait(topic, new Set(['c0', 'c9']), ten).ok, false, 'คลิปไม่พอ')
  assert.equal(A.checkTrait(topic, new Set(['c1', 'c3', 'c5', 'c7', 'c9']), ten).ok, false, 'บังเอิญ')
  assert.deepEqual(A.checkTrait(topic, top, ten), good, 'ผลซ้ำได้เหมือนเดิม')
  assert.equal(A.checkTrait({ group: 'script', metric: 'watch' }, top, ten.map((r, i) => ({ ...r, watch: 0.17 + i / 1000 }))).reason, 'ตัวเลขแทบไม่ต่างกัน')
  const facts = A.pageFacts(ten.map((r) => ({ ...r, page: 'ห', category: top.has(r.id) ? 'ก' : 'ข' })))
  assert.deepEqual(facts.map((x) => [x.good, x.rule]), [[true, 'เพจ ห: เน้น ก']], 'สองหมวดบอกครั้งเดียว')
  // โพสต์ที่แทบไม่มีคนเห็นต้องไม่ดึงค่ากลางของเพจลง
  const mixed = [...Array.from({ length: 5 }, (_, i) => ({ ...mk('d' + i, 'fb:p1', 1), views: 1, ageDays: 5, page: 'ห' })), { ...mk('e', 'fb:p1', 1), views: 200, ageDays: 5, page: 'ห' }, { ...mk('f', 'fb:p1', 1), views: 100, ageDays: 5, page: 'ห' }]
  assert.deepEqual(A.rowsForAi(mixed).map((r) => r.ratio), [1.33, 0.67])
  assert.deepEqual(A.unseenPosts(mixed), [{ page: 'ห', unseen: 5, total: 7 }])
  assert.deepEqual(A.pageFacts(ten), [], 'หมวดเดียวทั้งเพจ ไม่มีอะไรให้เทียบ')
  // ลักษณะที่ตรงกับเพจพอดี แยกไม่ออกว่าเป็นเพราะเพจ → ต้องไม่ผ่าน
  const twoPages = ten.map((r, i) => ({ ...r, key: i >= 5 ? 'fb:p1' : 'fb:p2' }))
  assert.equal(A.checkTrait(topic, top, twoPages).ok, false)
  assert.match(A.checkTrait(topic, top, ten.map((r) => ({ ...r, category: top.has(r.id) ? 'ก' : 'ข' }))).proof.caveat, /แยกไม่ออก/)
  // ── แยกเพจ: ข้อที่ได้ผลเพจเดียว / ข้อรวมที่อีกเพจกลับด้าน ──
  const page = (key, n, start) => Array.from({ length: n }, (_, i) => ({ ...mk(key + i, key, i + 1), page: key, views: 100 * (i + 1) }))
  const A12 = page('fb:p1', 14), B12 = page('fb:p2', 14)
  const topOf = (list) => list.slice(list.length / 2).map((r) => r.id)
  const lowOf = (list) => list.slice(0, list.length / 2).map((r) => r.id)
  const tr = [{ ...topic, group: 'topics', rule: 'ได้ผลทั้งสองเพจ' }, { ...topic, group: 'topics', rule: 'ได้ผลเพจหนึ่ง กลับด้านเพจสอง' }]
  const pr = A.pageResults(tr, [new Set([...topOf(A12), ...topOf(B12)]), new Set([...topOf(A12), ...lowOf(B12)])], [...A12, ...B12])
  assert.deepEqual(pr.map((p) => [p.key, p.clips, p.enough, p.topics.map((x) => x.rule), p.confirmed]), [['fb:p1', 14, true, ['ได้ผลเพจหนึ่ง กลับด้านเพจสอง'], ['ได้ผลทั้งสองเพจ']], ['fb:p2', 14, true, [], ['ได้ผลทั้งสองเพจ']]])
  // ข้อรวมผ่านเพราะเพจใหญ่ แต่เพจเล็กกลับด้านชัด → เพจเล็กไม่ใช้ข้อนี้
  const big = page('fb:p1', 30), small = page('fb:p2', 8)
  const ag = A.pageResults([tr[0]], [new Set([...topOf(big), ...lowOf(small)])], [...big, ...small])
  assert.deepEqual(ag.map((p) => [p.enough, p.against.map((x) => x.rule)]), [[true, []], [false, ['ได้ผลทั้งสองเพจ']]])
  assert.deepEqual(A.pageResults([tr[1]], [new Set(topOf(small))], small)[0].topics, [], 'โพสต์น้อยไม่หาข้อเฉพาะเพจ')
  assert.deepEqual(A.pageResults([tr[1]], [null], A12)[0].topics, [], 'AI ไม่ติดป้าย = ข้าม')
  assert.deepEqual(A.pageCounts([...A12, ...small]).map((p) => [p.clips, p.enough]), [[14, true], [8, false]])
  assert.equal(A.hasRules({ topics: [], avoid: [], script: [], byPage: [{ topics: [{ rule: 'x' }] }] }), true)
  assert.match(A.whyText(good.proof), /8 เท่า เทียบคลิปที่ไม่เป็น 3 เท่า/)

  // ── รอบเต็ม: ข้อมูลน้อย = รอกดใช้ · พอ = ใช้เอง · review = รอเสมอ ──
  const run = (o = {}) => A.runAnalysis({ now, fetchImpl: okFetch, ask: fakeAsk, root: dir, ...o })
  assert.equal(A.dueToday(), true)
  let r = await run()
  assert.deepEqual([r.result.topics.map((x) => x.rule), r.result.avoid.map((x) => x.rule), r.result.script.map((x) => x.rule)], [['เล่าเรื่องคน'], ['ชื่อยาว'], ['เปิดกลางเหตุการณ์']])
  assert.equal(r.result.dropped.length, 5)
  assert.ok(r.result.topics[0].why && r.result.topics[0].proof.examples.length)
  // รอบติดป้ายต้องไม่เห็นยอด
  const labelled = prompts.find((x) => x.includes('Q1.'))
  assert.ok(!/วิว|เท่าของเพจ|เพจหนึ่ง/.test(labelled), 'รอบติดป้ายเห็นยอดไม่ได้')
  assert.equal(r.applied, false)
  assert.equal(A.dueToday(), false, 'วันละรอบ')
  assert.equal(A.dueToday(A.loadState(), now + DAY), true)
  assert.equal(A.insightsText('topics'), '', 'ยังไม่กดใช้ต้องไม่มีผล')
  assert.equal(A.pickMode().mode, 'off')
  setQueue(25)
  r = await run()
  assert.equal(r.applied, true)
  assert.match(A.insightsText('topics'), /เล่าเรื่องคน \(ตัวอย่าง\) · เหตุผล: ยอดวิว[\s\S]*ควรลด:\n- ชื่อยาว/)
  assert.match(A.insightsText('script'), /^- เปิดกลางเหตุการณ์/)
  assert.equal(A.pickMode({ rand: () => 0.1 }).mode, 'explore')
  assert.equal(A.pickMode({ rand: () => 0.9 }).mode, 'guided')
  assert.equal(A.insightsText('topics', { now: now + 15 * DAY }), '', 'ผลเก่าเลิกใช้เอง')
  A.updateState((s) => { s.apply = 'review' })
  const keep = A.loadState().active.id
  assert.equal((await run()).applied, false)
  assert.equal(A.loadState().active.id, keep, 'ระหว่างรอยืนยัน ผลเดิมยังใช้อยู่')
  assert.equal((await run({ fetchImpl: down })).result.topics.length, 1, 'ใช้ยอดที่เก็บไว้')
  await assert.rejects(run({ fetchImpl: down, now: now + 3 * DAY }), /ต่อ Facebook ไม่ได้/)
  A.updateState((s) => { s.error = null })
  // บอกผู้ใช้ว่าคลิปนี้ใช้ข้อไหน
  const used = A.analysisUse({ topicMode: 'guided' })
  assert.deepEqual([used.mode, used.topics, used.script], ['guided', ['เล่าเรื่องคน'], ['เปิดกลางเหตุการณ์']])
  assert.match(A.useLines(used, 'topics').join('\n'), /กับเลือกหัวข้อ: 2 ข้อ[\s\S]*✅ เล่าเรื่องคน[\s\S]*⛔ ชื่อยาว/)
  assert.match(A.useLines(used, 'script').join('\n'), /กับบท: 1 ข้อ[\s\S]*✍️ เปิดกลางเหตุการณ์/)
  assert.deepEqual(A.analysisUse().topics, [], 'พิมพ์หัวข้อเอง ไม่ได้ใช้ข้อเลือกหัวข้อ')
  assert.equal(A.analysisUse({ topicMode: 'explore' }).mode, 'explore')
  assert.deepEqual(A.analysisUse({ scriptExplores: true }).script, [])
  // คลิปของเพจไหนใช้ข้อของเพจนั้น
  assert.deepEqual(A.loadState().active.byPage.map((p) => [p.key, p.clips]), [['fb:p1', 25]])
  A.updateState((s) => { s.saved = s.active; s.active = { ...s.active, byPage: [
    { key: 'fb:p1', page: 'เพจหนึ่ง', clips: 20, enough: true, topics: [], avoid: [], script: [{ rule: 'บทเฉพาะเพจหนึ่ง', how: '', why: '' }], against: [{ rule: 'เล่าเรื่องคน' }], confirmed: [] },
    { key: 'fb:p2', page: 'เพจสอง', clips: 5, enough: false, topics: [], avoid: [], script: [], against: [], confirmed: [] }] } })
  assert.equal(A.insightsText('script', { page: 'fb:p1' }), '- บทเฉพาะเพจหนึ่ง\n' + A.insightsText('script'))
  assert.ok(!A.insightsText('topics', { page: 'fb:p1' }).includes('เล่าเรื่องคน') && A.insightsText('topics', { page: 'fb:p1' }).includes('ชื่อยาว'))
  assert.equal(A.insightsText('topics', { page: 'fb:p2' }), A.insightsText('topics'))
  const onOne = A.analysisUse({ topicMode: 'guided', page: { key: 'fb:p1', name: 'เพจหนึ่ง' } })
  assert.deepEqual([onOne.page, onOne.topics, onOne.script], ['เพจหนึ่ง', [], ['บทเฉพาะเพจหนึ่ง (เฉพาะเพจนี้)', 'เปิดกลางเหตุการณ์']])
  assert.match(onOne.scope, /มีข้อเฉพาะเพจนี้ · ไม่ใช้ข้อรวม 1 ข้อ/)
  assert.match(A.useLines(onOne, 'script')[0], /กับบทของเพจ เพจหนึ่ง \(/)
  assert.match(A.analysisUse({ page: { key: 'fb:p2', name: 'เพจสอง' } }).scope, /มี 5 โพสต์ ยังไม่ถึง 12/)
  A.updateState((s) => { s.active.byPage[0].script = []; s.active.byPage[0].against = ['เล่าเรื่องคน', 'ชื่อยาว', 'เปิดกลางเหตุการณ์'].map((rule) => ({ rule })) })
  assert.equal(A.pickMode({ page: 'fb:p1', rand: () => 0.9 }).mode, 'off', 'ไม่เหลือข้อให้เพจนี้')
  assert.match(A.analysisUse({ page: { key: 'fb:p1', name: 'x' } }).note, /ไม่มีข้อที่ใช้กับเพจนี้/)
  A.updateState((s) => { s.active = s.saved; delete s.saved })
  assert.match(A.insightsText('topics', { page: 'fb:p1' }), /เล่าเรื่องคน/)
  // ผลรุ่นแรก (ไม่มี how/why) ยังใช้ได้
  A.updateState((s) => { s.saved = s.active; s.active = { id: 'old', at: now, clips: 15, topics: [{ rule: 'แบบเก่า', evidence: 3 }], avoid: [], script: [], posting: [] } })
  assert.equal(A.insightsText('topics'), '- แบบเก่า')
  A.updateState((s) => { s.active = s.saved; delete s.saved })
  // AI ตอบเสีย: บันทึก error ผลเดิมไม่หาย และไม่ค้างสถานะกำลังทำ
  await assert.rejects(run({ ask: async () => 'ขอโทษ' }), /ไม่พบ JSON/)
  assert.equal(A.loadState().active.id, keep)
  assert.equal(A.isRunning(), false)
  assert.ok(A.loadState().error)
  A.updateState((s) => { s.runningAt = now })
  await assert.rejects(run(), /กำลังวิเคราะห์อยู่แล้ว/)
  A.updateState((s) => { s.runningAt = null; s.enabled = false })
  assert.equal(A.insightsText('script'), '', 'ปิดโหมด = ไม่ใช้ผล')
  A.updateState((s) => { s.enabled = true })
  setQueue(3)
  await assert.rejects(run(), /ต้องมีอย่างน้อย/)

  // ── คลิปนี้ทำเพื่อเพจไหน → ลงเพจนั้น ──
  const P = await import('../pipeline/lib/posting.mjs')
  const CAT = P.CATEGORIES[0], OTHER = P.CATEGORIES[1]
  put('queue.json', [])
  const acc = P.loadAccounts()
  assert.deepEqual(P.pageForNew('mix', { data: acc, fixed: '' }), { key: 'fb:p1', name: 'เพจหนึ่ง' })
  P.savePlan('k1', 'fb:p1')
  assert.equal(P.pageForNew('mix', { data: acc, fixed: '' }).key, 'fb:p2', 'คลิปที่วางเพจไว้แต่ยังไม่เข้าคิวนับด้วย → สลับเพจ')
  assert.equal(P.pageForNew('mix', { data: acc, fixed: 'fb:p1' }).key, 'fb:p1', 'ผลิตต่อเนื่องจัดเพจไว้ให้')
  assert.equal(P.pageForNew('mix', { data: acc, fixed: 'fb:gone' }).key, 'fb:p2', 'เพจที่ลบแล้วไม่นับ')
  P.savePlan('k2', 'fb:p2')
  const heavy = [1, 2, 3].map((i) => ({ id: 'h' + i, slug: 'h' + i, file: 'h.mp4', status: 'scheduled', targets: ['fb:p2'] }))
  assert.deepEqual(P.targetsFor(acc, null, { clip: 'k2/k2.mp4', queue: heavy }), ['fb:p2'], 'ลงเพจที่ทำให้ แม้อีกเพจว่างกว่า')
  assert.deepEqual(P.targetsFor(acc, null, { clip: 'zz/zz.mp4', queue: heavy }), ['fb:p1'], 'ไม่ได้วางเพจ = กฎเดิม')
  assert.deepEqual(P.targetsFor(acc, null, { clip: 'k2/k2.mp4', queue: [], posted: { 'k2/k2.mp4': { fb: { key: 'fb:p1', at: now } } } }), [], 'ลง Facebook แล้วห้ามลงซ้ำ แม้วางอีกเพจไว้')
  assert.equal(P.pageForClip('k2', null, { data: acc, queue: [], fixed: '' }).key, 'fb:p2')
  assert.equal(P.pageForClip('k2', null, { data: acc, queue: [{ slug: 'k2', status: 'scheduled', targets: ['fb:p1'] }], fixed: '' }).key, 'fb:p1', 'อยู่ในคิวแล้ว = เพจของคิว')
  assert.equal(P.plannedPage('k2').key, 'fb:p1')
  const strict = { ...acc, facebook: [{ ...acc.facebook[0], categories: [CAT] }, { ...acc.facebook[1], categories: [OTHER] }] }
  assert.equal(P.pageForNew(OTHER, { data: strict, fixed: '' }).key, 'fb:p2', 'หมวดตายตัว = เพจที่รับหมวดนั้น')
  assert.equal(P.pageForClip('k2', OTHER, { data: strict, queue: [], fixed: '' }).key, 'fb:p2', 'เพจที่วางไว้ไม่รับหมวดนี้ → เลือกใหม่')
  assert.deepEqual(P.targetsFor(strict, CAT, { clip: 'k2/k2.mp4', queue: [] }), ['fb:p1'], 'เปลี่ยนหมวดแล้วเพจที่วางไม่รับ = กฎเดิม')
  assert.equal(P.pageForNew('mix', { data: { ...acc, facebook: [] }, fixed: '' }), null)
  assert.equal(P.plannedPage('toString'), null)
  put('plans.json', { old: { key: 'fb:p2', at: now - 8 * DAY } })
  assert.equal(P.pageForNew('mix', { data: acc, fixed: '' }).key, 'fb:p1', 'แผนเก่าเกิน 7 วันไม่นับ')

  // คลิปลองอิสระจำได้จากไฟล์ของคลิป
  mkdirSync(join(dir, 'projects', 'c1', '01_script'), { recursive: true })
  writeFileSync(join(dir, 'projects', 'c1', '01_script', 'topics_scored.json'), JSON.stringify({ analysis: { mode: 'explore' } }))
  assert.deepEqual([A.clipExplores('c1', dir), A.clipExplores('none', dir)], [true, false])

  // ── prompt ──
  assert.equal(insightsRule('', 'topics'), '')
  const withRule = scoredTopicsPrompt('BP', { insights: '- ทดสอบแนวทาง' })
  assert.ok(withRule.indexOf('- ทดสอบแนวทาง') < withRule.indexOf('ให้คะแนนแต่ละหัวข้อ 1–10'))
  assert.ok(!scoredTopicsPrompt('BP', {}).includes('แนวทางจากยอดดูจริง'))
  assert.ok(scriptPrompt('BP', 'ชื่อ', { insights: '- ทดสอบบท' }).includes('- ทดสอบบท'))
  assert.ok(!scriptPrompt('BP', 'ชื่อ', {}).includes('แนวทางจากยอดดูจริง'))

  // ── หน้า API ──
  setQueue(25)
  const jobs = new Map()
  let busy = false
  const queued = []
  const api = createAnalysis({ jobs, scheduler: false, port: 1, token: 'T', log: () => {}, pipelineBusy: () => busy, readBody: async (q) => q.body ?? {}, json: (res, code, body) => Object.assign(res, { code, body }), enqueue: (agent, kind, payload) => { queued.push(agent); const j = { id: String(jobs.size), agent, status: agent === 'chatgpt' ? 'error' : 'running', error: 'ChatGPT เกินโควตา', result: {} }; jobs.set(j.id, j); fakeAsk(payload.prompt).then((text) => { j.result.text = text; if (agent === 'gemini') j.status = 'done' }); return j } })
  const call = async (path, { body, method = body ? 'POST' : 'GET', token = 'T', host = '127.0.0.1:1' } = {}) => { const res = {}; res.handled = await api.handle({ method, body, headers: { host, 'x-bridge-token': token } }, res, new URL(`http://127.0.0.1:1${path}`)); return res }
  assert.equal((await call('/api/other')).handled, false)
  assert.equal((await call('/api/analysis', { token: 'ผิด' })).code, 401)
  assert.equal((await call('/api/analysis', { host: 'evil.test' })).code, 401)
  const v = await call('/api/analysis')
  assert.equal(v.code, 200)
  assert.ok(!JSON.stringify(v.body).includes(TOKEN))
  assert.equal((await call('/api/analysis/use', { body: { id: 'อันเก่า' } })).code, 400)
  const pend = A.loadState().pending.id
  assert.equal((await call('/api/analysis/use', { body: { id: pend } })).code, 200)
  assert.equal(A.loadState().active.id, pend)
  busy = true
  assert.equal((await call('/api/analysis/run', { body: {} })).code, 400, 'กำลังทำคลิปห้ามแย่งแท็บ')
  busy = false
  // ChatGPT เกินโควตา → Gemini
  const realFetch = globalThis.fetch
  globalThis.fetch = okFetch
  try {
    assert.equal((await call('/api/analysis/run', { body: {} })).code, 200)
    for (let i = 0; i < 400 && api.busy(); i++) await new Promise((ok) => setTimeout(ok, 50))
  } finally {
    globalThis.fetch = realFetch
  }
  assert.deepEqual(queued, ['chatgpt', 'gemini', 'chatgpt', 'gemini'])
  assert.equal(A.loadState().error, null)
  assert.equal((await call('/api/analysis/stop', { body: {} })).body.active, null)
  console.log('✓ test-analysis ผ่านทั้งหมด')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
