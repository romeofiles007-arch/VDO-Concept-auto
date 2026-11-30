/**
 * โหมดวิเคราะห์บน bridge (ตรรกะอยู่ใน pipeline/lib/analysis.mjs)
 *   - เก็บยอดทุกวันเอง (API อย่างเดียว ไม่ใช้ Chrome) ให้มีตัวเลขย้อนหลังครบทุกวัน
 *   - ปุ่ม "วิเคราะห์ตอนนี้" ในแผงข้าง · รอบอัตโนมัติวันละครั้งอยู่ใน autopilot.mjs (ตอนเริ่มคลิปแรกของวัน)
 */
import {
  loadState, updateState, loadStats, collectStats, buildRows, guidedVsExplore, runAnalysis, activeInsights, isRunning, sameDay, hasRules, rowsForAi, groupTable, unseenPosts, pageCounts,
  MIN_AGE_DAYS, MIN_CLIPS, ENOUGH_CLIPS, EXPLORE_RATE, PAGE_CLIPS,
} from '../pipeline/lib/analysis.mjs'

const TICK_MS = 10 * 60_000
const ASK_TIMEOUT_MS = 10 * 60_000

export function createAnalysis({ jobs, enqueue, json, readBody, log, port, token, pipelineBusy = () => false, scheduler = true, halted = () => false, cancelJob = () => {} }) {
  let collecting = false
  let manual = false

  /** ถามผ่านแท็บใน extension · ChatGPT เกินโควตา → Gemini เว็บ */
  async function askAgent(agent, prompt) {
    const job = enqueue(agent, 'prompt', { prompt, newChat: true, label: 'วิเคราะห์ยอดเพจ' })
    const deadline = Date.now() + ASK_TIMEOUT_MS
    while (Date.now() < deadline) {
      const j = jobs.get(job.id)
      if (!j) throw new Error('งานวิเคราะห์หายไปจากคิว')
      if (j.status === 'done') return j.result?.text ?? ''
      if (j.status === 'error') throw new Error(j.error ?? 'งานวิเคราะห์ล้มเหลว')
      await new Promise((r) => setTimeout(r, 1500))
    }
    cancelJob(job.id, 'วิเคราะห์ยอดเพจไม่เสร็จภายใน 10 นาที')
    throw new Error('ไม่ได้คำตอบภายใน 10 นาที — เปิด Chrome โปรไฟล์ของโปรเจกต์นี้ไว้แล้วลองใหม่')
  }
  const ask = (prompt) => askAgent('chatgpt', prompt).catch((err) => {
    if (!/เกินโควตา/.test(err.message)) throw err
    log('วิเคราะห์: ChatGPT เกินโควตา — ถาม Gemini เว็บแทน')
    return askAgent('gemini', prompt)
  })

  const tabBusy = () => [...jobs.values()].some((j) => (j.agent === 'chatgpt' || j.agent === 'gemini') && (j.status === 'queued' || j.status === 'running'))

  async function tick() {
    if (halted() || collecting || !loadState().enabled || sameDay(loadStats().triedAt, Date.now())) return
    collecting = true
    try {
      const got = await collectStats()
      if (got.total) log(`วิเคราะห์: เก็บยอดประจำวัน ${got.ok}/${got.total} โพสต์`)
    } finally {
      collecting = false
    }
  }
  if (scheduler) {
    const run = () => tick().catch((err) => log(`วิเคราะห์: ${err.message}`))
    setTimeout(run, 60_000).unref()
    setInterval(run, TICK_MS).unref()
  }

  function view() {
    const state = loadState()
    const stats = loadStats()
    const all = buildRows({ stats })
    const rows = rowsForAi(all)
    const slim = ({ page, title, url, views, ratio, watch, hold10, ageDays }) => ({ page, title, url, views, ratio, watch, hold10, ageDays })
    return {
      enabled: state.enabled, apply: state.apply, active: state.active, pending: state.pending, error: state.error, lastAttemptAt: state.lastAttemptAt,
      pendingUsable: hasRules(state.pending), using: !!activeInsights(), running: isRunning(state),
      stats: { tracked: Object.keys(stats.posts).length, ready: rows.length, collectedAt: stats.collectedAt, errors: stats.errors },
      limits: { minAgeDays: MIN_AGE_DAYS, minClips: MIN_CLIPS, enough: ENOUGH_CLIPS, explore: EXPLORE_RATE, page: PAGE_CLIPS },
      compare: guidedVsExplore(rows), groups: groupTable(rows), unseen: unseenPosts(all), perPage: pageCounts(rows),
      best: rows.slice(0, 5).map(slim), worst: rows.length > 5 ? rows.slice(-Math.min(3, rows.length - 5)).map(slim) : [],
    }
  }

  async function handle(req, res, url) {
    const path = url.pathname
    if (!path.startsWith('/api/analysis')) return false
    const host = req.headers.host ?? ''
    if ((host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) || req.headers['x-bridge-token'] !== token) return json(res, 401, { error: 'token ไม่ถูกต้อง' }), true
    try {
      if (req.method === 'GET' && path === '/api/analysis') return json(res, 200, view()), true
      if (req.method !== 'POST') return json(res, 404, { error: 'ไม่มี endpoint นี้' }), true
      const body = await readBody(req)
      if (path === '/api/analysis/settings') {
        updateState((s) => {
          if (typeof body.enabled === 'boolean') s.enabled = body.enabled
          if (['auto', 'review'].includes(body.apply)) s.apply = body.apply
        })
        return json(res, 200, view()), true
      }
      if (path === '/api/analysis/use') {
        updateState((s) => {
          // id ต้องตรงกับที่ผู้ใช้เห็น — รอบใหม่อาจมาแทนระหว่างที่อ่านอยู่
          if (!hasRules(s.pending) || s.pending.id !== body.id) throw new Error('ผลวิเคราะห์นี้ถูกแทนด้วยรอบใหม่แล้ว — ดูผลล่าสุดก่อน')
          s.active = { ...s.pending, appliedAt: Date.now() }
          s.pending = null
        })
        return json(res, 200, view()), true
      }
      if (path === '/api/analysis/dismiss') {
        updateState((s) => { if (s.pending?.id === body.id) s.pending = null })
        return json(res, 200, view()), true
      }
      if (path === '/api/analysis/stop') {
        updateState((s) => { s.active = null })
        return json(res, 200, view()), true
      }
      if (path === '/api/analysis/run') {
        if (halted()) throw new Error('เปิดสวิตช์หยุดทุกอย่างอยู่ — กดทำงานต่อก่อน')
        if (pipelineBusy() || tabBusy()) throw new Error('กำลังทำคลิปหรือ ChatGPT ไม่ว่าง — รอให้เสร็จก่อนแล้วกดใหม่')
        if (manual || isRunning()) throw new Error('กำลังวิเคราะห์อยู่แล้ว')
        manual = true
        // ไม่รอผล — แผงข้างถามสถานะเอง
        runAnalysis({ ask, log: (t) => log(`วิเคราะห์: ${t}`) })
          .catch((err) => log(`วิเคราะห์: ไม่สำเร็จ — ${err.message}`))
          .finally(() => { manual = false })
        return json(res, 200, view()), true
      }
      return json(res, 404, { error: 'ไม่มี endpoint นี้' }), true
    } catch (err) {
      return json(res, 400, { error: err.message }), true
    }
  }

  return { handle, tick, view, busy: () => manual || collecting }
}
