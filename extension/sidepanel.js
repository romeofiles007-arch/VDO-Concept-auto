import { CUSTOM_GENRE_LABEL, bindCustomGenre, bindGenreSelectors } from './custom-category.js'
import { createAiInstructions, applyAiInstructions } from './ai-instructions.js'
import { createScriptEditor } from './script-editor.js'
/**
 * แผงข้างของ Chrome — สั่ง ChatGPT ตรงๆ จากแผงนี้ ไม่ต้องติดตั้งหรือเปิดโปรแกรมอะไรเพิ่ม
 *
 *   1 หัวข้อ + 2 บทพากย์  → คุยกับ ChatGPT หรือ Gemini เว็บ เก็บผลใน storage ของ extension
 *   3–7 เสียง ภาพ วิดีโอ   → ต้องใช้โปรแกรมในเครื่อง (native host เปิดให้) แล้วแสดงในแผงนี้
 *
 * prompt ใช้ชุดเดียวกับ pipeline/ (extension/prompts.js) ผลจึงเหมือนรันจาก terminal
 */
import { BLUEPRINT_FILE, topicsPrompt, scriptPrompt, parseTopics, cleanScript, estimateMinutes, lengthLabel, slugify, scoredTopicsPrompt, parseScoredTopics, GENRES } from './prompts.js'
import { parseReadingsBlock } from './readings_block.js'
import { initReadingsPanel } from './readings_panel.js'
import { initIcons, setIconLabel } from './icons.js'
import { portrait, DEPARTMENTS, HANDOFF, AGENT_WORD, elapsed, SEA_ASSETS } from './agents.js'
import { initPosting } from './posting.js'
import { modeFields, scheduleFromMode, scheduleCopy, nextProductionLabel } from './production-schedule.js'
import { chatQuotaReached, writerOf } from './writer.js'

initIcons()

const $ = (id) => document.getElementById(id)
const CHATGPT_URL = 'https://chatgpt.com/'
const WORDS_PER_MINUTE = 150
// ค่าเริ่มต้นคลิป 1 นาที — เดิม 10 นาที ลูกค้าใหม่ได้บทยาว ~300 ประโยคตั้งแต่คลิปแรก (ช้าและใช้ ChatGPT หนัก)
const S = { topics: [], selected: null, script: null, titleLanguage: 'en', language: 'th', minutes: 1, emotion: 'calm', speed: 1 }
let busy = false
let scriptSaving = false
// อัปเดตจาก GitHub — ประกาศไว้บนสุด เพราะ render() เรียก renderUpdate() ได้ตั้งแต่ก่อนถึงส่วนอัปเดตท้ายไฟล์
let gitUpdate = null
let updateApplied = null // { count } อัปเดตสำเร็จรอบนี้ — ค้างข้อความไว้จนแผงโหลดใหม่

// ── เก็บสถานะไว้ใน extension — ปิดแผงแล้วเปิดใหม่ยังอยู่ ──
async function load() {
  Object.assign(S, (await chrome.storage.local.get('panel')).panel ?? {})
  // ผู้ใช้ 4 ธ.ค. 2026: หัวข้อคลิปตั้งค่าเริ่มต้นเป็น "🎲 เลือกให้เลย" (เหมือน phi1baht ตั้งแต่ 23 พ.ย.)
  // รุ่นก่อนเปลี่ยนเป็นพิมพ์เองเองตอนกดทำต่อ/เริ่มใหม่แล้วบันทึกค้าง → หัวข้อเก่าค้างในช่อง กด ▶ แล้วได้เรื่องเดิม
  // ย้ายกลับเป็นเลือกให้เลยครั้งเดียว หลังจากนี้ผู้ใช้เปลี่ยนเองได้ตามปกติ
  if (S.topicModeDefaultV !== 2) {
    S.autoTopicMode = 'auto'
    S.topicModeDefaultV = 2
    await chrome.storage.local.set({ panel: S })
  }
}
const save = () => chrome.storage.local.set({ panel: S })
const aiNotes = createAiInstructions({
  input: $('aiInstructions'), saveButton: $('saveAiInstructions'), clearButton: $('clearAiInstructions'),
  mirrors: [{ input: $('manualAiInstructions'), saveButton: $('manualSaveAiInstructions'), clearButton: $('manualClearAiInstructions'), onStatus: (text, kind) => setStatus('manualAiInstructionsStatus', text, kind) }],
  read: async () => api(await localApp(), '/api/ai-instructions'),
  write: async (text) => api(await localApp(), '/api/ai-instructions', { text }),
  cache: ({ text, pending }) => { S.aiInstructions = text; S.aiInstructionsPending = pending; save().catch(() => {}) },
  onStatus: (text, kind) => setStatus('aiInstructionsStatus', text, kind),
})


// ── ความยาวคลิป: เก็บเป็นนาทีเสมอ (S.minutes) · ช่องแสดงเป็นวินาทีหรือนาทีตาม S.lengthUnit ──
const MIN_MINUTES = 0.5 // 30 วินาที — สั้นกว่านี้ ChatGPT เขียนบทยาวเกินเป้าบ่อย
const lengthUnit = () => S.lengthUnit ?? (S.minutes < 1 ? 'sec' : 'min')
function readLength(inputId, maxMinutes) {
  const n = Number($(inputId).value)
  if (!(n > 0)) return S.minutes
  const minutes = lengthUnit() === 'sec' ? n / 60 : n
  return Math.min(maxMinutes, Math.max(MIN_MINUTES, minutes))
}
function showLength(inputId, unitId, maxMinutes) {
  const unit = lengthUnit()
  const input = $(inputId)
  $(unitId).value = unit
  Object.assign(input, unit === 'sec' ? { min: 30, max: maxMinutes * 60, step: 5 } : { min: MIN_MINUTES, max: maxMinutes, step: 'any' })
  if (document.activeElement !== input) input.value = unit === 'sec' ? Math.round(S.minutes * 60) : +S.minutes.toFixed(2)
}

function setStatus(id, text, kind = '') {
  const el = $(id)
  el.className = 'status' + (kind === 'error' ? ' err' : kind === 'ok' ? ' ok' : '')
  el.textContent = ''
  if (kind === 'busy') el.append(Object.assign(document.createElement('span'), { className: 'spinner' }))
  el.append(text)
}

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

// ── คุยกับ ChatGPT ──
let blueprintText = null
async function blueprint() {
  blueprintText ??= await (await fetch(chrome.runtime.getURL(encodeURIComponent(BLUEPRINT_FILE)))).text()
  return blueprintText
}

// ทั้งแผงข้างและงานอัตโนมัติค้นหา/เปิดแท็บผ่าน service worker ตัวเดียวกัน
async function serviceTab(agent, action = 'prepare') {
  const result = await chrome.runtime.sendMessage({ type: 'SERVICE_TAB', agent, action })
  if (!result?.ok) throw new Error(result?.error || 'ติดต่อส่วนขยายไม่ได้')
  return result.tab
}

const releaseServiceTab = agent => serviceTab(agent, 'release').catch(() => {})

const selectedWriter = () => writerOf(clip?.writer)
let writerRequest = null
let fallbackActive = false

// Gemini ใช้คิวเดียวกับงานอัตโนมัติ เพื่อไม่ให้สองงานโหลดแท็บเดียวกันทับกัน
async function askWriter(prompt, options) {
  const writer = selectedWriter()
  if (writer.agent === 'chatgpt') return askChatGPT(prompt, undefined, options)
  if (writer.agent === 'gemini-api' && !clip?.writerHasKey) throw new Error('ใส่ Gemini API key ในเมนูหัวข้อและบทก่อน')
  return askGemini(writer, applyAiInstructions(prompt, await aiNotes.flush()), options)
}

async function askGemini(writer, prompt, { attachments, expectTopicTable = false, expectNarration = false } = {}) {
  stopIfRequested()
  const controller = new AbortController()
  writerRequest = controller
  let app, id
  try {
    app = await localApp()
    controller.signal.throwIfAborted()
    const job = await api(app, '/enqueue', { agent: writer.agent, kind: 'prompt', payload: { prompt, newChat: true, attachments, expectTopicTable, expectNarration } })
    id = job.id
    chrome.runtime.sendMessage({ type: 'WAKE' }).catch(() => {})
    const deadline = Date.now() + 25 * 60_000
    while (Date.now() < deadline) {
      controller.signal.throwIfAborted()
      const result = await api(app, '/status?id=' + encodeURIComponent(id))
      if (result.status === 'error') throw new Error(result.error || 'Gemini ตอบไม่สำเร็จ')
      if (result.status === 'done') {
        id = null
        if (!result.result?.text?.trim()) throw new Error('Gemini ไม่ได้ส่งคำตอบกลับมา')
        return result.result.text
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    throw new Error('รอคำตอบจาก Gemini เกิน 25 นาที')
  } finally {
    if (writerRequest === controller) writerRequest = null
    if (id) await api(app, '/cancel', { id, reason: 'หยุดรอคำตอบจาก Gemini' }).catch(() => {})
  }
}

async function stopWriting(keys) {
  writerRequest?.abort()
  const tabs = await chrome.storage.session.get(keys).catch(() => ({}))
  await Promise.all(Object.values(tabs).filter(Boolean).map((id) => chrome.tabs.sendMessage(id, { type: 'STOP' }).catch(() => {})))
}

async function askChatGPT(prompt, attachments, options) {
  prompt = applyAiInstructions(prompt, await aiNotes.flush())
  // บอก background ให้พักงาน ChatGPT จาก bridge ระหว่างนี้ (หมดอายุเองใน 20 นาทีกันค้าง)
  await chrome.storage.session.set({ chatAskUntil: Date.now() + 20 * 60_000 })
  try {
    return await askChatGPTNow(prompt, attachments, options)
  } catch (err) {
    if (stopRequested || !chatQuotaReached(err.message)) throw err
    fallbackActive = true
    return await askGemini(writerOf('gemini-web'), prompt, { ...options, attachments })
  } finally {
    fallbackActive = false
    await chrome.storage.session.set({ chatAskUntil: 0 }).catch(() => {})
  }
}

async function askChatGPTNow(prompt, attachments, options) {
  const tab = await serviceTab('chatgpt')
  try {
    return await askOnTab(tab.id, prompt, attachments, options)
  } finally {
    await releaseServiceTab('chatgpt')
  }
}

async function askOnTab(tabId, prompt, attachments, { expectTopicTable = false } = {}) {
  stopIfRequested()
  const send = () => chrome.tabs.sendMessage(tabId, { type: 'ASK', prompt, newChat: false, attachments, expectTopicTable })
  let res = await send().catch(() => null)
  if (!res) {
    stopIfRequested()
    // content script ยังไม่อยู่ในหน้า (เช่นเพิ่งติดตั้ง extension) → ฉีดเองแล้วลองใหม่
    await chrome.scripting.executeScript({ target: { tabId }, files: ['selectors.js', 'content-common.js', 'content-chatgpt.js'] })
    res = await send().catch((err) => ({ ok: false, error: String(err.message) }))
  }
  if (!res?.ok) throw new Error(res?.error ?? 'ChatGPT ไม่ตอบกลับ')
  return res.text
}

// ── ปุ่มหยุด ──
class Stopped extends Error {}
let stopRequested = false
let rejectRun = null
function stopIfRequested() {
  if (stopRequested) throw new Stopped()
}

async function stopRun() {
  if (!busy) return
  stopRequested = true
  rejectRun?.(new Stopped()) // ปล่อยแผงทันที ไม่ต้องรอแท็บตอบ
  await stopWriting([writerRequest ? 'geminiTabId' : 'chatTabId'])
}

/** ล็อกปุ่มระหว่างรอ + นับเวลา — ChatGPT ตอบได้ทีละงาน กดหยุดได้ตลอด */
async function withBusy(statusId, runningText, fn) {
  busy = true
  stopRequested = false
  render()
  const started = Date.now()
  const tick = () => setStatus(statusId, `${fallbackActive ? 'ChatGPT เต็มโควตา กำลังใช้ Gemini เว็บแทน' : runningText}… (${fmtTime(Math.round((Date.now() - started) / 1000))})`, 'busy')
  tick()
  const timer = setInterval(tick, 1000)
  try {
    const run = fn()
    run.catch(() => {}) // กดหยุดแล้ว งานเดิมที่ค้างจะ error ตามมาทีหลัง — ไม่ต้องแจ้ง
    return await Promise.race([run, new Promise((_, reject) => (rejectRun = reject))])
  } finally {
    clearInterval(timer)
    rejectRun = null
    busy = false
    render()
  }
}

const failStatus = (id, err) =>
  err instanceof Stopped ? setStatus(id, 'หยุดแล้ว — กดเริ่มใหม่ได้') : setStatus(id, err.message, 'error')

$('stopTopics').addEventListener('click', stopRun)
$('stopScript').addEventListener('click', stopRun)

// ── 1 หัวข้อ ──
$('askTopics').addEventListener('click', async () => {
  $('topicsRawBox').hidden = true
  try {
    const text = await withBusy('topicsStatus', selectedWriter().label + ' กำลังคิดหัวข้อ', async () =>
      askWriter(topicsPrompt(await blueprint(), { titleLanguage: S.titleLanguage, genre: S.genre }), { expectTopicTable: true }),
    )
    const topics = parseTopics(text)
    if (!topics.length) {
      $('topicsRaw').textContent = text.slice(0, 3000)
      $('topicsRawBox').hidden = false
      return setStatus('topicsStatus', 'อ่านตารางหัวข้อจากคำตอบไม่ออก', 'error')
    }
    Object.assign(S, { topics, selected: null, script: null })
    await save()
    setStatus('topicsStatus', `ได้ ${topics.length} หัวข้อ — คลิกเลือก`, 'ok')
  } catch (err) {
    failStatus('topicsStatus', err)
  }
  render()
})

async function selectTopic(t) {
  if (S.selected?.title !== t.title) S.script = null
  S.selected = { n: t.n, title: t.title }
  await save()
  render()
  $('scriptSection').scrollIntoView({ behavior: 'smooth', block: 'start' })
}

// ── 2 บทพากย์ ──
async function writeScript() {
  if (busy || workBusy() || !S.selected) return
  const originalScript = S.script
  const startingDraft = originalScript?.draft
  setStatus('scriptEditStatus', 'กำลังเขียนบทใหม่ — บทเดิมยังอยู่จนกว่าจะเขียนสำเร็จ', 'busy')
  $('scriptRawBox').hidden = true
  S.minutes = readLength('minutes', 60)
  const opts = { genre: S.genre, language: S.language, targetMinutes: S.minutes, wordsPerMinute: WORDS_PER_MINUTE, engage: clip?.engage !== 'off' }
  try {
    const text = await withBusy('scriptStatus', selectedWriter().label + ' กำลังเขียนบท (บทยาว ใช้เวลาหลายนาที)', async () =>
      askWriter(scriptPrompt(await blueprint(), S.selected.title, opts), { expectNarration: true }),
    )
    const script = cleanScript(text)
    if (!script) {
      $('scriptRaw').textContent = text.slice(0, 3000)
      $('scriptRawBox').hidden = false
      setStatus('scriptEditStatus', 'ไม่ได้รับบทใหม่ — บทเดิมยังอยู่', 'error')
      return setStatus('scriptStatus', selectedWriter().label + ' ไม่ได้ส่งบทกลับมา', 'error')
    }
    const retainedDraft = S.script === originalScript && S.script?.draft !== startingDraft ? S.script?.draft : undefined
    S.script = { text: script, language: S.language, minutes: S.minutes, readings: parseReadingsBlock(text).readings, generated: true }
    if (retainedDraft !== undefined) S.script.draft = retainedDraft
    scriptEditor.reload()
    setStatus('scriptEditStatus', retainedDraft !== undefined ? 'เขียนบทใหม่แล้ว — เก็บร่างที่คุณแก้ระหว่างรอไว้ให้ด้วย' : 'เขียนบทใหม่แล้ว — แก้ต่อหรือกดบันทึกบทได้เลย', 'ok')
    await save()
    setStatus('scriptStatus', 'เขียนบทเสร็จแล้ว', 'ok')
  } catch (err) {
    failStatus('scriptStatus', err)
    setStatus('scriptEditStatus', 'เขียนบทใหม่ไม่สำเร็จ — บทเดิมยังอยู่: ' + err.message, 'error')
  }
  render()
}
$('askScript').addEventListener('click', writeScript)
$('rewriteScript').addEventListener('click', writeScript)

$('copyScript').addEventListener('click', async () => {
  await navigator.clipboard.writeText(scriptEditor.text())
  setStatus('scriptStatus', 'คัดลอกแล้ว', 'ok')
})

$('downloadScript').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([scriptEditor.text()], { type: 'text/plain;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: `script_${slugify(S.selected.title)}.txt` })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
})

// ── โปรแกรมในเครื่อง (bridge) ──
async function api(app, path, body) {
  if (body && ['/api/autopilot', '/api/autopilot/from-script', '/api/topics', '/api/script', '/api/shotlist/start', '/api/production/start', '/api/production/resume'].includes(path)) await aiNotes.flush()
  const res = await fetch(`${app.url}${path.slice(1)}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-bridge-token': app.token },
    body: body && JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  // แนบคำตอบไว้กับ error — ให้ผู้เรียกแยกเคสได้ (เช่น alreadyDone = หัวข้อนี้ทำเสร็จแล้ว)
  if (!res.ok) throw Object.assign(new Error(data.error ?? `โปรแกรมในเครื่องตอบ ${res.status}`), { data, status: res.status })
  return data
}

/** เปิดโปรแกรมในเครื่อง แล้วส่งหัวข้อและบทที่ทำในแผงนี้ไปเป็นไฟล์ในโฟลเดอร์โปรเจกต์ */
async function connectApp() {
  if (scriptEditor.dirty()) throw new Error('มีบทที่แก้ยังไม่ได้บันทึก — กดบันทึกบทก่อนทำขั้นต่อไป')
  const source = S.script
  const app = await chrome.runtime.sendMessage({ type: 'ENSURE_APP' })
  if (!app?.ok) throw new Error(app?.error ?? 'เปิดโปรแกรมไม่สำเร็จ')
  await api(app, '/api/import', {
    topics: S.topics, n: S.selected.n, script: S.script.text, readings: S.script.readings ?? {}, language: S.script.language, targetMinutes: S.script.minutes,
  })
  if (S.script === source && source.generated) { source.generated = false; await save() }
  return app
}

const scriptEditor = createScriptEditor({
  input: $('scriptText'), saveButton: $('saveScriptEdits'), resetButton: $('resetScriptEdits'), continueButton: $('continueScriptAuto'),
  getSource: () => S.script, getKey: () => S.selected?.title ?? null,
  isBusy: () => busy || workBusy(),
  onDraft: (draft) => {
    if (!S.script) return
    if (draft === S.script.text) delete S.script.draft
    else S.script.draft = draft
    save().catch((error) => setStatus('scriptStatus', error.message, 'error'))
    render()
  },
  onStatus: (message, kind) => setStatus('scriptEditStatus', message, kind),
  onSave: async ({ key, text, previous }) => {
    const source = S.script
    const selected = S.selected
    const topics = S.topics.map((topic) => ({ ...topic }))
    if (!source || selected?.title !== key) throw new Error('หัวข้อเปลี่ยนแล้ว — เลือกบทที่จะบันทึกอีกครั้ง')
    scriptSaving = true
    render()
    try {
      const app = await localApp()
      const result = await api(app, '/api/script/edit', {
        topics, n: selected.n, script: text, manual: true,
        expectedScript: source.generated ? null : previous,
        readings: source.readings ?? {}, language: source.language ?? S.language,
        targetMinutes: source.minutes ?? S.minutes,
      }).catch((error) => {
        if (error.status === 404) throw new Error('โปรแกรมในเครื่องยังเป็นรุ่นเก่า — ปิดแล้วเปิดโปรแกรมใหม่ จากนั้นกดบันทึกอีกครั้ง ร่างที่แก้ยังอยู่')
        throw error
      })
      const saved = result.script ?? text.trim()
      if (S.script === source && S.selected?.title === key) {
        S.script = { ...source, text: saved, generated: false }
        delete S.script.draft
        await save()
      }
      return saved
    } finally { scriptSaving = false; render() }
  },
  onContinue: async ({ key, text }) => {
    if (S.selected?.title !== key || !S.script) throw new Error('หัวข้อเปลี่ยนแล้ว — เลือกบทที่จะทำคลิปอีกครั้ง')
    const language = S.script.language ?? S.language
    const minutes = S.script.minutes ?? S.minutes
    autoRunning = true
    autoResume = null
    S.autoTitle = key
    render()
    try {
      await save()
      const app = await localApp()
      const { slug } = await api(app, '/api/autopilot/from-script', { title: key, expectedScript: text, language, minutes })
      chrome.runtime.sendMessage({ type: 'WAKE' }).catch(() => {})
      runAuto(app, slug).catch((error) => { autoRunning = false; setStatus('autoStatus', error.message, 'error'); render() })
      scrollToAutoButton()
    } catch (error) {
      autoRunning = false
      render()
      if (error.status === 404) throw new Error('โปรแกรมในเครื่องยังเป็นรุ่นเก่า — ปิดแล้วเปิดใหม่ จากนั้นกดใช้บทนี้อีกครั้ง')
      throw error
    }
  },
})

// ── 3 เสียงพากย์ด้วยเสียงของเรา ──
let voiceRunning = false

/** งานในเครื่อง (สร้างเสียง/เทรน) ใช้การ์ดจอเต็ม และ bridge รันได้ทีละงาน */
const workBusy = () => voiceRunning || shotsRunning || flowRunning || clipsRunning || renderRunning || autoRunning || scriptSaving
const localBusy = () => workBusy() || scriptEditor.dirty()
let voiceTimer = null

function showVoiceLog(lines) {
  $('voiceLog').textContent = lines.slice(-40).join('\n')
  $('voiceLogBox').hidden = !lines.length
}

/** ติดตามงานสร้างเสียงจาก bridge จนจบ — ปิดแผงแล้วเปิดใหม่ก็ตามต่อได้ */
function watchVoice(app) {
  clearInterval(voiceTimer)
  voiceRunning = true
  render()
  const tick = async () => {
    let st
    try {
      st = await api(app, '/api/state')
    } catch (err) {
      return setStatus('voiceStatus', `ติดต่อโปรแกรมในเครื่องไม่ได้: ${err.message}`, 'error')
    }
    const run = st.run
    if (run?.step !== 'tts') return
    showVoiceLog(run.lines)
    if (run.status === 'running') {
      const secs = Math.round((Date.now() - run.startedAt) / 1000)
      const last = run.lines.at(-1)?.trim() || 'เริ่มงาน'
      return setStatus('voiceStatus', `${last} (${fmtTime(secs)})`, 'busy')
    }
    clearInterval(voiceTimer)
    voiceRunning = false
    if (run.status === 'done' && st.project?.audio) {
      $('voiceAudio').src = `${app.url}${st.project.audio.url.slice(1)}&k=${app.token}`
      $('voiceAudio').hidden = false
      loadTranscript(app)
      setStatus('voiceStatus', `สร้างเสียงเสร็จ ใช้เวลา ${fmtTime(Math.round((run.endedAt - run.startedAt) / 1000))}`, 'ok')
    } else if (run.status === 'stopped') {
      setStatus('voiceStatus', 'หยุดแล้ว — กดเริ่มใหม่ได้')
    } else {
      $('voiceLogBox').open = true
      setStatus('voiceStatus', 'สร้างเสียงไม่สำเร็จ — ดูรายละเอียดด้านล่าง', 'error')
    }
    render()
  }
  tick()
  voiceTimer = setInterval(tick, 1500)
}

$('startVoice').addEventListener('click', async () => {
  S.speed = Math.min(1.5, Math.max(0.7, Number($('speed').value) || 1))
  await save()
  voiceRunning = true
  render()
  $('voiceAudio').hidden = true
  setStatus('voiceStatus', 'กำลังเปิดโปรแกรมในเครื่อง…', 'busy')
  try {
    const app = await connectApp()
    await api(app, '/api/myvoice', { emotion: S.emotion, speed: S.speed })
    await api(app, '/api/run', { step: 'tts' })
    watchVoice(app)
  } catch (err) {
    voiceRunning = false
    setStatus('voiceStatus', err.message, 'error')
    render()
  }
})

$('stopVoice').addEventListener('click', async () => {
  const app = await chrome.runtime.sendMessage({ type: 'ENSURE_APP' })
  if (app?.ok) await api(app, '/api/run/stop', {}).catch(() => {})
})

// ── เปิด project เก่ามาทำต่อ ──
const STEP_CHIPS = [['script', 'บท'], ['audio', 'เสียง'], ['timecode', 'Timecode'], ['shotlist', 'Shot List'], ['images', 'ภาพ'], ['render', 'วิดีโอ']]

$('openProjects').addEventListener('click', async () => {
  const list = $('projectList')
  if (!list.hidden) {
    list.hidden = true
    return
  }
  $('openProjects').disabled = true
  setStatus('projectsStatus', 'กำลังอ่านรายการ project…', 'busy')
  try {
    const app = await chrome.runtime.sendMessage({ type: 'ENSURE_APP' })
    if (!app?.ok) throw new Error(app?.error ?? 'เปิดโปรแกรมในเครื่องไม่สำเร็จ')
    const { projects } = await api(app, '/api/projects')
    list.textContent = ''
    if (!projects.length) {
      setStatus('projectsStatus', 'ยังไม่มี project ในโฟลเดอร์ projects/')
      return
    }
    setStatus('projectsStatus', `${projects.length} project — เรียงจากที่ทำล่าสุด`)
    for (const p of projects) {
      const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'project' })
      const chips = Object.assign(document.createElement('div'), { className: 'chips' })
      for (const [key, label] of STEP_CHIPS) {
        const text = key === 'images' && p.images?.expected ? `${label} ${p.images.count}/${p.images.expected}` : label
        chips.append(Object.assign(document.createElement('span'), { className: `chip${p.done[key] ? ' done' : ''}`, textContent: `${p.done[key] ? '✓ ' : ''}${text}` }))
      }
      chips.append(Object.assign(document.createElement('span'), { className: `chip${p.cover ? ' done' : ''}`, textContent: p.cover ? '✓ ปก' : 'ปก' }))
      const info = document.createElement('div')
      info.append(
        Object.assign(document.createElement('div'), { className: 'title', textContent: p.title }),
        Object.assign(document.createElement('div'), { className: 'meta', textContent: `แก้ล่าสุด ${new Date(p.updatedAt).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}` }),
        chips,
        Object.assign(document.createElement('div'), { className: 'next', textContent: `ต่อ: ${p.next}` }),
      )
      if (p.cover) {
        const img = Object.assign(document.createElement('img'), { src: mediaUrl(app, p.cover), alt: `ภาพปก ${p.title}`, loading: 'lazy' })
        img.addEventListener('load', () => img.naturalHeight > img.naturalWidth && img.classList.add('portrait'))
        btn.append(Object.assign(document.createElement('div'), { className: 'projectCover' }))
        btn.lastChild.append(img, info)
      } else {
        btn.append(info)
      }
      btn.addEventListener('click', () => openProject(app, p.slug))

      // ปุ่มปก อยู่นอกปุ่มเปิด project (ปุ่มซ้อนปุ่มไม่ได้)
      const coverActions = Object.assign(document.createElement('div'), { className: 'coverActions' })
      const status = Object.assign(document.createElement('span'), { className: 'status', role: 'status' })
      if (p.cover) {
        const dl = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: '🖼 ดาวน์โหลดปก' })
        dl.addEventListener('click', () => downloadCover(app, p.cover, p.title).catch((err) => setStatus('projectsStatus', err.message, 'error')))
        coverActions.append(dl)
      } else if (p.done.shotlist) {
        const mk = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: '🖼 สร้างปก' })
        mk.title = 'ให้ Google Flow สร้างภาพปกคลิปจากเนื้อเรื่อง (แนวเดียวกับคลิป)'
        mk.addEventListener('click', async () => {
          if (localBusy()) return setStatus('projectsStatus', 'มีงานอื่นทำอยู่ — รอให้เสร็จก่อน', 'error')
          mk.disabled = true
          try {
            await makeCover(app, p.slug, (text) => setStatus('projectsStatus', text, 'busy'))
            setStatus('projectsStatus', `ได้ภาพปกของ "${p.title}" แล้ว — กดเปิด project เก่าอีกครั้งเพื่อดู`, 'ok')
          } catch (err) {
            setStatus('projectsStatus', err.message, 'error')
            mk.disabled = false
          }
        })
        coverActions.append(mk)
      }
      const li = Object.assign(document.createElement('li'), { className: 'projectRow' })
      li.append(btn)
      if (coverActions.childElementCount) li.append(coverActions)
      list.append(li)
    }
    list.hidden = false
  } catch (err) {
    setStatus('projectsStatus', err.message, 'error')
  } finally {
    $('openProjects').disabled = busy || localBusy()
  }
})

async function openProject(app, slug, { scroll = true } = {}) {
  setStatus('projectsStatus', 'กำลังเปิด project…', 'busy')
  try {
    const data = await api(app, '/api/open', { slug })
    const topic = { n: 1, title: data.title }
    const pendingDraft = S.selected?.title === data.title ? S.script?.draft : undefined
    Object.assign(S, {
      topics: S.topics.some((t) => t.title === data.title) ? S.topics : [topic],
      selected: S.topics.find((t) => t.title === data.title) ?? topic,
      script: data.script ? { text: data.script, language: data.language, minutes: data.targetMinutes, ...(pendingDraft !== undefined ? { draft: pendingDraft } : {}) } : null,
      language: data.language ?? S.language,
      minutes: data.targetMinutes ?? S.minutes,
    })
    await save()
    $('projectList').hidden = true
    setStatus('projectsStatus', '')
    setStatus('topicsStatus', '')
    setStatus('scriptStatus', data.script ? 'บทเดิมของ project นี้' : 'project นี้ยังไม่มีบท — กดเขียนบทพากย์', data.script ? 'ok' : '')
    setStatus('voiceStatus', '')
    setStatus('shotsStatus', '')
    $('voiceAudio').hidden = true
    await loadShots(app)
    await loadTranscript(app)
    render()
    if (data.project?.audio) {
      $('voiceAudio').src = `${app.url}${data.project.audio.url.slice(1)}&k=${app.token}`
      $('voiceAudio').hidden = false
      setStatus('voiceStatus', data.project.audio.stale ? 'บทถูกแก้หลังทำเสียง — ควรสร้างเสียงใหม่' : 'เสียงพากย์ที่ทำไว้แล้ว', data.project.audio.stale ? 'error' : 'ok')
    }
    // เลื่อนไปขั้นที่ต้องทำต่อ
    const target = !data.script ? 'scriptSection' : !data.project?.audio ? 'voiceSection' : !data.project?.images ? 'imageSection' : 'renderSection'
    if (scroll) $(target).scrollIntoView({ behavior: 'smooth', block: 'start' })
  } catch (err) {
    setStatus('projectsStatus', err.message, 'error')
  }
}

// ── 4 prompt ภาพสำหรับ Google Flow (OUTPUT 5) ──
// bridge คำนวณช่องช็อตจากเสียงพากย์ แล้วบอก prompt ทีละรอบ (รอบละ ≤40 ช็อต) — แผงนี้ส่งให้ ChatGPT แล้วส่งคำตอบกลับ
let shotsRunning = false
let shotsData = null
const ROUNDS_PER_CLICK = 8

function showShots(data) {
  shotsData = data?.rounds ? data : null
  $('shotsResult').hidden = !shotsData
  if (!shotsData) return
  const { total, withPrompt, missing, rounds, agentBrief, shots } = shotsData
  $('shotsFacts').textContent = `ได้ prompt ${withPrompt}/${total} ช็อต · ขอ ChatGPT ไป ${rounds} รอบ`
  $('shotsMissing').hidden = !missing.length
  $('shotsMissing').textContent = `ยังขาด ${missing.length} ช็อต: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? '…' : ''}`
  $('resumeShots').hidden = !missing.length
  $('shotsBible').textContent = agentBrief.split(/^=== SHOT LIST ===$/m)[0].trim() || '(ยังไม่มี)'
  $('shotsCount').textContent = `${withPrompt}/${total}`
  const list = $('shotsList')
  list.textContent = ''
  for (const s of shots) {
    const li = document.createElement('li')
    if (!s.prompt) li.className = 'miss'
    li.append(
      Object.assign(document.createElement('div'), { className: 'fn', textContent: s.filename }),
      Object.assign(document.createElement('div'), { className: 'say', textContent: s.narration }),
      Object.assign(document.createElement('div'), { textContent: s.prompt ?? '— ยังไม่มี prompt —' }),
    )
    list.append(li)
  }
}

async function runShots(resume) {
  shotsRunning = true
  render()
  setStatus('shotsStatus', 'กำลังคำนวณ timecode และช่องช็อตจากเสียงพากย์…', 'busy')
  try {
    const app = await connectApp()
    let data = await api(app, '/api/shotlist/start', { resume })
    showShots(data)
    for (let i = 0; data.next && i < ROUNDS_PER_CLICK; i++) {
      const { round, batch, remaining, prompt, attachments } = data.next
      const text = await withBusy('shotsStatus', `ChatGPT กำลังเขียน prompt ภาพ รอบ ${round} · ${batch} ช็อต (เหลือ ${remaining})${attachments?.length ? ' · แนบรูปตัวละคร' : ''}`, () => askChatGPT(prompt, attachments))
      data = await api(app, '/api/shotlist/round', { raw: text })
      showShots(data)
    }
    if (data.missing.length) setStatus('shotsStatus', `ยังขาด ${data.missing.length} ช็อต — กด "ขอช็อตที่ขาดต่อ"`, 'error')
    else setStatus('shotsStatus', `prompt ภาพครบ ${data.total} ช็อตแล้ว — คัดลอกไปวางใน Google Flow ได้เลย`, 'ok')
  } catch (err) {
    failStatus('shotsStatus', err)
  } finally {
    shotsRunning = false
    render()
  }
}

$('startShots').addEventListener('click', () => {
  if (shotsData && !confirm('สร้าง prompt ภาพใหม่ทั้งหมด? prompt เดิมของ project นี้จะถูกแทนที่')) return
  runShots(false)
})
$('resumeShots').addEventListener('click', () => runShots(true))
$('stopShots').addEventListener('click', stopRun)

$('copyFlow').addEventListener('click', async () => {
  await navigator.clipboard.writeText(shotsData.flowPrompt)
  setStatus('shotsStatus', 'คัดลอก prompt แล้ว — ไปวางใน Google Flow ได้เลย', 'ok')
})

$('downloadFlow').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([shotsData.flowPrompt], { type: 'text/plain;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: `flow_prompt_${slugify(S.selected.title)}.txt` })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
})

/** prompt ภาพที่ทำไว้แล้วของ project ที่เลือก — ตอนเปิดแผง / เปิด project เก่า */
async function loadShots(app) {
  showShots(await api(app, '/api/shotlist').catch(() => null))
}

// ── 5 สร้างภาพใน Google Flow (Agent) ──
const FLOW_MODEL = 'Nano Banana 2 Lite'
let flowRunning = false
let flowTimer = null

let panelFlowTabId = null
function releasePanelFlow() {
  if (!panelFlowTabId) return
  panelFlowTabId = null
  return releaseServiceTab('flow')
}

async function flowMessage(tabId, msg) {
  const send = () => chrome.tabs.sendMessage(tabId, msg)
  let res = await send().catch(() => null)
  if (!res) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['flow-text.js', 'content-flow-agent.js'] })
    res = await send().catch((err) => ({ ok: false, error: String(err.message) }))
  }
  return res
}

function stopFlowWatch(message, kind = '', saving = false) {
  if (!saving) releasePanelFlow()
  clearInterval(flowTimer)
  flowTimer = null
  flowRunning = false
  if (message) setStatus('flowStatus', message, kind)
  render()
}

function watchFlow(tabId, { expected, imagesBefore, started }) {
  clearInterval(flowTimer)
  let lastCount = -1
  let lastChange = Date.now()
  const tick = async () => {
    const st = await chrome.tabs.sendMessage(tabId, { type: 'FLOW_AGENT_STATUS' }).catch(() => null)
    if (!st?.ok) return setStatus('flowStatus', 'ติดต่อแท็บ Google Flow ไม่ได้ — อย่าปิดแท็บระหว่างสร้างภาพ', 'error')
    const made = Math.max(0, st.images - imagesBefore)
    if (made !== lastCount) {
      lastCount = made
      lastChange = Date.now()
    }
    const secs = Math.round((Date.now() - started) / 1000)
    if (made >= expected && !st.busy) {
      stopFlowWatch(`Flow สร้างภาพครบ ${made}/${expected} ใบแล้ว (${fmtTime(secs)})`, 'ok', true)
      return saveFlowImages(tabId)
    }
    // ไม่มีภาพเพิ่มนาน 10 นาที → เลิกติดตาม (agent อาจหยุดถามอะไรบางอย่าง ดูข้อความล่าสุด)
    if (!st.busy && Date.now() - lastChange > 10 * 60_000) {
      return stopFlowWatch(`ไม่มีภาพเพิ่มมา 10 นาที — ได้ ${made}/${expected} ใบ ดูในแท็บ Flow ว่า Agent ถามอะไรอยู่ไหม แล้วกด "ตั้งชื่อ + บันทึกภาพ" ได้`, 'error')
    }
    setStatus('flowStatus', `Flow Agent ${st.busy ? 'กำลังสร้างภาพ' : 'หยุดรอ'} ${made}/${expected} ใบ · ${fmtTime(secs)}`, 'busy')
  }
  tick()
  flowTimer = setInterval(tick, 5000)
}

$('startFlow').addEventListener('click', async () => {
  if (!shotsData?.flowPrompt) return
  const expected = shotsData.withPrompt
  if (shotsData.missing.length && !confirm(`prompt ภาพยังขาด ${shotsData.missing.length} ช็อต — ส่งเท่าที่มี ${expected} ช็อตไปก่อน?`)) return
  flowRunning = true
  render()
  try {
    setStatus('flowStatus', 'กำลังเปิด Google Flow…', 'busy')
    const { id: tabId } = await serviceTab('flow')
    panelFlowTabId = tabId
    if (!flowRunning) return releasePanelFlow()
    $('flowLinks').hidden = false
    setStatus('flowStatus', `สร้าง project ใหม่ → ตรวจว่า ${FLOW_MODEL} · x1 ใช้ 0 credits → ตั้งค่า Agent → ส่ง prompt…`, 'busy')
    const res = await flowMessage(tabId, { type: 'FLOW_AGENT_RUN', prompt: shotsData.flowPrompt, expected, model: FLOW_MODEL, aspect: shotsData.aspect ?? '16:9', attachments: (await api(await localApp(), '/api/character?attachments=1').catch(() => ({}))).attachments ?? [] })
    if (!res?.ok) throw new Error(res?.error ?? 'Google Flow ไม่ตอบกลับ')
    setStatus('flowStatus', `ส่ง prompt ${expected} ช็อตแล้ว · ${res.credits} credits · Agent: ${res.agent.model} ${res.agent.ratio} ${res.agent.count}`, 'ok')
    watchFlow(tabId, { expected, imagesBefore: res.imagesBefore, started: Date.now() })
  } catch (err) {
    stopFlowWatch(err.message, 'error')
  }
})

$('stopFlow').addEventListener('click', () => stopFlowWatch('หยุดติดตามแล้ว — Flow Agent ยังทำงานต่อในแท็บของมัน'))

/** ข้อความสั่ง agent เปลี่ยนชื่อ — รูปแบบเดียวกับที่ใช้เองในแชต Flow */
function renamePrompt() {
  const first = shotsData.shots.find((s) => s.prompt)
  return `เปลี่ยนชื่อ แต่ละ shot ให้ตรงตาม prompt ที่ส่งให้ เช่น

${first.filename} ${first.prompt}

ก็แก้ชื่อเป็น ${first.filename} ${(/SHOT\s*\d+/i.exec(first.prompt) ?? ['SHOT 01'])[0]}

ห้ามสร้างภาพใหม่ แค่เปลี่ยนชื่อภาพที่มีอยู่ให้ครบทุกภาพ ใช้ชื่อไฟล์ตาม shot list เป๊ะๆ`
}

/** ตั้งชื่อภาพผ่าน agent → อ่านชื่อ timecode → โหลดเป็น PNG → บันทึกลง 05_images/ */
async function saveFlowImages(tabId) {
  flowRunning = true
  render()
  $('flowMissing').hidden = true
  try {
    const app = await localApp()
    setStatus('flowStatus', 'สั่ง Flow Agent เปลี่ยนชื่อภาพเป็น "00_00_00.png SHOT 01"… (ภาพเยอะใช้เวลาหลายนาที)', 'busy')
    const renamed = await flowMessage(tabId, { type: 'FLOW_AGENT_RENAME', prompt: renamePrompt() })
    if (!renamed?.ok) throw new Error(renamed?.error ?? 'Flow ไม่ตอบกลับ')

    setStatus('flowStatus', 'กำลังอ่านรายการภาพใน project…', 'busy')
    const list = await flowMessage(tabId, { type: 'FLOW_AGENT_LIST' })
    if (!list?.ok) throw new Error(list?.error ?? 'อ่านรายการภาพไม่ได้')

    // grid เรียงใหม่สุดก่อน → ชื่อซ้ำให้ใช้ใบแรกที่เจอ (ใบล่าสุด)
    const wanted = new Set(shotsData.shots.filter((s) => s.prompt).map((s) => s.filename))
    const picks = new Map()
    for (const img of list.images) if (img.filename && wanted.has(img.filename) && !picks.has(img.filename)) picks.set(img.filename, img.id)
    // ภาพปกคลิป — ไม่นับรวมในจำนวนช็อต
    const coverImg = list.images.find((i) => i.filename?.toLowerCase() === 'cover.png')
    if (coverImg) picks.set('cover.png', coverImg.id)

    let saved = 0
    for (const [filename, id] of picks) {
      setStatus('flowStatus', `บันทึกภาพ ${saved + 1}/${picks.size}: ${filename}`, 'busy')
      const img = await flowMessage(tabId, { type: 'FLOW_AGENT_IMAGE', id })
      if (!img?.ok) throw new Error(`${filename}: ${img?.error ?? 'โหลดภาพไม่ได้'}`)
      await api(app, '/api/images/save', { name: filename, base64: img.base64 })
      saved++
    }

    const missing = [...wanted].filter((f) => !picks.has(f))
    const unnamed = list.images.filter((i) => !i.filename).length
    if (missing.length) {
      $('flowMissing').hidden = false
      $('flowMissing').textContent = `ไม่มีภาพของ ${missing.length} ช็อต: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}${unnamed ? ` · มีภาพที่ยังไม่ได้ตั้งชื่อ ${unnamed} ใบ (กดตั้งชื่อ + บันทึกภาพอีกครั้งได้)` : ''}`
    }
    setStatus('flowStatus', `บันทึกภาพ ${saved}/${wanted.size} ใบลง 05_images/ แล้ว`, missing.length ? 'error' : 'ok')
  } catch (err) {
    setStatus('flowStatus', err.message, 'error')
  } finally {
    await releasePanelFlow()
    flowRunning = false
    render()
  }
}

$('saveFlowImages').addEventListener('click', async () => {
  try {
    if (!panelFlowTabId) panelFlowTabId = (await serviceTab('flow', 'existing')).id
    stopFlowWatch('', '', true)
    await saveFlowImages(panelFlowTabId)
  } catch (err) {
    setStatus('flowStatus', err.message, 'error')
  }
})

$('showFlowTab').addEventListener('click', () => {
  serviceTab('flow', 'focus').catch(err => setStatus('flowStatus', err.message, 'error'))
})

// ── นำเข้าเสียงพากย์จากที่อื่น + ข้อความพร้อมเวลา (แบบ SayToWords) ──
let importLang = 'th'
let importRunning = false

$('importLang').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b || importRunning) return
  importLang = b.dataset.value
  for (const x of $('importLang').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b))
})

/** โหลดข้อความ + เวลาของ project ที่เลือก — ไฟล์ .srt/.txt ดาวน์โหลดตรงจากโปรแกรมในเครื่อง */
async function loadTranscript(app) {
  const t = await api(app, '/api/transcript').catch(() => null)
  $('transcriptBox').hidden = !t?.available
  if (!t?.available) return
  if (document.activeElement !== $('transcriptText')) $('transcriptText').value = t.text
  $('transcriptText').readOnly = !t.editable
  $('saveTranscript').hidden = !t.editable
  $('transcriptNote').textContent = t.editable
    ? 'ถอดจากไฟล์เสียงที่นำเข้า — แก้คำที่ถอดผิดได้ (เวลาแก้ได้ด้วย) แล้วกดบันทึก ก่อนไปทำ prompt ภาพ'
    : 'เวลาจริงของแต่ละประโยคจากเสียงที่ระบบสร้าง (แม่นทุกมิลลิวินาที) — แก้ข้อความที่บทแล้วทำเสียงใหม่'
  const slug = slugify(S.selected?.title ?? '')
  $('downloadSrt').href = `${app.url}${t.files.srt.slice(1)}&k=${app.token}`
  $('downloadSrt').download = `subtitle_${slug}.srt`
  $('downloadSegTxt').href = `${app.url}${t.files.txt.slice(1)}&k=${app.token}`
  $('downloadSegTxt').download = `segments_${slug}.txt`
}

$('saveTranscript').addEventListener('click', async () => {
  $('saveTranscript').disabled = true
  setStatus('transcriptStatus', 'กำลังบันทึกและคำนวณช็อตใหม่…', 'busy')
  try {
    const app = await localApp()
    const { segments } = await api(app, '/api/transcript', { text: $('transcriptText').value })
    await loadTranscript(app)
    setStatus('transcriptStatus', `บันทึกแล้ว ${segments} ประโยค${shotsData ? ' — prompt ภาพเดิมอาจไม่ตรงแล้ว ควรสร้าง prompt ภาพใหม่' : ''}`, shotsData ? 'error' : 'ok')
  } catch (err) {
    setStatus('transcriptStatus', err.message, 'error')
  } finally {
    $('saveTranscript').disabled = false
  }
})

$('importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  const title = $('importTitle').value.trim()
  if (!S.selected && !title) return setStatus('importStatus', 'ตั้งชื่อเรื่องก่อน', 'error')
  if (S.selected && !title && !confirm(`นำเข้าเสียงนี้เป็นเสียงพากย์ของ "${S.selected.title}"? เสียงพากย์เดิมของเรื่องนี้จะถูกแทนที่`)) return

  importRunning = voiceRunning = true
  render()
  try {
    const app = await localApp()
    setStatus('importStatus', `กำลังส่งไฟล์ ${file.name} (${(file.size / 1048576).toFixed(1)} MB)…`, 'busy')
    const params = new URLSearchParams({ name: file.name, language: importLang, ...(title ? { title } : {}) })
    const res = await fetch(`${app.url}api/audio/import?${params}`, {
      method: 'POST',
      headers: { 'x-bridge-token': app.token, 'content-type': 'application/octet-stream' },
      body: file,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? `ส่งไฟล์ไม่สำเร็จ (${res.status})`)

    // รอ bridge แปลงไฟล์ + ถอดเสียง
    const started = Date.now()
    for (;;) {
      await new Promise((r) => setTimeout(r, 1500))
      const st = await api(app, '/api/state')
      const run = st.run
      if (run?.step !== 'importAudio') continue
      const last = run.lines.at(-1)?.trim() ?? ''
      if (run.status === 'running') {
        setStatus('importStatus', `${last || 'กำลังเริ่ม'} (${fmtTime(Math.round((Date.now() - started) / 1000))})`, 'busy')
        continue
      }
      if (run.status !== 'done') throw new Error(`ถอดเสียงไม่สำเร็จ: ${run.lines.slice(-3).join(' · ')}`)
      break
    }

    // เปิด project นั้นในแผง (บท เสียง ข้อความพร้อมเวลา)
    const { projects } = await api(app, '/api/projects')
    const target = projects.find((p) => p.slug === data.slug)
    voiceRunning = false
    if (target) await openProject(app, target.slug)
    $('importTitle').value = ''
    setStatus('importStatus', 'ถอดเสียงเสร็จแล้ว — ตรวจแก้ข้อความด้านล่าง แล้วไปทำ prompt ภาพต่อ', 'ok')
    $('transcriptBox').scrollIntoView({ behavior: 'smooth', block: 'start' })
  } catch (err) {
    setStatus('importStatus', err.message, 'error')
  } finally {
    importRunning = voiceRunning = false
    render()
  }
})

// ── 6 สร้างวิดีโอ + หน้าต่างสำเร็จ + คลังวิดีโอ ──
let renderRunning = false
let clipsRunning = false
let clipsTimer = null
let renderTimer = null
let modalVideo = null // { slug, file } ของวิดีโอที่เปิดในหน้าต่าง

const fmtDuration = (sec) => (Number.isFinite(sec) ? fmtTime(Math.round(sec)) : '–')
const fmtDate = (ms) => new Date(ms).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })
const mediaUrl = (app, url) => `${app.url}${url.slice(1)}&k=${app.token}`

/** ดาวน์โหลดภาพปก — ไฟล์อยู่บนโปรแกรมในเครื่องคนละ origin จึงโหลดเป็น blob ก่อนแล้วค่อยสั่งบันทึก */
async function downloadCover(app, coverUrl, title) {
  const res = await fetch(mediaUrl(app, coverUrl))
  if (!res.ok) throw new Error('โหลดภาพปกไม่ได้')
  const url = URL.createObjectURL(await res.blob())
  const a = Object.assign(document.createElement('a'), { href: url, download: `ปก - ${String(title).replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80)}.png` })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** ชื่อไฟล์ที่อ่านออก — โฟลเดอร์ในเครื่องใช้ชื่อแบบ slug (สระ/วรรณยุกต์ไทยกลายเป็น _) จึงตั้งชื่อใหม่ตอนดาวน์โหลด */
const niceFileName = (title, ext) => `${String(title).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'video'}.${ext}`

/** ดาวน์โหลดวิดีโอเป็นชื่อเรื่องจริง (ไม่ใช่ชื่อ slug) */
async function downloadVideo(app, file, title, onStatus) {
  onStatus?.('กำลังเตรียมไฟล์วิดีโอ…')
  const res = await fetch(mediaUrl(app, file.url))
  if (!res.ok) throw new Error('โหลดวิดีโอไม่ได้')
  const url = URL.createObjectURL(await res.blob())
  const a = Object.assign(document.createElement('a'), { href: url, download: niceFileName(file.main ? title : `${title} - ${file.name.replace(/\.mp4$/i, '')}`, 'mp4') })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  onStatus?.('')
}

/** สั่ง Flow สร้างเฉพาะภาพปกของ project ที่เลือก แล้วรอจนเสร็จ */
async function makeCover(app, slug, onStatus) {
  await api(app, '/api/open', { slug })
  await api(app, '/api/run', { step: 'cover' })
  chrome.runtime.sendMessage({ type: 'WAKE' }).catch(() => {})
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000))
    const r = (await api(app, '/api/state').catch(() => null))?.run
    if (r?.step !== 'cover') continue
    if (r.status === 'running') {
      onStatus?.(`Google Flow กำลังสร้างภาพปก… ${r.lines.at(-1) ?? ''}`)
      continue
    }
    if (r.status !== 'done') throw new Error(r.lines.at(-1) ?? 'สร้างภาพปกไม่สำเร็จ')
    if (!r.lines.some((l) => l.includes('ได้ภาพปกคลิปแล้ว'))) throw new Error('Flow ยังไม่ได้ภาพปก — ลองกดสร้างอีกครั้ง')
    return
  }
}

const SHOWN_DONE_KEY = 'shownDoneVideo'

function showVideoModal(app, video, file, { success }) {
  modalMediaUrl = mediaUrl(app, file.url)
  if (success) chrome.storage.local.set({ [SHOWN_DONE_KEY]: `${video.slug}:${file.createdAt}` }).catch(() => {})
  $('videoModalDownload').onclick = () => downloadVideo(app, file, video.title).catch((err) => alert(err.message))
  $('videoModalCover').hidden = !video.cover
  $('videoModalCover').onclick = () => downloadCover(app, video.cover, video.title).catch((err) => alert(err.message))
  modalVideo = { slug: video.slug, file: file.name }
  $('successMark').hidden = !success
  $('videoModalTitle').textContent = success ? 'สร้างวิดีโอสำเร็จ' : video.title
  $('videoModalName').textContent = success ? video.title : file.main ? 'ไฟล์หลัก' : file.name
  $('videoModalPlayer').src = mediaUrl(app, file.url)
  $('videoModalFacts').textContent = `ยาว ${fmtDuration(file.seconds)} · ${file.mb} MB · ภาพ ${video.images}${video.shots ? `/${video.shots}` : ''} ช็อต · ${fmtDate(file.createdAt)}`
  $('videoModalLibrary').hidden = !success
  $('videoModal').hidden = false
  $('videoModalClose').focus()
}

let modalMediaUrl = null

/** คลิปจากทำคลิปอัตโนมัติเสร็จ → เปิดหน้าต่างวิดีโอ · once = ไม่เปิดซ้ำถ้าเคยแสดงคลิปไฟล์นี้แล้ว */
async function showFinishedVideo(app, slug, { once = false } = {}) {
  const { videos } = await api(app, '/api/videos')
  const video = videos.find((v) => v.slug === slug)
  const file = video?.files.find((f) => f.main) ?? video?.files[0]
  if (!video || !file) return false
  if (once) {
    const { [SHOWN_DONE_KEY]: shown } = await chrome.storage.local.get(SHOWN_DONE_KEY)
    if (shown === `${video.slug}:${file.createdAt}`) return false
  }
  showVideoModal(app, video, file, { success: true })
  return true
}

/** คลิปเสร็จ → แผงอยู่ตรงปุ่ม ▶ ทำคลิปอัตโนมัติ (เดิมค้างที่ขั้นตัดต่อล่างสุด สั่งคลิปถัดไป/จัดการต่อยาก) */
function scrollToAutoButton() {
  $('startAuto')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

function closeVideoModal() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  $('videoModalPlayer').pause()
  $('videoModalPlayer').removeAttribute('src')
  $('videoModal').hidden = true
  modalVideo = null
}

$('videoModalClose').addEventListener('click', closeVideoModal)
$('videoModalFullscreen').addEventListener('click', () => {
  $('videoModalPlayer').requestFullscreen?.().then(() => $('videoModalPlayer').play().catch(() => {})).catch(() => {})
})
$('videoModalTab').addEventListener('click', () => {
  if (!modalMediaUrl) return
  $('videoModalPlayer').pause()
  chrome.tabs.create({ url: modalMediaUrl }).catch(() => {})
})
$('videoModal').addEventListener('click', (e) => e.target === $('videoModal') && closeVideoModal())
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  if (document.fullscreenElement) return // Esc ออกจากเต็มจอก่อน ไม่ปิดหน้าต่าง
  if (!$('videoModal').hidden) closeVideoModal()
  else if (!$('bookSheet').hidden) closeBookSheet()
  else if (!$('checklist').hidden) $('checklist').hidden = true
  else if (!$('library').hidden) $('library').hidden = true
})
$('videoModalReveal').addEventListener('click', async () => {
  if (!modalVideo) return
  await api(await localApp(), '/api/videos/reveal', modalVideo).catch((err) => alert(err.message))
})
$('videoModalLibrary').addEventListener('click', () => {
  closeVideoModal()
  openLibrary()
})

$('startRender').addEventListener('click', async () => {
  renderRunning = true
  render()
  $('renderLogBox').hidden = true
  setStatus('renderStatus', 'กำลังเตรียม…', 'busy')
  try {
    const app = await connectApp()
    const run = await api(app, '/api/run', { step: 'render' })
    const started = run.startedAt ?? Date.now()
    clearInterval(renderTimer)
    await new Promise((resolve, reject) => {
      renderTimer = setInterval(async () => {
        const st = await api(app, '/api/state').catch(() => null)
        const r = st?.run
        if (r?.step !== 'render') return
        $('renderLog').textContent = r.lines.slice(-30).join('\n')
        $('renderLogBox').hidden = !r.lines.length
        if (r.status === 'running') {
          return setStatus('renderStatus', `กำลังประกอบวิดีโอ… (${fmtTime(Math.round((Date.now() - started) / 1000))})`, 'busy')
        }
        clearInterval(renderTimer)
        if (r.status === 'done') resolve()
        else if (r.status === 'stopped') reject(new Error('หยุดแล้ว — กดสร้างวิดีโอใหม่ได้'))
        else {
          $('renderLogBox').open = true
          reject(new Error('สร้างวิดีโอไม่สำเร็จ — ดูรายละเอียดด้านล่าง'))
        }
      }, 1500)
    })

    const { videos } = await api(app, '/api/videos')
    const video = videos.find((v) => v.slug === slugify(S.selected.title))
    const file = video?.files.find((f) => f.main) ?? video?.files[0]
    setStatus('renderStatus', 'สร้างวิดีโอสำเร็จ', 'ok')
    if (video && file) showVideoModal(app, video, file, { success: true })
  } catch (err) {
    setStatus('renderStatus', err.message, err.message.startsWith('หยุด') ? '' : 'error')
  } finally {
    renderRunning = false
    render()
  }
})

// ── ขั้นที่ 6 ม้าน้ำ: รัน pipeline/5b_clips.mjs · จบแล้วแสดงเครดิต/เงินที่ใช้กับคลิปนี้ ──
async function showClipsCost(app) {
  const cost = await api(app, `/api/cost?slug=${encodeURIComponent(slugify(S.selected?.title ?? ''))}`).catch(() => null)
  $('clipsCost').hidden = !cost
  if (cost) $('clipsCost').textContent = `จ่ายไปกับคลิปนี้ $${cost.usd.toFixed(2)} ≈ ${cost.thb.toFixed(2)} บาท · Kie ${cost.kie.credits} เครดิต · ${cost.kie.clips} คลิป`
}
$('startClips').addEventListener('click', async () => {
  clipsRunning = true
  render()
  $('clipsLogBox').hidden = true
  setStatus('clipsStatus', 'กำลังเตรียม…', 'busy')
  let app
  try {
    app = await connectApp()
    const run = await api(app, '/api/run', { step: 'clips' })
    const started = run.startedAt ?? Date.now()
    clearInterval(clipsTimer)
    await new Promise((resolve, reject) => {
      clipsTimer = setInterval(async () => {
        const st = await api(app, '/api/state').catch(() => null)
        const r = st?.run
        if (r?.step !== 'clips') return
        $('clipsLog').textContent = r.lines.slice(-30).join('\n')
        $('clipsLogBox').hidden = !r.lines.length
        if (r.status === 'running') {
          const made = r.lines.filter((l) => /ได้คลิป/.test(l)).length
          return setStatus('clipsStatus', `ม้าน้ำกำลังทำแอนิเมชัน… ได้ ${made} คลิป (${fmtTime(Math.round((Date.now() - started) / 1000))})`, 'busy')
        }
        clearInterval(clipsTimer)
        if (r.status === 'done') resolve(r)
        else if (r.status === 'stopped') reject(new Error('หยุดแล้ว — กดเริ่มใหม่ได้ ระบบทำต่อจากฉากที่ยังไม่มีคลิป'))
        else {
          $('clipsLogBox').open = true
          reject(new Error('ทำแอนิเมชันไม่สำเร็จ — ดูรายละเอียดด้านล่าง'))
        }
      }, 1500)
    })
    setStatus('clipsStatus', 'ทำแอนิเมชันเสร็จ — ไปขั้นที่ 7 สร้างวิดีโอเพื่อใส่คลิปลงในวิดีโอ', 'ok')
  } catch (err) {
    setStatus('clipsStatus', err.message, err.message.startsWith('หยุด') ? '' : 'error')
  } finally {
    clipsRunning = false
    render()
    if (app) showClipsCost(app).catch(() => {})
  }
})
$('stopClips').addEventListener('click', async () => {
  const app = await localApp().catch(() => null)
  if (app) await api(app, '/api/run/stop', {}).catch(() => {})
})
$('editClipSettings').addEventListener('click', () => {
  $('metaSettings').open = true
  $('metaSettings').scrollIntoView({ behavior: 'smooth', block: 'start' })
})

$('stopRender').addEventListener('click', async () => {
  const app = await localApp().catch(() => null)
  if (app) await api(app, '/api/run/stop', {}).catch(() => {})
})

// ── ⚡ ทำคลิปอัตโนมัติ — bridge รัน pipeline/autopilot.mjs ส่วนแผงนี้แค่แสดงความคืบหน้าของแต่ละแผนก ──
const DEPTS = [
  ['script', 'แผนกเขียนบท', 'ChatGPT'],
  ['voice', 'แผนกเสียงพากย์', 'ในเครื่อง'],
  ['art', 'แผนกกำกับภาพ', 'ChatGPT'],
  ['images', 'แผนกวาดภาพ', 'Google Flow'],
  ['clips', 'แผนกทำแอนิเมชัน', 'ม้าน้ำ · Kie API'],
  ['edit', 'แผนกตัดต่อ', 'ในเครื่อง'],
]
const DEPT_MARK = { waiting: '', working: '', done: '✓', failed: '!' }
let autoRunning = false
let autoTimer = null
let agentAutopilot = null

/** เวลาที่น่าจะเหลือ — ชุดเดียวกับ pipeline/lib/progress.mjs */
const formatEta = (sec) => {
  if (sec == null) return ''
  if (sec < 60) return `~${Math.max(5, Math.round(sec / 5) * 5)} วินาที`
  const min = Math.round(sec / 60)
  return min >= 60 ? `~${Math.floor(min / 60)} ชม. ${min % 60} นาที` : `~${min} นาที`
}
/** "63% · ขั้น 4/5 วาดภาพ 28/57 ภาพ · เหลือ ~12 นาที" */
function progressText(p, status) {
  if (!p) return ''
  if (status === 'done' || p.status === 'done') return 'เสร็จแล้ว'
  const parts = [p.step ? `ขั้น ${p.step}/${p.steps} ${p.label}` : p.label, p.count, p.etaSec != null ? `เหลือ ${formatEta(p.etaSec)}` : '']
  return parts.filter(Boolean).join(' · ')
}
function setBar(trackId, barId, percent) {
  $(barId).style.width = `${percent}%`
  $(trackId).setAttribute('aria-valuenow', String(percent))
  $(trackId).setAttribute('aria-valuetext', `${percent}%`)
}
/** ตัวเลขบนไอคอน extension — ดูได้โดยไม่ต้องเปิดแผง */
function setBadge(auto) {
  if (!chrome.action?.setBadgeText) return
  const st = auto?.status
  const text = st === 'running' ? `${auto.progress?.percent ?? 0}%` : st === 'done' ? '✓' : ['failed', 'error'].includes(st) ? '!' : ''
  const color = st === 'done' ? '#2b7552' : ['failed', 'error'].includes(st) ? '#b8432a' : '#0a7488'
  chrome.action.setBadgeText({ text }).catch?.(() => {})
  if (text) chrome.action.setBadgeBackgroundColor({ color }).catch?.(() => {})
}

/** คลิปนี้ใช้ผลวิเคราะห์ยอดเพจข้อไหน (autopilot.json → analysis ตั้งตอนเขียนบท) — คลิปก่อนมีโหมดนี้ไม่แสดง */
function showAnalysisUse(status) {
  let box = document.getElementById('autoAnalysis')
  const page = status?.page?.name
  const use = status?.analysis ?? (page ? { mode: 'none', topics: [], avoid: [], script: [] } : null)
  if (!use) {
    if (box) box.hidden = true
    return
  }
  if (!box) {
    box = Object.assign(document.createElement('details'), { id: 'autoAnalysis', className: 'autoCost' })
    $('autoDepts').before(box)
  }
  box.hidden = false
  const rules = [...use.topics.map((r) => `✅ ${r}`), ...use.avoid.map((r) => `⛔ ${r}`), ...use.script.map((r) => `✍️ ${r}`)]
  const why = use.mode === 'guided' ? `🔎 คลิปนี้ใช้ผลวิเคราะห์ ${use.clips} โพสต์ · ${rules.length} ข้อ` : use.mode === 'none' ? '' : `🔎 คลิปนี้ไม่ใช้ผลวิเคราะห์ — ${use.note}`
  const head = [page && `🎯 ทำเพื่อเพจ ${page}`, why].filter(Boolean).join(' · ')
  const text = [head, use.mode === 'guided' ? use.scope : '', ...rules, use.mode === 'guided' ? use.note : ''].filter(Boolean)
  if (box.dataset.text === text.join('|')) return // วาดใหม่เฉพาะเมื่อเปลี่ยน — ไม่งั้นกล่องที่กางไว้หุบเอง
  box.dataset.text = text.join('|')
  box.replaceChildren(
    Object.assign(document.createElement('summary'), { textContent: head }),
    ...text.slice(1).map((t) => Object.assign(document.createElement('p'), { className: 'hint', textContent: t })),
  )
}

function showAuto(status, run, progress, log, cost) {
  renderCost(cost)
  agentAutopilot = status
  // ความคืบหน้ารวม
  $('autoProgress').hidden = !status
  if (status) {
    const pct = status.status === 'done' ? 100 : progress?.percent ?? 0
    $('autoPct').textContent = `${pct}%`
    $('autoProgressText').textContent = progressText(progress, status.status) || ({ stopped: 'หยุดไว้', failed: 'ติดปัญหา' }[status.status] ?? '')
    setBar('autoProgressBar', 'autoBar', pct)
  }
  showAnalysisUse(status)
  const list = $('autoDepts')
  list.hidden = !status
  if (status) {
    list.textContent = ''
    for (const [id, label, who] of DEPTS) {
      const d = status.departments?.[id] ?? { status: 'waiting' }
      const li = document.createElement('li')
      li.className = `dept ${d.status}`
      const name = Object.assign(document.createElement('div'), { className: 'name', textContent: label })
      name.append(Object.assign(document.createElement('small'), { textContent: id === 'script' ? writerOf(status.writer).label : who }))
      li.append(
        Object.assign(document.createElement('span'), { className: 'mark', textContent: DEPT_MARK[d.status] ?? '', ariaHidden: 'true' }),
        name,
        Object.assign(document.createElement('div'), { className: 'detail', textContent: d.detail || { waiting: 'รอคิว', working: 'กำลังทำ…', done: 'เสร็จ', failed: 'ไม่สำเร็จ' }[d.status] }),
      )
      // % ของแผนกนี้ (มีตัวเลขจริงเฉพาะแผนกที่นับชิ้นงานได้)
      const pct = d.status === 'done' ? 100 : progress?.departments?.[id]
      if (pct != null && d.status !== 'waiting') {
        name.prepend(Object.assign(document.createElement('span'), { className: 'pct', textContent: `${pct}%` }))
        if (d.status === 'working') {
          const track = Object.assign(document.createElement('div'), { className: 'progressTrack miniTrack' })
          const bar = document.createElement('i')
          bar.style.width = `${pct}%`
          track.append(bar)
          li.append(track)
        }
      }
      li.setAttribute('aria-label', `${label}: ${d.detail || d.status}`)
      list.append(li)
    }
  }
  if (log) renderAutoLog(log)
  else if (run?.lines) renderAutoLog(run.lines.map((text) => ({ text, src: 'run' })))
}

// ── ค่าใช้จ่ายของคลิป: เงินจริง (Kie) เป็น $ และบาท + token ChatGPT โดยประมาณ (อยู่ในแพ็กเกจ ไม่เสียเพิ่ม) ──
const fmtNum = (n, digits = 0) => Number(n).toLocaleString('th-TH', { minimumFractionDigits: digits, maximumFractionDigits: digits })
function renderCost(cost) {
  const box = $('autoCost')
  box.hidden = !cost
  if (!cost) return
  box.textContent = ''
  const money = Object.assign(document.createElement('div'), { className: 'costMoney' })
  money.append(
    Object.assign(document.createElement('span'), { className: 'costLabel', textContent: 'จ่ายไปกับคลิปนี้' }),
    Object.assign(document.createElement('strong'), { textContent: `$${fmtNum(cost.usd, 2)}` }),
    Object.assign(document.createElement('span'), { className: 'costThb', textContent: `≈ ${fmtNum(cost.thb, 2)} บาท` }),
  )
  const rate = cost.fx?.rate ? `อัตรา ${fmtNum(cost.fx.rate, 2)} บาท/$${cost.fx.date ? ` (${cost.fx.date})` : ' (ค่าตั้งต้น)'}` : ''
  const lines = [
    `Kie ${fmtNum(cost.kie.credits, 2)} เครดิต · ${cost.kie.clips} คลิป${cost.kie.unknown ? ` · ยังไม่รู้ค่า ${cost.kie.unknown} งาน` : ''}`,
    cost.chatgpt ? `ChatGPT ≈ ${fmtNum(cost.chatgpt.tokens)} token · ${cost.chatgpt.calls} ครั้ง (อยู่ในแพ็กเกจ ไม่เสียเพิ่ม)` : 'ChatGPT: ยังไม่มีข้อมูล token ของคลิปนี้',
    `Google Flow 0 credits · เสียงทำในเครื่อง${rate ? ` · ${rate}` : ''}`,
  ]
  const detail = Object.assign(document.createElement('ul'), { className: 'costDetail' })
  for (const t of lines) detail.append(Object.assign(document.createElement('li'), { textContent: t }))
  box.append(money, detail)
}

// ── หน้าต่าง log แบบ terminal (แบบเดียวกับ Ebook Plus): เวลา · ที่มา · ระดับ · ข้อความ ──
const LOG_LEVELS = [
  ['ERROR', 'error', /❌|ล้มเหลว|ไม่สำเร็จ|หยุดที่|Error|error:/],
  ['WARN', 'warn', /เตือน|⚠|ลองใหม่|คิวเต็ม|high demand|ยกเลิก|เงียบเกิน|หมดเวลา|ไม่ตอบ/],
  ['OK', 'ok', /✅|เสร็จ|ได้คลิป|ได้วิดีโอ|ได้บท|ได้เสียง|ได้ภาพ|เซฟแล้ว|บันทึก/],
  ['STEP', 'system', /^\s*▶|^\s*🎬/],
  ['SEND', 'send', /^(ส่งงาน|รับงาน)/],
]
const logSource = (e) => {
  if (e.src !== 'bridge') return 'RUN'
  if (/chatgpt/i.test(e.text)) return 'CHATGPT'
  if (/flow/i.test(e.text)) return 'FLOW'
  return 'BRIDGE'
}
let logSig = ''
function renderAutoLog(entries) {
  const box = $('autoLog')
  $('autoLogBox').hidden = !entries.length
  const sig = `${entries.length}|${entries.at(-1)?.at}|${entries.at(-1)?.text}`
  if (sig === logSig) return
  const fresh = logSig ? entries.length - Number(logSig.split('|')[0]) : 0
  logSig = sig
  box.textContent = ''
  for (const [i, e] of entries.entries()) {
    const [level, cls] = e.progress ? ['PROG', 'progress'] : (LOG_LEVELS.find(([, , re]) => re.test(e.text)) ?? ['INFO', 'info'])
    const line = Object.assign(document.createElement('div'), { className: `terminalLine lv-${cls}${i >= entries.length - fresh ? ' fresh' : ''}` })
    const time = e.at ? new Date(e.at).toLocaleTimeString('th-TH', { hour12: false }) : '--:--:--'
    line.append(
      Object.assign(document.createElement('span'), { className: 't-time', textContent: time }),
      Object.assign(document.createElement('span'), { className: 't-src', textContent: ` ${logSource(e)}` }),
      Object.assign(document.createElement('span'), { className: 't-level', textContent: ` ${level}` }),
      Object.assign(document.createElement('span'), { className: 't-sep', textContent: ' › ' }),
      Object.assign(document.createElement('span'), { className: 't-msg', textContent: e.text.trim() }),
    )
    box.append(line)
  }
  if ($('logFollow').getAttribute('aria-pressed') === 'true') box.scrollTop = box.scrollHeight
  const lastAt = entries.at(-1)?.at
  $('logUpdated').textContent = `${entries.length} บรรทัด${lastAt ? ` · ล่าสุด ${new Date(lastAt).toLocaleTimeString('th-TH', { hour12: false })}` : ''}`
}
$('logFollow').addEventListener('click', () => {
  const on = $('logFollow').getAttribute('aria-pressed') !== 'true'
  $('logFollow').setAttribute('aria-pressed', String(on))
  if (on) $('autoLog').scrollTop = $('autoLog').scrollHeight
})
// เลื่อนขึ้นไปอ่านเอง = หยุดตามล่าสุด · เลื่อนกลับถึงล่างสุด = ตามต่อ
$('autoLog').addEventListener('scroll', () => {
  const box = $('autoLog')
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 24
  $('logFollow').setAttribute('aria-pressed', String(atBottom))
})
const setLogExpanded = (on) => {
  $('autoLogBox').classList.toggle('expanded', on)
  $('logExpand').setAttribute('aria-pressed', String(on))
  $('logExpand').textContent = on ? 'ย่อลง' : 'เต็มจอ'
  if (on) $('autoLog').focus()
}
$('logExpand').addEventListener('click', () => setLogExpanded(!$('autoLogBox').classList.contains('expanded')))
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('autoLogBox').classList.contains('expanded')) setLogExpanded(false)
})

/**
 * คลิปที่กำลังทำเป็นของ 🏭 ตั้งเวลาผลิต → บอกให้ชัด ไม่ใช่หัวข้อที่เลือกในแผง
 * (ลูกค้าเลือกหัวข้อใหม่ระหว่างรอบผลิตยังไม่จบ เห็นคลิปของรอบผลิตแล้วนึกว่าระบบทำผิดหัวข้อ — 18 พ.ย. 2026)
 */
function showFromProd(p) {
  const el = $('autoFromProd')
  el.hidden = !p
  if (!p) return
  const genre = p.genre && p.genre !== 'mix' ? ` · แนว ${p.genre}` : ''
  el.textContent = ''
  el.append(
    Object.assign(document.createElement('b'), { textContent: `🏭 คลิปนี้มาจากตั้งเวลาผลิต — คลิปที่ ${p.n}${p.count ? `/${p.count}` : ''}${genre}` }),
    'ไม่ใช่หัวข้อที่เลือกด้านล่าง · อยากทำหัวข้อของตัวเอง: รอรอบผลิตจบ หรือกด "หยุด" ในกล่อง 🏭 ตั้งเวลาผลิต แล้วค่อยกด ▶',
  )
}

/** รอจน autopilot จบ — resolve เมื่อได้วิดีโอ, reject เมื่อหยุดหรือพัง */
function watchAuto(app, slug) {
  clearInterval(autoTimer)
  const started = Date.now()
  return new Promise((resolve, reject) => {
    const tick = async () => {
      const a = await api(app, slug ? `/api/autopilot?slug=${encodeURIComponent(slug)}` : '/api/autopilot').catch(() => null)
      if (!a) return
      // ระบบเลือกหัวข้อเองเสร็จแล้ว → รู้ชื่อคลิป ติดตามต่อด้วย slug นั้น
      if (!slug && a.run?.slug) {
        slug = a.run.slug
        if (a.run.title) $('autoTitle').value = a.run.title
      }
      showAuto(a.status, a.run, a.progress, a.log, a.cost)
      showFromProd(a.production)
      const st = a.status
      if (a.run?.status === 'running' || st?.status === 'running') {
        const secs = Math.round((Date.now() - (st?.startedAt ?? started)) / 1000)
        const cur = DEPTS.find(([id]) => id === st?.current)
        return setStatus('autoStatus', `${a.progress ? `${a.progress.percent}% · ` : ''}${cur ? cur[1] : slug ? 'กำลังเริ่ม' : 'แผนกคิดหัวข้อ'}กำลังทำงาน · ผ่านไป ${fmtTime(secs)}`, 'busy')
      }
      clearInterval(autoTimer)
      showFromProd(null)
      if (st?.status === 'done') resolve({ ...st, slug: st.slug ?? slug })
      else if (a.run?.status === 'stopped' || st?.status === 'stopped') reject(new Error('หยุดแล้ว — กดทำคลิปอัตโนมัติอีกครั้งเพื่อทำต่อจากที่ค้าง'))
      else {
        $('autoLogBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        reject(new Error(st?.error ? `${st.error} — กดอีกครั้งเพื่อทำต่อจากจุดนี้` : 'ทำคลิปไม่สำเร็จ — ดูรายละเอียดด้านล่าง'))
      }
    }
    autoTimer = setInterval(tick, 2000)
    tick()
  })
}

async function runAuto(app, slug) {
  autoRunning = true
  render()
  try {
    const st = await watchAuto(app, slug)
    slug = st.slug ?? slug
    setStatus('autoStatus', 'ทำคลิปเสร็จแล้ว', 'ok')
    // คลิปเสร็จ → ไม่เลื่อนไปขั้นตัดต่อล่างสุด (ทุกขั้นเสร็จแล้ว) — พากลับมาที่ปุ่ม ▶ ทำคลิปอัตโนมัติ
    await openProject(app, slug, { scroll: false }).catch(() => {})
    autoRunning = false
    render()
    scrollToAutoButton()
    if (!(await showFinishedVideo(app, slug).catch(() => false))) setStatus('autoStatus', `ทำคลิปเสร็จแล้ว: ${st.video ?? ''}`, 'ok')
  } catch (err) {
    setStatus('autoStatus', err.message.startsWith('หยุด') ? 'หยุดไว้แล้ว — กด ▶ ทำต่อ เมื่อพร้อม (แผนกที่เสร็จแล้วไม่ทำซ้ำ)' : `${err.message}`, err.message.startsWith('หยุด') ? '' : 'error')
    const app2 = await localApp().catch(() => null)
    const a = app2 ? await api(app2, slug ? `/api/autopilot?slug=${encodeURIComponent(slug)}` : '/api/autopilot').catch(() => null) : null
    autoRunning = false
    setResume(a?.status ?? { status: 'stopped', title: $('autoTitle').value.trim(), slug }, a?.last)
  } finally {
    autoRunning = false
    render()
  }
}

$('startAuto').addEventListener('click', async () => {
  const autoTopic = (S.autoTopicMode ?? 'auto') === 'auto'
  const title = autoTopic ? '' : $('autoTitle').value.trim()
  if (!title && !autoTopic) {
    setStatus('autoStatus', (S.autoTopicMode ?? 'auto') === 'suggest' ? 'เลือกหัวข้อจากรายการที่ AI เสนอก่อน' : 'พิมพ์หัวข้อคลิปก่อน', 'error')
    return (S.autoTopicMode ?? 'auto') === 'suggest' ? $('suggestTopics').focus() : $('autoTitle').focus()
  }
  S.minutes = readLength('autoMinutes', 30)
  try {
    if (!(await confirmStart({ kind: 'auto', title, autoTopic }))) return
  } catch (err) {
    return setStatus('autoStatus', err.message, 'error')
  }
  startAutopilot({ title, autoTopic })
})

// ── หน้าสรุปก่อนเริ่มงาน: ค่าที่โปรแกรมในเครื่องจะใช้จริง ต้องกดยืนยันก่อนสั่งงาน (ทำคลิปอัตโนมัติ · ตั้งเวลาผลิต) ──
const LANG_NAME = { th: 'ไทย', en: 'อังกฤษ', zh: 'จีน' }
const POST_MODE = { off: 'เก็บในคลัง ไม่โพสต์', ai: 'เข้าคิวโพสต์ทันที', now: 'เข้าคิวโพสต์ทันที' } // 'ai' = แผนเก่าสมัยมี AI ตรวจ ตอนนี้เข้าคิวเลยเหมือนกัน

function voiceLabel() {
  if (V.choice?.startsWith('edge:')) return `Edge · ${V.choice.slice(5)}`
  if (V.choice?.startsWith('gemini:')) return `Gemini · ${V.choice.slice(7)}`
  if (V.choice?.startsWith('elevenlabs:')) return `ElevenLabs · ${V.elevenlabs?.voiceName || V.choice.slice(11)}`
  if (V.choice?.startsWith('voxcpm-remote:')) return `VoxCPM2 (ส่งไปพากย์) · ${V.choice.slice(14)}`
  if (V.choice?.startsWith('voxcpm:')) return `VoxCPM2 · ${V.choice.slice(7)}`
  return V.selected ? `เสียงของเรา · ${V.voices.find((v) => v.id === V.selected)?.label ?? V.selected}` : null
}

/** @returns {Promise<boolean>} true = ผู้ใช้กดยืนยัน */
async function confirmStart({ kind, title = '', autoTopic = false, schedule = null }) {
  const app = await localApp()
  // อ่านค่าล่าสุดจากโปรแกรมในเครื่อง ไม่ใช้ค่าที่ค้างในแผง
  const [settings, voices] = await Promise.all([
    api(app, '/api/clip-settings').catch(() => clip),
    api(app, '/api/voices').catch(() => null),
  ])
  if (settings) clip = settings
  if (voices) Object.assign(V, voices, { loaded: true })
  const c = settings
  const label = (list, id) => (list ?? []).find((o) => o.id === id)?.label ?? id
  const genre = !S.genre || S.genre === 'mix' ? 'สุ่มคนละแนว' : S.genre === 'custom' ? CUSTOM_GENRE_LABEL : S.genre
  const rand = schedule?.random ?? {}
  const rows = []
  const add = (name, value, note = '') => rows.push([name, value, note])

  if (kind === 'auto') add('หัวข้อ', autoTopic ? 'ให้ AI เลือกหัวข้อคะแนนสูงสุดเอง' : title, autoTopic ? `แนว: ${genre}` : '')
  else add('หัวข้อ', 'ให้ AI เลือกหัวข้อเองทุกคลิป', `แนว: ${genre}`)
  if (c?.writer === 'gemini' && !c.writerHasKey) throw new Error('ใส่ Gemini API key ในเมนูหัวข้อและบทก่อน')
  add('ผู้เขียนหัวข้อและบท', writerOf(c?.writer).label, c?.writer === 'gemini' ? 'การใช้ API อาจมีค่าใช้จ่าย' : '')
  add('ความยาว', `คลิปละ ${lengthLabel(S.minutes)}`)
  add('ภาษาพากย์', kind === 'prod' && rand.language ? `สุ่มจาก ${schedule.languages.map((l) => LANG_NAME[l] ?? l).join(' / ')}` : LANG_NAME[S.language] ?? S.language)
  add('เสียงพากย์', voiceLabel() ?? 'ยังไม่ได้เลือกเสียง')
  const ai = c?.aiCoverage ?? c?.aiClips
  const aiOn = !!ai && ai !== 'off'
  if (c) {
    const art = label(c.options?.artStyle, c.artStyle)
    const text = !c.imageText ? '' : c.imageText === 'off' ? 'ไม่มีตัวหนังสือในภาพ (ภาพปกยังมีชื่อเรื่อง)' : 'มีตัวหนังสือในภาพได้'
    add('ภาพ', [c.orientation === 'portrait' ? 'แนวตั้ง 9:16' : 'แนวนอน 16:9', art].filter(Boolean).join(' · '), text)
    add('ซับไตเติล', label(c.options?.subtitles, c.subtitles))
    const m = c.music
    if (m) add('ดนตรีประกอบ', m.mode === 'random' && m.tracks.length ? `สุ่มจาก ${m.tracks.length} เพลง` : m.mode === 'one' && m.file ? m.file : 'ไม่มี', m.mode !== 'off' ? `ความดัง${label(m.options.volume, m.volume)}` : '')
    add('แอนิเมชัน Kie', aiOn ? `เปิด ${ai}% ของฉาก` : 'ปิด',
      aiOn ? (c.kie?.name ? `${c.kie.name} ≈ ${c.kie.credits} เครดิต/ฉาก · มีค่าใช้จ่าย` : 'มีค่าใช้จ่ายต่อฉาก') : 'ภาพนิ่งซูม/เลื่อนกล้อง ไม่มีค่าใช้จ่าย')
  }
  if (kind === 'prod') {
    const copy = scheduleCopy(schedule)
    add('เวลา', copy.headline, schedule.start === 'now' ? 'เริ่มทันทีเมื่อกดยืนยัน' : copy.firstStart)
    add('ระหว่างคลิป', copy.detail)
    add('เมื่อเสร็จ', POST_MODE[schedule.autoPost] ?? schedule.autoPost)
  }

  const list = $('scList')
  list.textContent = ''
  for (const [name, value, note] of rows) {
    const dd = Object.assign(document.createElement('dd'), { textContent: value })
    if (note) dd.append(Object.assign(document.createElement('small'), { textContent: note }))
    list.append(Object.assign(document.createElement('dt'), { textContent: name }), dd)
  }
  const blocked = aiOn && !c.kie?.hasKey
  $('scWarn').textContent = blocked ? 'เปิดแอนิเมชัน Kie แต่ยังไม่มี API key — กรอก key ในกล่องม้าน้ำ หรือปิด Kie ก่อนเริ่ม' : ''
  $('scTitle').textContent = kind === 'prod' ? 'สรุปก่อนตั้งเวลาผลิต' : 'สรุปก่อนทำคลิป'
  $('scOk').textContent = kind === 'prod' ? `ยืนยัน · ${scheduleCopy(schedule).action}` : 'ยืนยัน · เริ่มทำคลิป'
  $('scOk').disabled = blocked
  const dialog = $('startConfirm')
  dialog.showModal()
  ;(blocked ? dialog.querySelector('[data-sc="cancel"]') : $('scOk')).focus()
  // ฟังปุ่มเองแทนอีเวนต์ close ของ <dialog> — บางหน้า (แผงตัวอย่าง) ไม่ส่ง close ทำให้กดยืนยันแล้วเงียบ
  return new Promise((resolve) => {
    const done = (ok) => {
      dialog.removeEventListener('click', onClick)
      dialog.removeEventListener('cancel', onCancel)
      if (dialog.open) dialog.close()
      resolve(ok)
    }
    const onClick = (e) => {
      const b = e.target.closest('button[data-sc]')
      if (b && !b.disabled) done(b.dataset.sc === 'ok')
    }
    const onCancel = (e) => { e.preventDefault(); done(false) } // กด Esc = ยกเลิก
    dialog.addEventListener('click', onClick)
    dialog.addEventListener('cancel', onCancel)
  })
}

// ✨ เริ่มวิดีโอใหม่: ช่องหัวข้อจำเรื่องเดิมไว้ กด ▶ ทีไรก็ทำต่อเรื่องเดิม — ปุ่มนี้ล้างเรื่องเดิม แล้วพาไปตั้งค่าคลิปใหม่
// ยังไม่เริ่มทำ (ผู้ใช้เคยกดแล้วระบบเริ่มทันทีทั้งที่ยังไม่ได้ตั้งค่า) — ตั้งเสร็จค่อยกด ▶ ทำคลิปอัตโนมัติ
$('newAuto').addEventListener('click', async () => {
  $('autoTitle').value = ''
  S.autoTitle = ''
  S.scoredTopics = [] // รายการที่ AI เสนอรอบก่อนด้วย — เริ่มใหม่ต้องไม่เห็นหัวข้อเก่าค้าง
  setStatus('suggestStatus', '')
  autoResume = null // ปุ่ม ▶ จะได้ไม่ทำต่อเรื่องเดิม
  await save()
  render()
  renderTopicMode()
  setStatus('autoStatus', 'เริ่มวิดีโอใหม่ — เลือกหัวข้อและตั้งค่าด้านล่าง เสร็จแล้วกด ▶ ทำคลิปอัตโนมัติ', 'ok')
  $('autoTopicBlock').scrollIntoView({ behavior: 'smooth', block: 'start' })
  if ((S.autoTopicMode ?? 'auto') === 'manual') $('autoTitle').focus({ preventScroll: true })
})

// 🧹 ล้างทั้งหมด — สำหรับคนที่ติดอยู่ ไม่รู้จะแก้ยังไง: หยุดทุกงาน ล้างงานค้างทั้งในโปรแกรมในเครื่องและในแผง แล้วปิดแผง
// (เปิดใหม่จากไอคอนบนแถบ Chrome = แผงเริ่มสะอาด ไม่มีค่าค้างในหน่วยความจำ)
// ห้ามแตะการเชื่อมต่อทุกอย่าง (ผู้ใช้ 18 พ.ย. 2026): โปรแกรมในเครื่อง (port/token) · แท็บ ChatGPT/Flow ที่ผูกไว้
// · เพจ/ช่อง/Drive/key (อยู่ฝั่งโปรแกรมในเครื่อง /api/reset ไม่แตะ) — เดิม reload ทั้ง extension
// ตัวช่วยในแท็บ ChatGPT/Flow หลุด ต้องรีเฟรชแท็บก่อนใช้ต่อ · ตอนนี้แค่ปิดแผง ไม่ reload
// เก็บไว้: ค่าที่ตั้ง (ภาษา ความยาว แนวคลิป เสียง) — ล้างค่าพวกนี้ทำให้ได้คลิปไม่ตรงที่ตั้งใจ เหมือนเคสลายเส้น
const PANEL_SETTINGS = ['aiInstructions', 'aiInstructionsPending', 'language', 'titleLanguage', 'minutes', 'lengthUnit', 'genre', 'emotion', 'speed', 'autoTopicMode', 'topicModeDefaultV']
// ล้างเฉพาะงานค้างที่รู้จัก (ไม่ล้างแบบ "ทุกอย่างยกเว้น…" — ค่าการเชื่อมต่อที่เพิ่มทีหลังจะได้ไม่หายไปด้วย)
const RESET_LOCAL = [SHOWN_DONE_KEY, 'notifiedAutopilot', 'status', 'statusAt']
const RESET_SESSION = ['chatAskUntil'] // ล็อก "แผงกำลังถาม ChatGPT" — ค้างไว้ ChatGPT จะไม่รับงานจากโปรแกรม 20 นาที
$('resetAll').addEventListener('click', async () => {
  if (!confirm('🧹 ล้างทั้งหมด แล้วเริ่มจากศูนย์?\n\n'
    + 'หยุด: งานที่กำลังทำทุกอย่าง รวมตั้งเวลาผลิต\n'
    + 'ล้าง: หัวข้อที่เลือก · หัวข้อที่ AI เสนอ · งานที่ค้างไว้ทำต่อ · สถานะรอบผลิต\n'
    + 'ยังอยู่ครบ: การเชื่อมต่อทั้งหมด (โปรแกรมในเครื่อง · ChatGPT · Flow · เพจ/ช่อง · Drive · key) · คลิปที่ทำเสร็จ · ค่าที่ตั้งไว้ · เสียง · เพลง · คิวโพสต์\n\n'
    + 'แผงนี้จะปิดเอง — กดไอคอน Cartoon Auto บนแถบ Chrome เพื่อเปิดใหม่')) return
  $('resetAll').disabled = true
  let failed = ''
  try {
    await api(await localApp(), '/api/reset', {})
  } catch (err) {
    failed = err.message
  }
  await stopWriting(['chatTabId', 'geminiTabId'])
  const kept = Object.fromEntries(PANEL_SETTINGS.filter((k) => S[k] !== undefined).map((k) => [k, S[k]]))
  await chrome.storage.local.remove(RESET_LOCAL)
  await chrome.storage.local.set({ panel: kept })
  await chrome.storage.session.remove(RESET_SESSION).catch(() => {})
  chrome.action?.setBadgeText({ text: '' }).catch(() => {})
  if (failed) alert(`ล้างในแผงแล้ว แต่ติดต่อโปรแกรมในเครื่องไม่ได้ (${failed})\nถ้ายังมีงานค้าง ให้กด ปิดโปรแกรม แล้ว เปิดโปรแกรม ใหม่`)
  window.close()
  // บาง Chrome ไม่ยอมให้แผงข้างปิดตัวเอง → ปิดแผงด้วยการปิด-เปิดแผงทันที (ไอคอนยังกดเปิดได้ตามเดิม)
  setTimeout(async () => {
    await chrome.sidePanel.setOptions({ enabled: false }).catch(() => {})
    await chrome.sidePanel.setOptions({ enabled: true }).catch(() => {})
    setTimeout(() => location.reload(), 500) // ยังปิดไม่ได้อีก → อย่างน้อยโหลดแผงใหม่ให้สะอาด
  }, 300)
})

async function startAutopilot({ title, autoTopic }) {
  S.autoTitle = title
  autoResume = null // เริ่มคลิปใหม่ ไม่ต้องทำต่อคลิปเก่า
  S.minutes = readLength('autoMinutes', 30)
  await save()
  autoRunning = true
  render()
  setStatus('autoStatus', 'กำลังเริ่ม…', 'busy')
  try {
    const app = await localApp()
    const { slug } = await api(app, '/api/autopilot', { title, autoTopic, genre: S.genre, language: S.language, minutes: S.minutes })
    chrome.runtime.sendMessage({ type: 'WAKE' }).catch(() => {})
    await runAuto(app, slug)
  } catch (err) {
    autoRunning = false
    // หัวข้อในช่องทำเสร็จไปแล้ว → ล้างช่องให้เลย ไม่งั้นกด ▶ กี่ครั้งก็ส่งเรื่องเดิม ไม่มีงานเริ่ม log ก็ว่าง (เจอจริง 4 ธ.ค. 2026)
    if (err.data?.alreadyDone && title) {
      $('autoTitle').value = ''
      S.autoTitle = ''
      S.scoredTopics = (S.scoredTopics ?? []).filter((t) => t.title !== title)
      await save()
      renderTopicMode()
      const next = (S.autoTopicMode ?? 'auto') === 'suggest'
        ? (S.scoredTopics.length ? 'เลือกหัวข้ออื่นจากรายการ หรือกด 💡 เสนอหัวข้อใหม่' : 'กด 💡 เสนอหัวข้อใหม่')
        : 'พิมพ์หัวข้อใหม่ (หรือเลือก 🎲 เลือกให้เลย)'
      setStatus('autoStatus', `"${title}" ทำเสร็จไปแล้ว ดูได้ในคลังวิดีโอ — ล้างหัวข้อออกให้แล้ว ${next} แล้วกด ▶ อีกครั้ง`, 'error')
    } else setStatus('autoStatus', err.message, 'error')
    render()
  }
}

// ── ปุ่มเดียว: ระหว่างทำ = ⏸ หยุด · หยุดไว้/ติดปัญหา = ▶ ทำต่อ (ข้ามแผนกที่เสร็จแล้ว) ──
let autoResume = null // { title, slug, stage } คลิปที่หยุดไว้ ทำต่อได้

function setResume(status, last) {
  const resumable = status && ['stopped', 'failed', 'error'].includes(status.status)
  autoResume = resumable ? { title: status.title, slug: status.slug, language: last?.language, minutes: last?.minutes, stage: DEPTS.find(([id]) => status.departments?.[id]?.status !== 'done')?.[1] } : null
  render()
}

$('stopAuto').addEventListener('click', async () => {
  const app = await localApp().catch(() => null)
  if (!app) return setStatus('autoStatus', 'เปิดโปรแกรมในเครื่องไม่ได้', 'error')

  if (autoRunning) {
    $('stopAuto').disabled = true
    setStatus('autoStatus', 'กำลังหยุด…', 'busy')
    await api(app, '/api/run/stop', {}).catch(() => {})
    await stopWriting(['chatTabId', 'geminiTabId'])
    return
  }

  if (!autoResume?.title) return
  // ทำต่อ = สั่งทำคลิปอัตโนมัติด้วยหัวข้อเดิม ระบบข้ามแผนกที่เสร็จแล้วเอง
  const r = autoResume
  $('autoTitle').value = r.title
  S.autoTitle = r.title
  await save()
  autoResume = null
  autoRunning = true
  render()
  setStatus('autoStatus', `ทำต่อจาก${r.stage ?? 'จุดที่ค้าง'}…`, 'busy')
  try {
    const { slug } = await api(app, '/api/autopilot', { title: r.title, language: r.language ?? S.language, minutes: r.minutes ?? S.minutes })
    chrome.runtime.sendMessage({ type: 'WAKE' }).catch(() => {})
    await runAuto(app, slug)
  } catch (err) {
    autoRunning = false
    setStatus('autoStatus', err.message, 'error')
    render()
  }
})

$('restartAuto').addEventListener('click', async () => {
  const target = agentAutopilot
  if (!target?.title || autoRunning) return
  const stage = $('restartFrom').value
  const stageLabel = $('restartFrom').selectedOptions[0]?.text ?? stage
  if (!confirm(`เริ่ม "${target.title}" ใหม่ — ${stageLabel}?\n\nงานเดิมตั้งแต่ขั้นนี้จะถูกย้ายไปเก็บ (ไม่ลบ) แล้วทีมทำใหม่`)) return
  const app = await localApp().catch(() => null)
  if (!app) return setStatus('autoStatus', 'เปิดโปรแกรมในเครื่องไม่ได้', 'error')
  $('autoTitle').value = target.title
  S.autoTitle = target.title
  await save()
  autoResume = null
  autoRunning = true
  render()
  setStatus('autoStatus', `เริ่มใหม่ — ${stageLabel}…`, 'busy')
  try {
    const { slug } = await api(app, '/api/autopilot', { title: target.title, restartFrom: stage, language: S.language, minutes: S.minutes })
    chrome.runtime.sendMessage({ type: 'WAKE' }).catch(() => {})
    await runAuto(app, slug)
  } catch (err) {
    autoRunning = false
    setStatus('autoStatus', err.message, 'error')
    render()
  }
})

$('autoTitle').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !$('startAuto').disabled) $('startAuto').click()
})
$('autoMinutes').addEventListener('change', async () => {
  S.minutes = readLength('autoMinutes', 30)
  await save()
  render()
  // ตั้งเวลาผลิตอ่านความยาวจาก config ของโปรแกรมในเครื่อง — ไม่ส่งไป = ผลิตตามค่าเก่า (เช่นตั้ง 30 วิ แต่ได้ 1 นาที)
  saveClipSettings({ minutes: S.minutes })
})
// เปลี่ยนหน่วย วินาที/นาที — ความยาวเท่าเดิม แค่แสดงคนละหน่วย (เช่น 30 วินาที ↔ 0.5 นาที)
for (const id of ['autoUnit', 'minutesUnit']) {
  $(id).addEventListener('change', async (e) => {
    S.lengthUnit = e.target.value === 'sec' ? 'sec' : 'min'
    await save()
    render()
  })
}
$('autoLang').addEventListener('click', async (e) => {
  const b = e.target.closest('button')
  if (!b || busy || localBusy()) return
  S.language = b.dataset.value
  await save()
  render()
})

// ── เลือกหัวข้อ: พิมพ์เอง / ให้ AI เสนอพร้อมคะแนน / ให้ระบบเลือกคะแนนสูงสุดเอง ──
function renderTopicMode() {
  const mode = S.autoTopicMode ?? 'auto'
  for (const b of $('autoTopicMode').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === mode))
    b.disabled = busy || localBusy()
  }
  $('topicSuggestBox').hidden = mode !== 'suggest'
  $('genreBox').hidden = mode === 'manual'
  genreSelectors.render(S.genre ?? 'mix', busy || localBusy())
  $('topicAutoHint').hidden = mode !== 'auto'
  $('autoTitleBox').hidden = mode === 'auto' && !autoRunning
  $('suggestTopics').disabled = savingWriter || busy || localBusy()
  $('suggestTopics').textContent = S.scoredTopics?.length ? '💡 เสนอหัวข้อใหม่' : '💡 เสนอ 5 หัวข้อพร้อมคะแนน'

  const list = $('scoredTopics')
  list.textContent = ''
  if (mode !== 'suggest') return
  for (const [i, t] of (S.scoredTopics ?? []).entries()) {
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'scoredTopic' })
    btn.setAttribute('role', 'radio')
    btn.setAttribute('aria-checked', String($('autoTitle').value.trim() === t.title))
    btn.disabled = busy || localBusy()
    const badge = Object.assign(document.createElement('span'), { className: 'scoreBadge' })
    badge.style.setProperty('--score', Math.max(0, Math.min(100, t.score)))
    badge.append(Object.assign(document.createElement('span'), { textContent: t.score }))
    const name = Object.assign(document.createElement('span'), { className: 't', textContent: t.title })
    if (t.genre) name.append(Object.assign(document.createElement('span'), { className: 'genreTag', textContent: t.genre }))
    if (i === 0) name.append(Object.assign(document.createElement('span'), { className: 'best', textContent: 'แนะนำ' }))
    const parts = [['ดึงดูด', t.hook], ['คนสนใจ', t.search], ['เล่าด้วยภาพ', t.visual]].filter(([, v]) => v != null)
    btn.append(
      badge,
      name,
      Object.assign(document.createElement('span'), { className: 'sub', textContent: parts.map(([k, v]) => `${k} ${v}/10`).join(' · ') }),
      Object.assign(document.createElement('span'), { className: 'why', textContent: t.why ?? '' }),
    )
    btn.setAttribute('aria-label', `${t.title} คะแนน ${t.score} ${t.why ?? ''}`)
    btn.addEventListener('click', async () => {
      $('autoTitle').value = t.title
      S.autoTitle = t.title
      await save()
      renderTopicMode()
    })
    const li = document.createElement('li')
    li.append(btn)
    list.append(li)
  }
}

// ── แนวคลิป: สุ่มหลากหลาย หรือเจาะแนวเดียว ──
for (const g of ['mix', ...GENRES, 'custom']) {
  $('topicGenre').append(Object.assign(document.createElement('option'), { value: g, textContent: g === 'custom' ? CUSTOM_GENRE_LABEL : g === 'mix' ? '🎲 สุ่มหลากหลายแนว (แนะนำ)' : g }))
}
const customGenre = bindCustomGenre({ select: $('topicGenre'), hint: $('customGenreHint'), input: $('aiInstructions'), box: $('aiInstructionsBox'), notesHint: $('aiInstructionsHint'), notesLabel: $('aiInstructionsLabel') })
const manualCustomGenre = bindCustomGenre({ select: $('manualTopicGenre'), hint: $('manualCustomGenreHint'), input: $('manualAiInstructions'), box: $('manualAiInstructionsBox'), notesHint: $('manualAiInstructionsHint'), notesLabel: $('manualAiInstructionsLabel') })
const genreSelectors = bindGenreSelectors({ source: $('topicGenre'), manual: $('manualTopicGenre'), onRender: () => { customGenre.render(); manualCustomGenre.render() }, onChange: async (value) => {
  S.genre = value
  await save()
  // ตั้งเวลาผลิตที่เดินอยู่อ่านแนวจาก config ของโปรแกรมในเครื่อง — ส่งไปทันที ไม่ต้องรอกดเริ่มผลิตใหม่
  saveClipSettings({ genre: S.genre })
} })

$('autoTopicMode').addEventListener('click', async (e) => {
  const b = e.target.closest('button')
  if (!b || busy || localBusy()) return
  S.autoTopicMode = b.dataset.value
  await save()
  renderTopicMode()
})

$('suggestTopics').addEventListener('click', async () => {
  try {
    // หัวข้อที่ทำไปแล้ว → ห้ามเสนอซ้ำ (ถ้าโปรแกรมในเครื่องยังไม่เปิดก็ข้ามไป)
    const app = await localApp().catch(() => null)
    const history = app ? await api(app, '/api/topics/history').catch(() => ({})) : {}
    const avoid = history.done ?? []
    const seen = history.seen ?? []
    const text = await withBusy('suggestStatus', selectedWriter().label + ' กำลังคิดหัวข้อและให้คะแนน', async () =>
      askWriter(scoredTopicsPrompt(await blueprint(), { titleLanguage: S.language, minutes: S.minutes, avoid, seen, genre: S.genre, insights: history.insights ?? '' })),
    )
    const parsed = parseScoredTopics(text)
    // ChatGPT ไม่ได้เลี่ยงตามรายการ avoid ทุกครั้ง → กรองเรื่องที่ทำแล้วออกเอง (เหมือนแผนกคิดหัวข้อใน autopilot)
    // เจอจริง 4 ธ.ค. 2026: เสนอเรื่องที่ทำเสร็จไปตั้งแต่ 28 พ.ย. ถูกเลือกเป็นอันดับหนึ่ง กด ▶ แล้วจบทันทีว่า "เสร็จ"
    const doneSlugs = new Set(avoid.map(slugify))
    const topics = parsed.filter((t) => !doneSlugs.has(slugify(t.title)))
    // จำไว้ว่าเสนออะไรไปแล้ว — ครั้งหน้าให้ AI เลี่ยง
    if (parsed.length && app) api(app, '/api/topics/history', { titles: parsed.map((t) => t.title) }).catch(() => {})
    if (!parsed.length) return setStatus('suggestStatus', 'อ่านตารางหัวข้อจากคำตอบไม่ออก — กดเสนอใหม่อีกครั้ง', 'error')
    if (!topics.length) return setStatus('suggestStatus', 'หัวข้อที่ AI เสนอมาเคยทำไปแล้วทั้งหมด — กดเสนอใหม่อีกครั้ง', 'error')
    S.scoredTopics = topics
    // เลือกเรื่องคะแนนสูงสุดไว้ก่อน เปลี่ยนได้ด้วยการกดเรื่องอื่น
    $('autoTitle').value = topics[0].title
    S.autoTitle = topics[0].title
    await save()
    setStatus('suggestStatus', `ได้ ${topics.length} หัวข้อ — เลือกเรื่องที่คะแนนสูงสุดไว้ให้แล้ว กดเรื่องอื่นเพื่อเปลี่ยน`, 'ok')
  } catch (err) {
    failStatus('suggestStatus', err)
  }
  render()
})
$('autoTitle').addEventListener('input', () => (S.autoTopicMode ?? 'auto') === 'suggest' && renderTopicMode())

/** เปิดแผงใหม่ระหว่างที่ autopilot ทำงานอยู่ → แสดงต่อ; จบไปแล้ว → แสดงผลล่าสุด */
async function resumeAuto() {
  const app = await localApp().catch(() => null)
  if (!app) return
  const a = await api(app, '/api/autopilot').catch(() => null)
  if (a?.run?.status === 'running' && !a.status) return runAuto(app, a.slug) // ยังอยู่ในแผนกคิดหัวข้อ
  if (!a?.status) return
  if (a.run?.status === 'running') {
    if (!$('autoTitle').value && a.status?.title) $('autoTitle').value = a.status.title
    return runAuto(app, a.slug)
  }
  setResume(a.status, a.last)
  // เสร็จตอนแผงปิดอยู่ (หรือตอนแผงไม่ได้ติดตาม) → เปิดแผงมาเห็นวิดีโอเลย ครั้งเดียวต่อคลิป
  if (a.status.status === 'done' && Date.now() - (a.status.updatedAt ?? 0) < 6 * 3600_000) {
    showFinishedVideo(app, a.slug, { once: true }).then((shown) => shown && scrollToAutoButton()).catch(() => {})
  }
  if (a.status.title === S.autoTitle || autoResume) {
    showAuto(a.status, null, a.progress, a.log, a.cost)
    if (autoResume) setStatus('autoStatus', `"${autoResume.title}" หยุดไว้ที่${autoResume.stage ?? 'กลางทาง'} — กด ▶ ทำต่อ`, a.status.status === 'stopped' ? '' : 'error')
    if (a.status.status === 'done') setStatus('autoStatus', 'คลิปล่าสุดทำเสร็จแล้ว — ดูได้ในคลังวิดีโอ', 'ok')
    else if (a.status.error && !autoResume) setStatus('autoStatus', `ค้างที่ ${a.status.error} — กดอีกครั้งเพื่อทำต่อ`, 'error')
  }
}

// ── ตั้งค่าคลิป (แนวภาพ · ซับไตเติล · ช่วงเงียบ) — เก็บใน config ของโปรแกรมในเครื่อง ──
let clip = null
let savingWriter = false

function renderWriterSwitch() {
  $('writerSwitch').hidden = !clip?.writer
  if (!clip?.writer) return
  const writer = selectedWriter()
  for (const button of $('clipWriter').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.value === writer.id))
    button.disabled = savingWriter || busy || localBusy()
  }
  for (const el of document.querySelectorAll('[data-writer-name]')) el.textContent = writer.label
  for (const id of ['autoTopicBlock', 'topicSection', 'scriptSection']) {
    const section = $(id)
    section.dataset.agentLabel = writer.label
    section.querySelector('.blockHead, h2').dataset.agentLabel = 'เต่า · ' + writer.label
  }
  $('writerKeyRow').hidden = writer.id !== 'gemini'
  $('writerGeminiKey').placeholder = clip.writerHasKey ? 'มีคีย์แล้ว · วางคีย์ใหม่เพื่อเปลี่ยน' : 'วาง Gemini API key'
  const hint = {
    chatgpt: 'ใช้ ChatGPT คิดหัวข้อและเขียนบท หากเต็มโควตาจะสลับไป Gemini เว็บอัตโนมัติ',
    'gemini-web': 'ลงชื่อเข้าใช้ Google ใน Chrome นี้ก่อนเริ่มงาน ระบบจะเปิดแท็บ Gemini ให้เอง ส่วนกำกับภาพและคำโพสต์ยังใช้ ChatGPT',
    gemini: 'ใช้ Gemini API คิดหัวข้อและเขียนบท อาจมีค่าใช้จ่ายตามบัญชีของคุณ ส่วนกำกับภาพและคำโพสต์ยังใช้ ChatGPT',
  }
  $('clipWriterHint').textContent = savingWriter ? 'กำลังบันทึก…' : hint[writer.id]
}

$('clipWriter').addEventListener('click', async (event) => {
  const button = event.target.closest('button')
  if (!button || busy || localBusy() || savingWriter || button.dataset.value === clip?.writer) return
  savingWriter = true
  render()
  try {
    await saveClipSettings({ writer: button.dataset.value })
  } finally {
    savingWriter = false
    render()
  }
})

function renderClipSettings() {
  if (!clip) return
  renderWriterSwitch()
  for (const b of $('clipOrientation').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === clip.orientation))
  // ลายเส้น — โปรแกรมในเครื่องรุ่นเก่าไม่ส่งมา → ซ่อน
  const artBox = $('clipArtStyle')
  const artOpts = clip.options.artStyle ?? []
  artBox.parentElement.hidden = !artOpts.length
  if (!artBox.childElementCount) {
    for (const o of artOpts) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      artBox.append(b)
    }
  }
  for (const b of artBox.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === clip.artStyle))
    b.disabled = localBusy()
  }
  const sel = $('clipSubtitles')
  if (!sel.options.length) for (const o of clip.options.subtitles) sel.append(new Option(o.label, o.id))
  sel.value = clip.subtitles
  const pause = $('clipPause')
  if (!pause.childElementCount) {
    for (const o of clip.options.pause) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      pause.append(b)
    }
  }
  for (const b of pause.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === clip.pause))
  // โปรแกรมในเครื่องรุ่นเก่าไม่ส่งตัวเลือกนี้มา → ซ่อน
  const motion = $('clipMotion')
  const motionOptions = clip.options.motion ?? []
  motion.parentElement.hidden = !motionOptions.length
  if (!motion.childElementCount) {
    for (const o of motionOptions) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      motion.append(b)
    }
  }
  for (const b of motion.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === clip.motion))
  // ชวนคุยท้ายคลิป — โปรแกรมในเครื่องรุ่นเก่าไม่ส่งมา → ซ่อน
  const engage = $('clipEngage')
  const engageOptions = clip.options.engage ?? []
  engage.parentElement.hidden = !engageOptions.length
  if (!engage.childElementCount) {
    for (const o of engageOptions) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      engage.append(b)
    }
  }
  for (const b of engage.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === clip.engage))
  // ตัวหนังสือในภาพ — โปรแกรมในเครื่องรุ่นเก่าไม่ส่งมา → ซ่อน
  const imageText = $('clipImageText')
  const imageTextOptions = clip.options.imageText ?? []
  imageText.parentElement.hidden = !imageTextOptions.length
  if (!imageText.childElementCount) {
    for (const o of imageTextOptions) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      imageText.append(b)
    }
  }
  for (const b of imageText.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === clip.imageText))
  // ม้าน้ำ/Kie — เลือกสัดส่วนของฉากทั้งเรื่อง
  const ai = $('clipAi')
  const aiOptions = clip.options.aiCoverage ?? clip.options.aiClips ?? []
  const aiCoverage = clip.aiCoverage ?? clip.aiClips
  ai.parentElement.hidden = !aiOptions.length
  if (!ai.childElementCount) {
    for (const o of aiOptions) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      ai.append(b)
    }
  }
  for (const b of ai.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === aiCoverage))
  const aiOn = !!aiCoverage && aiCoverage !== 'off'
  $('clipAiHint').textContent = aiOn
    ? `เปิดอยู่ — ม้าน้ำจะส่งภาพประมาณ ${aiCoverage}% ของฉากไป Kie (มีค่าใช้จ่ายต่อฉาก) แล้วตัดต่อกับภาพที่เหลือ`
    : 'ปิดอยู่ — ทุกฉากใช้ภาพนิ่งซูม/เลื่อนกล้อง แล้วตัดต่อได้ทันที ไม่เรียก Kie'
  $('kieOptions').hidden = !aiOn
  $('clipsSummary').textContent = aiOn
    ? `ขยับ ${aiCoverage}% ของฉาก · ${clip.kie?.label ?? ''} ${clip.kie?.name ? `(${clip.kie.name} ≈ ${clip.kie.credits} เครดิต/ฉาก)` : ''}${clip.kie?.hasKey ? '' : ' · ยังไม่มี API key'}`
    : 'ปิดแอนิเมชันอยู่ — เปิดในกล่องม้าน้ำด้านบนก่อน'
  $('startClips').dataset.off = String(!aiOn || !clip.kie?.hasKey)
  // ระดับโมเดล: ถูก · พอใช้ · เก่ง
  const tiers = clip.options.kieTier ?? []
  const tierBox = $('kieTier')
  tierBox.parentElement.hidden = !tiers.length
  if (!tierBox.childElementCount) {
    for (const t of tiers) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: t.label })
      b.dataset.value = t.id
      b.title = `${t.name} · ${t.detail} · ≈ ${t.credits} เครดิต/ฉาก`
      tierBox.append(b)
    }
  }
  for (const b of tierBox.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === clip.kieTier))
    b.disabled = localBusy()
  }
  const tier = clip.kie ?? {}
  $('kieModelInfo').textContent = tier.name ? `${tier.name}` : ''
  if (tier.name) {
    const perClip = (tier.credits * 0.005).toFixed(3)
    $('kieModelInfo').append(Object.assign(document.createElement('small'), {
      textContent: `${tier.detail} · ≈ ${tier.credits} เครดิต ($${perClip})/ฉาก · ล้มแล้วสลับโมเดลสำรองให้เอง`,
    }))
  }
  $('kieModeBadge').textContent = aiOn ? `เปิด ${aiCoverage}%` : 'ปิด'
  $('kieKeyStatus').textContent = clip.kie?.hasKey ? 'บันทึก API key แล้ว · เก็บไว้ในเครื่อง' : 'ยังไม่มี API key — กรอกก่อนเริ่มสร้างแอนิเมชัน'
  const motionLabel = motionOptions.find((o) => o.id === clip.motion)?.label
  const subLabel = clip.options.subtitles.find((o) => o.id === clip.subtitles)?.label
  const pauseLabel = clip.options.pause.find((o) => o.id === clip.pause)?.label
  const artLabel = (clip.options.artStyle ?? []).find((o) => o.id === clip.artStyle)?.label
  const textLabel = clip.imageText === 'off' ? ' · ไม่มีตัวหนังสือในภาพ' : ''
  const summary = `${clip.orientation === 'portrait' ? 'แนวตั้ง 9:16' : 'แนวนอน 16:9'}${artLabel ? ` · ${artLabel}` : ''}${textLabel} · ซับไตเติล${subLabel}${motionLabel ? ` · ${motionLabel}` : ''} · เงียบ${pauseLabel}`
  $('clipSettingsSummary').textContent = `ตั้งค่าคลิป: ${summary}${character?.active ? ' · ตัวละครของฉัน' : ''}`
  $('renderSettingsHint').textContent = `ซับไตเติล: ${subLabel}${motionLabel ? ` · ${motionLabel}` : ''} · แนวภาพตามภาพที่สร้างไว้ (เปลี่ยนได้ที่ ⚡ ตั้งค่าคลิป)`
  for (const el of [...$('clipOrientation').querySelectorAll('button'), sel, ...pause.querySelectorAll('button'), ...motion.querySelectorAll('button'), ...imageText.querySelectorAll('button'), ...ai.querySelectorAll('button')]) el.disabled = localBusy()
  renderMusic()
}

// ── ดนตรีประกอบ — คลังเพลงของผู้ใช้ · เลือกแล้วบันทึกเองทันที ใช้ตอนตัดต่อทุกคลิปใหม่ (รวมผลิตต่อเนื่อง) ──
const musicPlayer = new Audio()
let musicPlaying = null
let musicBusyText = ''
musicPlayer.addEventListener('ended', () => { musicPlaying = null; renderMusic() })

function renderMusic() {
  const m = clip?.music
  $('musicBox').hidden = !m // โปรแกรมในเครื่องรุ่นเก่าไม่ส่งมา → ซ่อน
  if (!m) return
  const modeBox = $('musicMode')
  if (!modeBox.childElementCount) {
    for (const o of m.options.mode) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      modeBox.append(b)
    }
  }
  for (const b of modeBox.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === m.mode))
    b.disabled = b.dataset.value !== 'off' && !m.tracks.length // ยังไม่มีเพลง → เลือกได้แค่ "ไม่มี"
  }
  const vol = $('musicVolume')
  if (!vol.childElementCount) {
    for (const o of m.options.volume) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.label })
      b.dataset.value = o.id
      vol.append(b)
    }
  }
  for (const b of vol.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === m.volume))
  $('musicVolumeRow').hidden = m.mode === 'off'

  const list = $('musicList')
  list.textContent = ''
  for (const t of m.tracks) {
    const li = document.createElement('li')
    const chosen = m.mode === 'one' && m.file === t.name
    const pick = Object.assign(document.createElement('button'), { type: 'button', className: 'musicPick', title: 'ใช้เพลงนี้กับคลิปใหม่' })
    pick.setAttribute('aria-pressed', String(chosen))
    pick.append(Object.assign(document.createElement('span'), { className: 'musicMark', textContent: chosen ? '✓' : m.mode === 'random' ? '🎲' : '' }),
      Object.assign(document.createElement('span'), { className: 'musicName', textContent: t.name }),
      Object.assign(document.createElement('small'), { textContent: `${t.mb} MB` }))
    pick.dataset.name = t.name
    const play = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost musicPlay', textContent: musicPlaying === t.name ? '⏸' : '▶' })
    play.dataset.play = t.name
    play.dataset.url = t.url
    play.setAttribute('aria-label', `${musicPlaying === t.name ? 'หยุด' : 'ฟัง'} ${t.name}`)
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost musicDel', textContent: '🗑' })
    del.dataset.del = t.name
    del.setAttribute('aria-label', `ลบ ${t.name}`)
    li.append(pick, play, del)
    list.append(li)
  }
  const volLabel = m.options.volume.find((o) => o.id === m.volume)?.label
  $('musicHint').textContent = musicBusyText || (
    !m.tracks.length ? `ยังไม่มีเพลง — กด "แนบเพลง" หรือเปิดโฟลเดอร์ music แล้ววางไฟล์ mp3, wav, m4a, aac, ogg, flac (มีโฟลเดอร์ย่อยได้) แล้วกด 🔄`
      : m.mode === 'off' ? 'ไม่ใส่ดนตรี — กดเพลงในรายการหรือเลือก 🎲 เพื่อใช้'
        : `${m.mode === 'random' ? `สุ่มจาก ${m.tracks.length} เพลง ทีละคลิป` : `ใช้ "${m.file}"`} · ความดัง${volLabel} · ใช้กับคลิปใหม่ทุกคลิป รวมตั้งเวลาผลิต · เพลงสั้นกว่าคลิปเล่นวนซ้ำ`
  ) + (m.tracks.length ? ' · ใช้เพลงที่มีสิทธิ์ใช้เท่านั้น เพลงติดลิขสิทธิ์อาจถูกปิดเสียงหรือบล็อกคลิป' : '')
}

async function musicCall(path, body, busyText) {
  musicBusyText = busyText
  renderMusic()
  try {
    clip.music = await api(await localApp(), path, body)
    musicBusyText = ''
  } catch (err) {
    musicBusyText = err.message
  }
  renderMusic()
  renderClipSettings()
}

$('musicMode').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !b.disabled) saveClipSettings({ musicMode: b.dataset.value })
})
$('musicVolume').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b) saveClipSettings({ musicVolume: b.dataset.value })
})
$('musicList').addEventListener('click', async (e) => {
  const pick = e.target.closest('.musicPick')
  const play = e.target.closest('[data-play]')
  const del = e.target.closest('[data-del]')
  if (pick) return saveClipSettings({ musicMode: 'one', musicFile: pick.dataset.name })
  if (play) {
    if (musicPlaying === play.dataset.play) {
      musicPlayer.pause()
      musicPlaying = null
    } else {
      musicPlayer.src = mediaUrl(await localApp(), play.dataset.url)
      musicPlaying = play.dataset.play
      musicPlayer.play().catch((err) => { musicPlaying = null; musicBusyText = `เล่นเพลงไม่ได้: ${err.message}`; renderMusic() })
    }
    return renderMusic()
  }
  if (del) {
    if (!confirm(`ลบเพลง "${del.dataset.del}" ออกจากโฟลเดอร์ music?`)) return
    if (musicPlaying === del.dataset.del) { musicPlayer.pause(); musicPlaying = null }
    return musicCall('/api/music/delete', { name: del.dataset.del }, 'กำลังลบเพลง…')
  }
})
$('musicOpen').addEventListener('click', () => musicCall('/api/music/open', {}, 'กำลังเปิดโฟลเดอร์ music… วางไฟล์เพลงแล้วกด 🔄'))
$('musicRefresh').addEventListener('click', () => musicCall('/api/music/list', {}, 'กำลังอ่านรายชื่อเพลง…'))
$('musicFile').addEventListener('change', async (e) => {
  const files = [...e.target.files]
  e.target.value = ''
  for (const [i, f] of files.entries()) {
    if (f.size > (clip?.music?.maxMb ?? 40) * 1048576) {
      musicBusyText = `"${f.name}" ใหญ่เกิน ${clip?.music?.maxMb ?? 40} MB`
      renderMusic()
      continue
    }
    const base64 = await new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
      r.onerror = () => reject(r.error)
      r.readAsDataURL(f)
    })
    await musicCall('/api/music/upload', { name: f.name, base64 }, `กำลังอัปโหลด ${files.length > 1 ? `${i + 1}/${files.length} ` : ''}"${f.name}"…`)
  }
})

async function saveClipSettings(change) {
  try {
    clip = await api(await localApp(), '/api/clip-settings', change)
  } catch (err) {
    setStatus('autoStatus', err.message, 'error')
  }
  renderClipSettings()
}

$('clipArtStyle').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ artStyle: b.dataset.value })
})
$('clipOrientation').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ orientation: b.dataset.value })
})
$('clipPause').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ pause: b.dataset.value })
})
$('clipEngage').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ engage: b.dataset.value })
})
$('clipMotion').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ motion: b.dataset.value })
})
$('clipImageText').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ imageText: b.dataset.value })
})
$('clipAi').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ aiCoverage: b.dataset.value })
})
$('kieTier').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (b && !localBusy()) saveClipSettings({ kieTier: b.dataset.value })
})
$('saveKieKey').addEventListener('click', async () => {
  const key = $('kieKey').value.trim()
  if (!key) return $('kieKeyStatus').textContent = 'วาง Kie API key ก่อนบันทึก'
  try {
    const app = await localApp()
    await api(app, '/api/kie-key', { key })
    $('kieKey').value = ''
    clip = await api(app, '/api/clip-settings')
    renderClipSettings()
  } catch (err) { $('kieKeyStatus').textContent = err.message }
})
$('clipSubtitles').addEventListener('change', (e) => saveClipSettings({ subtitles: e.target.value }))

localApp()
  .then((app) => api(app, '/api/clip-settings'))
  .then((data) => {
    clip = data
    renderClipSettings()
  })
  .catch(() => {})

// ปรับช่วงเงียบของคลิปที่ทำไปแล้ว → ตัดต่อใหม่ต่อทันที
$('retimeAudio').addEventListener('click', async () => {
  if (!confirm('ตัดช่วงเงียบของคลิปนี้ให้ชิดตามที่ตั้งไว้ ย้ายเวลาภาพตาม แล้วตัดต่อใหม่?\n(ของเดิมสำรองไว้ในโฟลเดอร์ 02_audio)')) return
  renderRunning = true
  render()
  setStatus('renderStatus', 'กำลังปรับช่วงเงียบ…', 'busy')
  try {
    const app = await connectApp()
    await api(app, '/api/run', { step: 'retime' })
    await new Promise((resolve, reject) => {
      const timer = setInterval(async () => {
        const r = (await api(app, '/api/state').catch(() => null))?.run
        if (r?.step !== 'retime') return
        $('renderLog').textContent = r.lines.slice(-30).join('\n')
        $('renderLogBox').hidden = !r.lines.length
        if (r.status === 'running') return
        clearInterval(timer)
        if (r.status === 'done') resolve()
        else reject(new Error(r.lines.at(-1) ?? 'ปรับช่วงเงียบไม่สำเร็จ'))
      }, 1500)
    })
    setStatus('renderStatus', 'ปรับช่วงเงียบแล้ว — กำลังตัดต่อใหม่', 'ok')
    renderRunning = false
    $('startRender').disabled = false
    $('startRender').click()
  } catch (err) {
    renderRunning = false
    setStatus('renderStatus', err.message, 'error')
    render()
  }
})

// ── ตัวละครของฉัน — วางรูปด้วย Ctrl+V · ไม่มี = ใช้ตัวละครตาม Blueprint ──
let character = null

function renderCharacter() {
  if (!character) return
  const list = $('charThumbs')
  list.textContent = ''
  for (const p of character.previews) {
    const li = document.createElement('li')
    const del = Object.assign(document.createElement('button'), { type: 'button', textContent: '✕', title: 'ลบรูปนี้' })
    del.setAttribute('aria-label', 'ลบรูปตัวละครนี้')
    del.addEventListener('click', () => charCall('/api/character/image/delete', { name: p.name }))
    li.append(Object.assign(document.createElement('img'), { src: p.dataUrl, alt: 'รูปตัวละคร' }), del)
    list.append(li)
  }
  if (document.activeElement !== $('charDesc')) $('charDesc').value = character.description
  $('charEnabled').checked = character.enabled
  const has = character.images.length || character.description
  $('charEnabled').disabled = !has
  $('charClear').disabled = !has
  $('charHint').textContent = !has
    ? 'ยังไม่ได้ตั้ง — ใช้ตัวละครตาม Blueprint'
    : character.active
      ? `ใช้ตัวละครนี้กับคลิปใหม่ (${character.images.length} รูป${character.description ? ' + คำอธิบาย' : ''}) — บันทึกไว้แล้ว`
      : 'ปิดไว้ — คลิปใหม่ใช้ตัวละครตาม Blueprint (ตัวละครยังบันทึกไว้)'
  $('charHint').className = `hint${character.active ? ' ok' : ''}`
}

async function charCall(path, body) {
  try {
    character = await api(await localApp(), path, body)
  } catch (err) {
    $('charHint').textContent = err.message
    $('charHint').className = 'hint status error'
    return
  }
  renderCharacter()
}

/** ย่อรูปให้ด้านยาวไม่เกิน 1024px ก่อนเก็บ — แนบไป ChatGPT/Flow ได้เร็ว */
async function imageToUpload(file) {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height))
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale))
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png'
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type, quality: 0.92 })).arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { type, base64: btoa(binary) }
}

async function addCharacterFiles(files) {
  const images = [...files].filter((f) => /^image\/(png|jpeg|webp)$/.test(f.type))
  if (!images.length) return false
  $('charHint').textContent = 'กำลังบันทึกรูป…'
  for (const f of images) {
    await charCall('/api/character/image', await imageToUpload(f))
    if (!character?.enabled) await charCall('/api/character', { enabled: true }) // วางรูปใหม่ = ตั้งใจใช้
  }
  return true
}

// Ctrl+V ได้ทั้งในกล่องวางและช่องคำอธิบาย — รูปเป็นรูปตัวละคร ข้อความเป็นคำอธิบาย
for (const el of [$('charPaste'), $('charDesc')]) {
  el.addEventListener('paste', async (e) => {
    const files = [...(e.clipboardData?.files ?? [])]
    if (files.length) {
      e.preventDefault()
      await addCharacterFiles(files)
      return
    }
    if (el === $('charPaste')) {
      const text = e.clipboardData?.getData('text/plain')?.trim()
      if (text) {
        e.preventDefault()
        $('charDesc').value = [$('charDesc').value.trim(), text].filter(Boolean).join('\n')
        await charCall('/api/character', { description: $('charDesc').value, enabled: true })
      }
    }
  })
}
$('charPaste').addEventListener('click', (e) => {
  if (!e.target.closest('label')) $('charPaste').focus()
})
$('charPaste').addEventListener('dragover', (e) => {
  e.preventDefault()
  $('charPaste').classList.add('drag')
})
$('charPaste').addEventListener('dragleave', () => $('charPaste').classList.remove('drag'))
$('charPaste').addEventListener('drop', async (e) => {
  e.preventDefault()
  $('charPaste').classList.remove('drag')
  await addCharacterFiles(e.dataTransfer?.files ?? [])
})
$('charFile').addEventListener('change', async (e) => {
  await addCharacterFiles(e.target.files)
  e.target.value = ''
})
$('charDesc').addEventListener('change', () => charCall('/api/character', { description: $('charDesc').value, ...($('charDesc').value.trim() && { enabled: true }) }))
$('charEnabled').addEventListener('change', (e) => charCall('/api/character', { enabled: e.target.checked }))
$('charClear').addEventListener('click', () => {
  if (confirm('ล้างรูปและคำอธิบายตัวละคร? คลิปใหม่จะกลับไปใช้ตัวละครตาม Blueprint')) charCall('/api/character/clear', {})
})

localApp()
  .then((app) => api(app, '/api/character'))
  .then((data) => {
    character = data
    renderCharacter()
  })
  .catch(() => {})

// ── 🧰 ตรวจความพร้อม — ของในเครื่องถามโปรแกรมในเครื่อง ส่วนการล็อกอินเว็บตรวจจากแท็บเอง ──
const CHECK_ICON = { ok: '✓', missing: '✕', warn: '!', info: 'i' }
let checklistTimer = null

async function pingSite(agent) {
  const tab = await serviceTab(agent, 'find').catch(() => null)
  if (!tab) return { open: false }
  const res = await chrome.tabs.sendMessage(tab.id, { type: 'PING' }).catch(() => null)
  return { open: true, tabId: tab.id, loggedIn: res?.loggedIn ?? null, responds: !!res }
}

function siteCheck(id, label, site, url, need = 'required') {
  if (!site.open) {
    return { id, group: 'บัญชีเว็บ', label, need, status: 'warn', detail: 'ยังไม่ได้เปิดแท็บ — เปิดเพื่อตรวจว่าล็อกอินแล้วหรือยัง', fix: { text: 'เปิดหน้าเว็บ แล้วกดตรวจใหม่', url, urlLabel: 'เปิดหน้าเว็บ ↗' } }
  }
  if (!site.responds) {
    return { id, group: 'บัญชีเว็บ', label, need, status: 'warn', detail: 'แท็บเปิดอยู่แต่ extension ยังไม่ได้เชื่อมกับหน้านี้', fix: { text: 'รีเฟรชแท็บนั้น (F5) แล้วกดตรวจใหม่', focus: site.tabId } }
  }
  if (site.loggedIn === false) {
    return { id, group: 'บัญชีเว็บ', label, need, status: 'missing', detail: 'ยังไม่ได้ล็อกอิน', fix: { text: 'ล็อกอินด้วยบัญชีของคุณเองในแท็บนั้น แล้วกดตรวจใหม่', focus: site.tabId } }
  }
  return { id, group: 'บัญชีเว็บ', label, need, status: site.loggedIn ? 'ok' : 'info', detail: site.loggedIn ? 'ล็อกอินแล้ว' : 'เปิดอยู่ — ตรวจสถานะล็อกอินไม่ได้ ลองดูในแท็บเอง', fix: null }
}

function checkItem(item) {
  const li = document.createElement('li')
  li.className = `check ${item.status}`
  const label = Object.assign(document.createElement('div'), { className: 'label', textContent: item.label })
  label.append(Object.assign(document.createElement('small'), { textContent: item.need === 'required' ? 'จำเป็น' : 'ทางเลือก' }))
  li.append(
    Object.assign(document.createElement('span'), { className: 'icon', textContent: CHECK_ICON[item.status] ?? '', ariaHidden: 'true' }),
    label,
    Object.assign(document.createElement('div'), { className: 'detail', textContent: item.detail ?? '' }),
  )
  li.setAttribute('aria-label', `${item.label}: ${{ ok: 'พร้อม', missing: 'ยังขาด', warn: 'ควรตรวจ', info: 'ข้อมูล' }[item.status]}`)
  const fix = item.fix
  if (fix && item.status !== 'ok') {
    const box = Object.assign(document.createElement('div'), { className: 'fix', textContent: `วิธีแก้: ${fix.text}` })
    if (fix.command) {
      const code = Object.assign(document.createElement('code'), { textContent: fix.command })
      box.append(document.createElement('br'), code)
    }
    const row = Object.assign(document.createElement('div'), { className: 'controls' })
    if (fix.action === 'setupTts') {
      const b = Object.assign(document.createElement('button'), { className: 'primary', textContent: '▶ ติดตั้งให้เลย' })
      b.addEventListener('click', () => runSetupTts(b))
      row.append(b)
    }
    if (fix.url) {
      const b = Object.assign(document.createElement('button'), { className: 'ghost', textContent: fix.urlLabel ?? 'เปิดหน้าดาวน์โหลด ↗' })
      b.addEventListener('click', async () => {
        if (['gemini', 'chatgpt', 'flow'].includes(item.id)) {
          await serviceTab(item.id, 'focus').catch(err => setStatus('checklistStatus', err.message, 'error'))
          return
        }
        const tab = (await chrome.tabs.query({})).find(t => (t.pendingUrl || t.url) === fix.url)
        if (tab) await chrome.tabs.update(tab.id, { active: true })
        else await chrome.tabs.create({ url: fix.url })
      })
      row.append(b)
    }
    if (fix.focus) {
      const b = Object.assign(document.createElement('button'), { className: 'ghost', textContent: 'ไปที่แท็บนั้น' })
      b.addEventListener('click', () => chrome.tabs.update(fix.focus, { active: true }))
      row.append(b)
    }
    if (fix.command) {
      const b = Object.assign(document.createElement('button'), { className: 'ghost', textContent: 'คัดลอกคำสั่ง' })
      b.addEventListener('click', async () => {
        await navigator.clipboard.writeText(fix.command).catch(() => {})
        b.textContent = 'คัดลอกแล้ว ✓'
      })
      row.append(b)
    }
    if (row.childElementCount) box.append(row)
    li.append(box)
  }
  return li
}

async function runSetupTts(button) {
  button.disabled = true
  try {
    const app = await localApp()
    await api(app, '/api/run', { step: 'setupTts' })
    clearInterval(checklistTimer)
    checklistTimer = setInterval(async () => {
      const r = (await api(app, '/api/state').catch(() => null))?.run
      if (r?.step !== 'setupTts') return
      if (r.status === 'running') return setStatus('checklistStatus', `กำลังติดตั้งระบบเสียง… ${r.lines.at(-1) ?? ''}`, 'busy')
      clearInterval(checklistTimer)
      setStatus('checklistStatus', r.status === 'done' ? 'ติดตั้งระบบเสียงเสร็จแล้ว' : `ติดตั้งไม่สำเร็จ: ${r.lines.slice(-3).join(' ')}`, r.status === 'done' ? 'ok' : 'error')
      loadChecklist()
    }, 3000)
  } catch (err) {
    button.disabled = false
    setStatus('checklistStatus', err.message, 'error')
  }
}

async function loadChecklist() {
  setStatus('checklistStatus', 'กำลังตรวจ…', 'busy')
  const items = [
    { id: 'extension', group: 'พื้นฐาน', label: 'Extension Cartoon Auto', need: 'required', status: 'ok', detail: `เวอร์ชัน ${chrome.runtime.getManifest().version}` },
  ]
  const app = await chrome.runtime.sendMessage({ type: 'ENSURE_APP' }).catch((err) => ({ ok: false, error: String(err?.message ?? err) }))
  items.push(
    app?.ok
      ? { id: 'native', group: 'พื้นฐาน', label: 'โปรแกรมในเครื่อง (bridge)', need: 'required', status: 'ok', detail: app.url }
      : {
          id: 'native', group: 'พื้นฐาน', label: 'โปรแกรมในเครื่อง (bridge)', need: 'required', status: 'missing', detail: app?.error ?? 'เปิดไม่ได้',
          fix: { text: `ดับเบิลคลิก ${/Mac/i.test(navigator.platform) ? 'ติดตั้งครั้งแรก (for Mac).command' : 'setup.exe'} ในโฟลเดอร์โปรแกรม Cartoon Auto — ลง Node.js, ffmpeg และเชื่อม Chrome ให้เองทั้งหมด รอจนขึ้นหน้าต่างสรุป แล้วกด ↻ ตรวจใหม่ (ไม่ต้องปิด Chrome)` },
        },
  )
  const useGemini = selectedWriter().agent === 'gemini'
  const [gemini, chat, flow, machine] = await Promise.all([
    useGemini ? pingSite('gemini') : null,
    pingSite('chatgpt'),
    pingSite('flow'),
    app?.ok ? api(app, '/api/checklist').catch((err) => ({ error: err.message })) : null,
  ])
  if (gemini) items.push(siteCheck('gemini', 'Gemini เว็บ (หัวข้อและบท)', gemini, 'https://gemini.google.com/app'))
  items.push(siteCheck('chatgpt', selectedWriter().agent !== 'chatgpt' ? 'ChatGPT (กำกับภาพและคำโพสต์)' : 'ChatGPT (เขียนบท กำกับภาพ)', chat, CHATGPT_URL), siteCheck('flow', 'Google Flow (วาดภาพ 0 credits)', flow, 'https://flow.google.com/'))
  // Kie API ทำงานในเครื่อง — ตรวจว่าตั้ง key แล้ว ไม่ต้องเปิดแท็บเว็บ
  const aiCoverage = clip?.aiCoverage ?? clip?.aiClips
  if (aiCoverage && aiCoverage !== 'off') {
    items.push({ id: 'kie', group: 'ตัวเลือกเสริม', label: `Kie API (แอนิเมชัน ${aiCoverage}% ของเรื่อง)`, need: 'required', status: clip?.kie?.hasKey ? 'ok' : 'missing', detail: clip?.kie?.hasKey ? 'API key พร้อมใช้' : 'ยังไม่มี API key — กรอกในตั้งค่าม้าน้ำ' })
  }
  if (machine?.items) items.push(...machine.items)
  else if (machine?.error) setStatus('checklistStatus', machine.error, 'error')

  const body = $('checklistBody')
  body.textContent = ''
  const order = ['พื้นฐาน', 'บัญชีเว็บ', 'Extension', 'เสียงพากย์', 'โมเดล (ดาวน์โหลดเองอัตโนมัติ)', 'ตัวเลือกเสริม']
  const groups = [...new Set([...order, ...items.map((i) => i.group)])].filter((g) => items.some((i) => i.group === g))
  for (const g of groups) {
    body.append(Object.assign(document.createElement('h3'), { className: 'checkGroup', textContent: g }))
    const ul = Object.assign(document.createElement('ul'), { className: 'checks' })
    // ข้อที่ขาดขึ้นก่อน
    const rank = { missing: 0, warn: 1, info: 2, ok: 3 }
    for (const item of items.filter((i) => i.group === g).sort((a, b) => rank[a.status] - rank[b.status])) ul.append(checkItem(item))
    body.append(ul)
  }
  const missing = items.filter((i) => i.need === 'required' && i.status === 'missing')
  const warns = items.filter((i) => i.status === 'warn')
  const summary = $('checklistSummary')
  summary.hidden = false
  summary.className = `summary ${missing.length ? 'missing' : 'ok'}`
  summary.textContent = missing.length
    ? `ยังขาด ${missing.length} อย่างที่จำเป็น: ${missing.map((i) => i.label).join(', ')}`
    : `พร้อมใช้งาน${warns.length ? ` · มี ${warns.length} ข้อที่ควรดู` : ''}`
  if (!checklistTimer) setStatus('checklistStatus', `ตรวจเมื่อ ${new Date().toLocaleTimeString('th-TH')}`)
}

$('openChecklist').addEventListener('click', () => {
  $('checklist').hidden = false
  $('closeChecklist').focus()
  loadChecklist()
})
$('closeChecklist').addEventListener('click', () => {
  $('checklist').hidden = true
})
$('recheck').addEventListener('click', loadChecklist)

// ── แบนเนอร์สถานะทีมงาน: ตัวละครที่กำลังทำงานตัวใหญ่ + หัวข้อ + แถวทีมงาน (ใช้ข้อมูลรอบเดียวกับรายละเอียด ไม่ถามเพิ่ม) ──
const studioHero = (() => {
  const hero = $('studioHero')
  const actor = $('heroActor')
  const crew = new Map()
  const stickyCrew = new Map()
  let actorId = null
  let pinned = null // { id, until } แผนกที่ผู้ใช้กดดู
  let last = null // ข้อมูลรอบล่าสุด — กดดูแล้วแสดงทันทีโดยไม่ต้องถามโปรแกรมในเครื่องใหม่

  const tips = new Map() // ป้ายหน้าที่ของแต่ละตัว ขึ้นทันทีตอนชี้/โฟกัส (title ของเบราว์เซอร์ขึ้นช้าและไม่บอกหน้าที่)
  // กดสัตว์ในแถบด้านบน → ไปเฉพาะขั้นใน "หรือทำทีละขั้นเอง" (ไม่ไปการ์ดอัตโนมัติ) แม้ขั้นนั้นยังล็อกอยู่
  // เต่ามี 3 ขั้น (1 หัวข้อ · 2 บท · 4 prompt ภาพ) → กดซ้ำเลื่อนไปขั้นถัดไปของเต่า
  const settingTargets = { chatgpt: ['topicSection', 'scriptSection', 'imageSection'], voice: ['voiceSettingsBox', 'voiceSection'], flow: ['flowSection'], meta: ['clipsSection'], edit: ['renderSection'] }
  const stepCursor = {}
  let focusTimer = null
  const focusSetting = (ids) => {
    const list = [ids].flat().map((id) => $(id)).filter((el) => el && !el.hidden)
    if (!list.length) return
    const key = [ids].flat().join()
    const target = list[(stepCursor[key] = ((stepCursor[key] ?? -1) + 1) % list.length)]
    document.querySelectorAll('[data-focused="true"]').forEach((el) => delete el.dataset.focused)
    const owner = target.closest('details')
    if (owner) owner.open = true
    const destination = target
    destination.dataset.focused = 'true'
    clearTimeout(focusTimer)
    focusTimer = setTimeout(() => delete destination.dataset.focused, 2400)
    destination.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  for (const d of DEPARTMENTS) {
    const b = Object.assign(document.createElement('button'), { type: 'button' })
    b.dataset.state = 'offline'
    b.append(portrait(d.id))
    const tip = Object.assign(document.createElement('span'), { className: 'crewTip', role: 'tooltip', id: `crewTip-${d.id}` })
    tip.append(
      Object.assign(document.createElement('b'), { textContent: `${d.animal} · ${d.name}` }),
      Object.assign(document.createElement('span'), { textContent: d.duty ?? d.role }),
      Object.assign(document.createElement('small'), { className: 'crewTipState', textContent: 'สถานะ: ไม่ได้ต่อ' }),
      Object.assign(document.createElement('small'), { textContent: 'กดเพื่อดูงานของแผนกนี้' }),
    )
    b.setAttribute('aria-describedby', tip.id)
    tips.set(d.id, tip)
    const selectAgent = () => {
      pinned = pinned?.id === d.id ? null : { id: d.id, until: Date.now() + 20_000 }
      if (last) update(...last)
      focusSetting(settingTargets[d.id])
    }
    b.addEventListener('click', selectAgent)
    const li = document.createElement('li')
    li.append(b, tip)
    $('heroCrew').append(li)
    crew.set(d.id, b)
    const sticky = Object.assign(document.createElement('button'), { type: 'button', className: 'stickyAgent' })
    sticky.dataset.agent = d.id
    sticky.append(portrait(d.id))
    sticky.addEventListener('click', selectAgent)
    $('agentStickyCrew').append(sticky)
    $('stickyLogo').onclick = () => scrollTo({ top: 0, behavior: 'smooth' })
    stickyCrew.set(d.id, sticky)
  }
  // ── สัตว์ลอย: กล่องของแผนกไหนพาดเส้นกลางจอ → เปลี่ยนเป็นตัวนั้น
  // ใช้ IntersectionObserver เส้นบางที่ 45% ของจอ (ไม่ฟัง scroll และไม่มี rAF ตามกติกาของตกแต่ง)
  const mascot = $('floatMascot')
  let mascotId = null
  // ธีมสีทั้งแผง (ฉากใหญ่ · พื้น · ปุ่ม) = แผนกของกล่องที่เลื่อนมาถึง · อยู่นอกกล่องแผนก (แบนเนอร์/กล่องควบคุม) → แผนกที่กำลังทำงาน
  let leadDept = null
  const applyDept = () => {
    const dept = mascotId ?? leadDept
    if (dept) document.documentElement.dataset.dept = dept
    else delete document.documentElement.dataset.dept
  }
  const onLine = new Set()
  const syncMascot = () => {
    // ซ้อนกันได้ (กล่องในการ์ดอัตโนมัติ) → เลือกตัวที่อยู่ลึกสุดตามลำดับในหน้า
    const hit = [...onLine].filter((el) => !el.hidden).sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).at(-1)
    const id = hit?.dataset.agent && SEA_ASSETS[hit.dataset.agent] ? hit.dataset.agent : null
    mascot.hidden = !id
    if (!id) {
      mascotId = null
      for (const btn of stickyCrew.values()) btn.removeAttribute('aria-current')
      return applyDept()
    }
    if (id === mascotId) return
    mascotId = id
    mascot.dataset.agent = id
    mascot.classList.remove('swap')
    void mascot.offsetWidth // เริ่ม animation เปลี่ยนตัวใหม่ทุกครั้ง
    mascot.classList.add('swap')
    for (const [sid, btn] of stickyCrew) btn.toggleAttribute('aria-current', sid === id)
    applyDept()
  }
  const lineObserver = new IntersectionObserver((entries) => {
    for (const e of entries) e.isIntersecting ? onLine.add(e.target) : onLine.delete(e.target)
    syncMascot()
  }, { rootMargin: '-45% 0px -54% 0px' })
  // เฉพาะขั้นใน "หรือทำทีละขั้นเอง" — การ์ดอัตโนมัติไม่เรียกสัตว์ลอย และไม่เปลี่ยนธีม
  for (const el of document.querySelectorAll('main > section.step[data-agent]')) lineObserver.observe(el)

  // ── ลากสัตว์ลอยไปวางตรงไหนก็ได้ · จำตำแหน่งไว้ในเบราว์เซอร์นี้ · ดับเบิลคลิก = กลับมุมขวาล่าง ──
  const MASCOT_KEY = 'floatMascotPos'
  const placeMascot = (pos) => {
    if (!pos) {
      mascot.style.left = mascot.style.top = mascot.style.right = mascot.style.bottom = ''
      return
    }
    const r = mascot.getBoundingClientRect()
    const w = r.width || 120
    const h = r.height || 160
    // ให้ล้นขอบได้ครึ่งตัว แต่ไม่หลุดจอ
    const x = Math.min(Math.max(pos.x * innerWidth, -w / 2), innerWidth - w / 2)
    const y = Math.min(Math.max(pos.y * innerHeight, 0), innerHeight - h / 2)
    Object.assign(mascot.style, { left: `${x}px`, top: `${y}px`, right: 'auto', bottom: 'auto' })
  }
  let savedPos = null
  try { savedPos = JSON.parse(localStorage.getItem(MASCOT_KEY) ?? 'null') } catch {}
  placeMascot(savedPos)
  let drag = null
  mascot.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    const r = mascot.getBoundingClientRect()
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top }
    mascot.setPointerCapture(e.pointerId)
    mascot.classList.add('dragging')
  })
  mascot.addEventListener('pointermove', (e) => {
    if (!drag) return
    savedPos = { x: (e.clientX - drag.dx) / innerWidth, y: (e.clientY - drag.dy) / innerHeight }
    placeMascot(savedPos)
  })
  const endDrag = () => {
    if (!drag) return
    drag = null
    mascot.classList.remove('dragging')
    try { localStorage.setItem(MASCOT_KEY, JSON.stringify(savedPos)) } catch {}
  }
  mascot.addEventListener('pointerup', endDrag)
  mascot.addEventListener('pointercancel', endDrag)
  mascot.addEventListener('dblclick', () => {
    savedPos = null
    placeMascot(null)
    try { localStorage.removeItem(MASCOT_KEY) } catch {}
  })
  addEventListener('resize', () => placeMascot(savedPos))

  const setActor = (id, state) => {
    if (id !== actorId) {
      actor.replaceChildren(portrait(id))
      actorId = id
    }
    actor.dataset.state = state
    hero.dataset.department = id
  }
  const text = (id, value) => {
    if ($(id).textContent !== value) $(id).textContent = value
  }
  const pauseScene = () => (hero.dataset.hidden = String(document.hidden))
  document.addEventListener('visibilitychange', pauseScene)
  pauseScene()
  // พ้นจอแล้วหยุดเฉพาะภาพ ไม่เพิ่มการถามสถานะ
  const sceneObserver = new IntersectionObserver(([entry]) => {
    hero.dataset.offscreen = String(!entry.isIntersecting)
  })
  sceneObserver.observe(hero)

  // ติดปัญหา → กดแบนเนอร์ไปดูรายละเอียดในกล่องทำคลิปอัตโนมัติ
  hero.querySelector('.heroBanner').addEventListener('click', () => {
    if (hero.dataset.mood !== 'failed') return
    $('autoSection').scrollIntoView({ behavior: 'smooth', block: 'start' })
  })

  function update(agents, auto) {
    last = [agents, auto]
    if (pinned && Date.now() > pinned.until) pinned = null
    const byId = new Map(agents.map((a) => [a.id, { ...DEPARTMENTS.find((d) => d.id === a.id), ...a }]))
    const stageIndex = HANDOFF.findIndex((s) => s.key === auto?.current)
    const stage = HANDOFF[stageIndex]
    const failed = ['failed', 'error'].includes(auto?.status)
    const working = agents.filter((a) => a.state === 'working')
    const waiting = agents.filter((a) => a.state === 'waiting')
    const autoRunning = auto?.status === 'running' && !failed
    // ตัวเอกต้องเป็นตัวเดียวกับที่ขยับในแถวทีมงาน: แผนกของขั้นปัจจุบัน (ถ้ากำลังทำ) > แผนกที่กำลังทำจริง > แผนกของขั้นปัจจุบัน > รอคิว > เต่า
    // เช่นขั้นวาดภาพที่ ChatGPT ทำปกอยู่ — ถ้ายึดแผนกของขั้น ตัวบนจะนิ่งทั้งที่ตัวล่างขยับ
    const stageLead = byId.get(stage?.id)
    const lead = byId.get(pinned?.id) ?? (stageLead?.state === 'working' ? stageLead : null) ?? byId.get(working[0]?.id) ?? stageLead ?? byId.get(waiting[0]?.id) ?? byId.get('chatgpt')
    const who = lead ? `${lead.animal} · ${lead.name}` : ''

    let mood = 'idle'
    let title = 'ทีมงานพร้อมเริ่ม'
    let sub = 'สถานะจะอัปเดตเมื่อทีมเริ่มทำงาน'
    if (pinned && lead) {
      // ดูแผนกที่กดเลือก
      mood = lead.state === 'working' ? 'working' : lead.state === 'waiting' ? 'waiting' : lead.state === 'offline' ? 'offline' : 'idle'
      title = `${lead.animal} · ${lead.name}`
      const t = lead.state === 'working' ? elapsed(lead.since) : ''
      sub = `${lead.role} · ${AGENT_WORD[lead.state] ?? 'ไม่ได้ต่อ'}${lead.doing && lead.doing !== 'ว่าง' ? ` · ${lead.doing}` : ''}${t ? ` · ${t}` : ''}`
    } else if (failed) {
      mood = 'failed'
      title = `ติดปัญหาที่${stage?.label ?? 'ทำคลิปอัตโนมัติ'}`
      sub = 'กดทำคลิปอัตโนมัติอีกครั้งเพื่อทำต่อจากจุดนี้ · ดูรายละเอียดด้านล่าง'
    } else if (auto?.status === 'done') {
      mood = 'done'
      title = 'ทำคลิปเสร็จแล้ว 🎉'
      sub = auto.title ?? ''
    } else if (lead?.state === 'working' || autoRunning) {
      // ทำคลิปอัตโนมัติยังวิ่งอยู่ = ทีมกำลังทำงาน แม้ช่วงสั้นๆ ระหว่างงานที่ยังไม่มีแผนกไหนรับงาน
      mood = 'working'
      title = (lead?.state === 'working' && lead.doing) || auto?.departments?.[stage?.key]?.detail || `${lead?.name ?? 'ทีมงาน'}กำลังทำงาน`
      const t = elapsed(lead.since)
      sub = `${who} กำลังทำงาน${t ? ` · ${t}` : ''}`
    } else if (waiting.length) {
      mood = 'waiting'
      title = 'มีงานรอคิว'
      sub = lead?.doing ?? ''
    } else if (agents.every((a) => a.state === 'offline')) {
      mood = 'offline'
      title = 'ทีมงานยังไม่เข้างาน'
      sub = 'เปิดโปรแกรมในเครื่อง หรือกดรีโหลด extension'
    }
    hero.dataset.mood = mood
    // ภาพและสีตามตัวละครที่แสดง ใช้สถานะเดิม ไม่ถามเพิ่ม
    leadDept = DEPARTMENTS.some(d => d.id === lead?.id) ? lead.id : null
    applyDept()
    setActor(lead?.id ?? 'chatgpt', mood === 'working' ? 'working' : mood === 'waiting' ? 'waiting' : mood === 'offline' ? 'offline' : 'idle')
    text('heroTitle', title)
    text('heroSub', sub)
    const p = auto?.progress
    const step = auto ? `⚡ ${auto.title ?? 'ทำคลิปอัตโนมัติ'}${p?.step ? ` · ขั้น ${p.step}/${p.steps} ${p.label}` : stage ? ` · ${stage.label}` : ''}` : ''
    text('heroStep', step)
    $('heroStep').hidden = !step
    // แถบความคืบหน้ารวม: ระหว่างทำคลิปอัตโนมัติ / หยุดไว้ / เสร็จ
    const pct = auto?.status === 'done' ? 100 : p?.percent
    $('heroProgress').hidden = !auto || pct == null
    if (auto && pct != null) {
      text('heroPct', `${pct}%`)
      setBar('heroProgressBar', 'heroBar', pct)
      if (mood === 'working' && !pinned) sub = [p.count, p.etaSec != null ? `เหลือ ${formatEta(p.etaSec)}` : '', sub].filter(Boolean).join(' · ')
      text('heroSub', sub)
    }
    setBadge(auto)

    for (const [id, b] of crew) {
      const a = byId.get(id)
      const state = Object.hasOwn(AGENT_WORD, a?.state) ? a.state : 'offline'
      const sticky = stickyCrew.get(id)
      b.dataset.state = state
      b.dataset.failed = String(failed && stage?.id === id)
      if (id === lead?.id && (pinned || (mood !== 'idle' && mood !== 'offline'))) b.setAttribute('aria-current', 'true')
      else b.removeAttribute('aria-current')
      const label = `${a?.animal ?? ''} · ${a?.name ?? id}: ${AGENT_WORD[state]}${a?.doing ? ` · ${a.doing}` : ''}`
      b.setAttribute('aria-label', label)
      sticky.dataset.state = state
      sticky.dataset.failed = b.dataset.failed
      sticky.setAttribute('aria-label', `${label} · กดเพื่อไปตั้งค่า`)
      if (id === lead?.id && (pinned || (mood !== 'idle' && mood !== 'offline'))) sticky.setAttribute('aria-current', 'true')
      else sticky.removeAttribute('aria-current')
      const tipState = tips.get(id)?.querySelector('.crewTipState')
      const stateLine = `สถานะ: ${b.dataset.failed === 'true' ? 'มีปัญหา' : AGENT_WORD[state]}${a?.doing && a.doing !== AGENT_WORD[state] ? ` · ${a.doing}` : ''}`
      if (tipState && tipState.textContent !== stateLine) tipState.textContent = stateLine
    }

  }
  return { update }
})()

// ── ใครทำอะไรอยู่ — ถามโปรแกรมในเครื่องทุก 3 วิ เฉพาะตอนแผงเปิดอยู่ (อ่านสถานะในหน่วยความจำ ไม่กวนงาน) ──
let agentApp = null
let agentFailAt = 0
let sawAutoRunning = false // รอบก่อนมีทำคลิปอัตโนมัติวิ่งอยู่ไหม — ใช้จับจังหวะที่งานจบ
let agentRefreshing = false

async function refreshAgents() {
  if (document.hidden || agentRefreshing) return
  agentRefreshing = true
  try {
    if (!agentApp) {
      if (Date.now() - agentFailAt < 30_000) return // โปรแกรมในเครื่องยังไม่เปิด — ไม่ต้องถามถี่
      agentApp = await chrome.runtime.sendMessage({ type: 'ENSURE_APP' }).then((a) => (a?.ok ? a : null)).catch(() => null)
      if (!agentApp) agentFailAt = Date.now()
    }
    const data = agentApp ? await api(agentApp, '/api/agents').catch(() => null) : null
    if (!data && agentApp) {
      agentApp = null
      agentFailAt = Date.now()
    }
    const agents = data?.agents ?? [
      { id: 'chatgpt', name: 'ChatGPT', role: 'เขียนบท · กำกับภาพ', state: 'offline', doing: 'โปรแกรมในเครื่องยังไม่เปิด' },
      { id: 'flow', name: 'Google Flow', role: 'วาดภาพ', state: 'offline', doing: 'โปรแกรมในเครื่องยังไม่เปิด' },
      { id: 'meta', name: 'ม้าน้ำ · Kie API', role: 'ทำแอนิเมชัน', state: 'offline', doing: 'โปรแกรมในเครื่องยังไม่เปิด' },
      { id: 'voice', name: 'เสียงพากย์', role: 'ในเครื่อง', state: 'offline', doing: '' },
      { id: 'edit', name: 'ตัดต่อ', role: 'ในเครื่อง', state: 'offline', doing: '' },
    ]
    // งานที่แผงสั่งเว็บตรงๆ ไม่ผ่านคิว → เติมจากสถานะของแผง
    const chat = agents.find((a) => a.id === 'chatgpt')
    if (busy && !writerRequest && chat && chat.state !== 'working') Object.assign(chat, { state: 'working', doing: 'แผงข้างกำลังถาม ChatGPT' })
    const flowAgent = agents.find((a) => a.id === 'flow')
    if (flowRunning && flowAgent && flowAgent.state !== 'working') Object.assign(flowAgent, { state: 'working', doing: 'แผงข้างกำลังสั่ง Flow' })

    // ใช้ผลที่แผงได้รับอยู่แล้ว เพื่อคงป้ายปัญหาหลังงานหยุด ไม่ถามเพิ่ม
    const finished = agentAutopilot?.title === S.autoTitle && ['failed', 'error', 'done', 'stopped'].includes(agentAutopilot?.status) ? agentAutopilot : null
    if (!document.hidden) {
      studioHero.update(agents, data?.autopilot ?? finished)
    }
    if (data) {
      const nowRunning = data.autopilot?.status === 'running'
      if (sawAutoRunning && !nowRunning && !autoRunning && agentApp) {
        const a = await api(agentApp, '/api/autopilot').catch(() => null)
        if (a?.status?.status === 'done') showFinishedVideo(agentApp, a.slug, { once: true }).then((shown) => shown && scrollToAutoButton()).catch(() => {})
        else if (a?.status) setResume(a.status, a.last)
      }
      sawAutoRunning = nowRunning
    }
  } finally {
    agentRefreshing = false
  }
}
setInterval(refreshAgents, 3000)
document.addEventListener('visibilitychange', refreshAgents)
refreshAgents()

// แถว agent ลอยติดขอบบนเมื่อเลื่อนจนแบนเนอร์พ้นจอ — ปุ่มแต่ละตัวไปยัง setting ของตัวเอง
{
  const hero = $('studioHero')
  const sticky = $('agentSticky')
  const syncSticky = () => {
    sticky.hidden = hero.getBoundingClientRect().bottom > 0
    // แถบ "ผลิตครั้งต่อไป" ค้างใต้แถว agent ลอย (ไม่ถูกบัง)
    document.documentElement.style.setProperty('--prodnext-top', sticky.hidden ? '0px' : `${sticky.offsetHeight}px`)
  }
  addEventListener('scroll', syncSticky, { passive: true })
  addEventListener('resize', syncSticky, { passive: true })
  syncSticky()
}

// คลังวิดีโอ
async function openLibrary() {
  $('library').hidden = false
  $('closeLibrary').focus()
  await loadLibrary()
}

let libraryVideos = []
let libraryApp = null

async function loadLibrary() {
  const list = $('videoList')
  setStatus('libraryStatus', 'กำลังโหลดรายการวิดีโอ…', 'busy')
  try {
    libraryApp = await localApp()
    libraryVideos = (await api(libraryApp, '/api/videos')).videos
    setStatus('libraryStatus', libraryVideos.length ? `${libraryVideos.length} เรื่อง · เรียงจากล่าสุด · กดปกเพื่อดูและจัดการ` : 'ยังไม่มีวิดีโอ — สร้างวิดีโอในขั้นที่ 6 ก่อน')
    renderShelf()
  } catch (err) {
    list.textContent = ''
    setStatus('libraryStatus', err.message, 'error')
  }
}

const libEl = (tag, props = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('aria-') || key.startsWith('data-')) node.setAttribute(key, value)
    else node[key] = value
  }
  node.append(...children)
  return node
}

/** ปกหนึ่งเล่ม — ไม่มีปกใช้ภาพช็อตแทน ไม่มีภาพเลยแสดงชื่อเรื่อง */
function bookCover(app, video, { seconds, button = true } = {}) {
  const node = libEl(button ? 'button' : 'div', button ? { type: 'button', className: 'book' } : { className: 'book' })
  if (video.thumb) {
    node.style.setProperty('--thumb', `url("${mediaUrl(app, video.thumb)}")`)
    node.append(libEl('img', { src: mediaUrl(app, video.thumb), alt: '', loading: 'lazy' }))
  } else {
    node.append(libEl('span', { className: 'noCover', textContent: video.title }))
  }
  if (seconds != null) node.append(libEl('span', { className: 'dur', textContent: fmtDuration(seconds) }))
  return node
}

/** แบ่งเล่มเป็นแถวตามความกว้างแผง — แต่ละแถวมีแผ่นไม้ของตัวเอง */
function renderShelf() {
  const list = $('videoList')
  if (!libraryApp) return
  const width = list.clientWidth || 380
  const cols = Math.max(2, Math.min(6, Math.floor((width - 20) / 118)))
  list.style.setProperty('--cols', cols)
  list.textContent = ''
  for (let i = 0; i < libraryVideos.length; i += cols) {
    const row = libraryVideos.slice(i, i + cols)
    const books = libEl('div', { className: 'shelfBooks' })
    const labels = libEl('div', { className: 'shelfLabels', 'aria-hidden': 'true' })
    for (const video of row) {
      const file = video.files.find((f) => f.main) ?? video.files[0]
      const book = bookCover(libraryApp, video, { seconds: file?.seconds })
      book.setAttribute('aria-label', `${video.title} · ยาว ${fmtDuration(file?.seconds)}`)
      book.title = video.title
      book.addEventListener('click', () => openBookSheet(libraryApp, video, book))
      books.append(book)
      labels.append(libEl('span', { textContent: video.title }))
    }
    list.append(libEl('li', { className: 'shelfRow' }, books, libEl('div', { className: 'plank', 'aria-hidden': 'true' }), labels))
  }
}
new ResizeObserver(() => {
  if (!$('library').hidden && libraryVideos.length) renderShelf()
}).observe($('videoList'))

let bookReturnFocus = null

/** คัดลอกข้อความ แล้วเปลี่ยนป้ายปุ่มชั่วครู่ให้รู้ว่าคัดลอกแล้ว */
async function copyText(button, text) {
  try {
    await navigator.clipboard.writeText(text)
    const label = button.textContent
    button.textContent = '✓ คัดลอกแล้ว'
    button.classList.add('copied')
    setTimeout(() => {
      button.textContent = label
      button.classList.remove('copied')
    }, 1500)
  } catch {
    setStatus('libraryStatus', 'คัดลอกไม่ได้ — ลองกดอีกครั้ง', 'error')
  }
}

/** ชื่อคลิป · คำบรรยาย · แฮชแท็ก สำหรับโพสต์ — กด copy ทีละส่วน หรือคัดลอกคำบรรยาย + แฮชแท็กพร้อมกัน */
function postSection(app, video) {
  const el = libEl
  const box = el('section', { className: 'postBox', 'aria-label': 'ข้อความสำหรับโพสต์' })
  const item = (label, value, copyLabel = 'คัดลอก') => {
    const btn = el('button', { type: 'button', className: 'ghost', textContent: copyLabel })
    btn.addEventListener('click', () => copyText(btn, value))
    return el('div', { className: 'postItem' }, el('div', {}, el('span', { className: 'k', textContent: label }), el('div', { className: 'v', textContent: value })), btn)
  }
  const status = el('p', { className: 'hint', textContent: '' })
  const generate = el('button', { type: 'button', className: video.post ? 'ghost' : 'primary', textContent: video.post ? '↻ คิดใหม่' : '✨ คิดชื่อคลิป + คำบรรยาย' })
  generate.addEventListener('click', async () => {
    if (localBusy()) return (status.textContent = 'มีงานอื่นทำอยู่ — รอให้เสร็จก่อน')
    generate.disabled = true
    status.textContent = 'ChatGPT กำลังคิดชื่อคลิปและคำบรรยายจากบท…'
    try {
      const { id } = await api(app, '/api/videos/post', { slug: video.slug })
      chrome.runtime.sendMessage({ type: 'WAKE' }).catch(() => {})
      for (;;) {
        await new Promise((r) => setTimeout(r, 2500))
        const r = await api(app, `/api/videos/post?id=${encodeURIComponent(id)}`)
        if (['queued', 'running'].includes(r.status)) continue
        if (r.status !== 'done') throw new Error(r.error ?? 'คิดไม่สำเร็จ')
        video.post = r.post
        box.replaceWith(postSection(app, video))
        return
      }
    } catch (err) {
      status.textContent = `คิดไม่สำเร็จ: ${err.message}`
      generate.disabled = false
    }
  })

  box.append(el('h3', {}, el('span', { textContent: '📝 ข้อความสำหรับโพสต์' }), generate))
  const post = video.post
  if (!post) {
    box.append(el('p', { className: 'hint', textContent: 'ให้ ChatGPT คิดชื่อคลิป 3 แบบ คำบรรยาย และแฮชแท็กจากบทของคลิปนี้ แล้วกดคัดลอกไปวางใน TikTok / YouTube / Reels' }), status)
    return box
  }
  const tags = post.hashtags.join(' ')
  post.titles.forEach((t, i) => box.append(item(`ชื่อคลิป ${i + 1}`, t)))
  box.append(item('คำบรรยาย', post.description), item('แฮชแท็ก', tags))
  const all = el('button', { type: 'button', className: 'primary', textContent: '📋 คัดลอกคำบรรยาย + แฮชแท็ก' })
  all.addEventListener('click', () => copyText(all, `${post.description}\n\n${tags}`))
  box.append(all, status)
  return box
}

function closeBookSheet() {
  $('bookSheet').hidden = true
  bookReturnFocus?.focus?.()
  bookReturnFocus = null
}
$('bookSheet').addEventListener('click', (e) => e.target === $('bookSheet') && closeBookSheet())

/** แผ่นรายละเอียดของเล่มที่กด: ปก ชื่อ ข้อมูลไฟล์ เวอร์ชัน และปุ่มจัดการทั้งหมด */
function openBookSheet(app, video, opener) {
  const el = libEl
  let file = video.files.find((f) => f.main) ?? video.files[0]
  bookReturnFocus = opener
  const cover = bookCover(app, video, { seconds: file.seconds, button: false })
  const dur = cover.querySelector('.dur')
  const meta = el('p', { className: 'meta' })
  const updateMeta = () => {
    meta.textContent = `${fmtDate(file.createdAt)} · ${file.mb} MB · ภาพ ${video.images}${video.shots ? `/${video.shots}` : ''} ช็อต`
    if (dur) dur.textContent = fmtDuration(file.seconds)
  }
  updateMeta()
  const info = el('div', {}, el('h2', { id: 'bookSheetTitle', textContent: video.title }), meta)
  const body = el('div', {})
  if (video.files.length > 1) {
    const select = el('select', { title: 'เลือกเวอร์ชัน' })
    select.setAttribute('aria-label', 'เลือกเวอร์ชันของวิดีโอ')
    for (const [i, f] of video.files.entries()) select.append(new Option(`${f.main ? 'ไฟล์หลัก' : f.name} · ${fmtDuration(f.seconds)} · ${f.mb} MB`, i))
    select.value = String(video.files.indexOf(file))
    select.addEventListener('change', () => {
      file = video.files[Number(select.value)]
      updateMeta()
    })
    info.append(select)
  }

  const btn = (text, className, onClick, title) => {
    const b = el('button', { type: 'button', className, textContent: text, title: title ?? '' })
    const name = text.startsWith('▶') ? 'play' : text.startsWith('📂') ? 'folder' : text.startsWith('🗑') ? 'trash' : text.startsWith('🖼') ? 'image' : text.startsWith('⬇') ? 'download' : 'edit'
    setIconLabel(b, name, text === '📂' ? 'เปิดโฟลเดอร์' : text)
    b.addEventListener('click', onClick)
    return b
  }
  const act = async (fn) => {
    try {
      await fn()
    } catch (err) {
      setStatus('libraryStatus', err.message, 'error')
    }
  }

  body.append(
    el(
      'div',
      { className: 'controls' },
      btn('▶ ดู', 'primary', () => {
        closeBookSheet()
        showVideoModal(app, video, file, { success: false })
      }),
      btn('✎ แก้ไข', 'ghost', () => act(async () => {
        await openProject(app, video.slug)
        closeBookSheet()
        $('library').hidden = true
      }), 'เปิดเรื่องนี้ในแผง แก้บท เสียง ภาพ แล้วสร้างวิดีโอใหม่'),
      btn('✏️ เปลี่ยนชื่อ', 'ghost', () => act(async () => {
        const title = prompt('ชื่อเรื่องใหม่', video.title)?.trim()
        if (!title || title === video.title) return
        const res = await api(app, '/api/videos/rename', { slug: video.slug, title })
        if (S.selected?.title === video.title) {
          S.selected = { ...S.selected, title: res.title }
          S.topics = S.topics.map((t) => (t.title === video.title ? { ...t, title: res.title } : t))
          await save()
          render()
        }
        closeBookSheet()
        await loadLibrary()
        setStatus('libraryStatus', `เปลี่ยนชื่อเป็น "${res.title}" แล้ว`, 'ok')
      })),
      btn('⬇ ดาวน์โหลดวิดีโอ', 'ghost', () => act(() => downloadVideo(app, file, video.title, (t) => setStatus('libraryStatus', t, t ? 'busy' : ''))), 'บันทึกวิดีโอเป็นชื่อเรื่อง'),
      ...(video.cover ? [btn('🖼 ดาวน์โหลดปก', 'ghost', () => act(() => downloadCover(app, video.cover, video.title)), 'บันทึกภาพปกคลิป (cover.png)')] : []),
      btn(video.cover ? '🖼 สร้างปกใหม่' : '🖼 สร้างปก', 'ghost', () => act(async () => {
            if (localBusy()) throw new Error('มีงานอื่นทำอยู่ — รอให้เสร็จก่อน')
            if (video.cover && !confirm('สร้างปกใหม่แบบ YouTube thumbnail? ปกเดิมจะถูกแทนที่')) return
            closeBookSheet()
            await makeCover(app, video.slug, (text) => setStatus('libraryStatus', text, 'busy'))
            setStatus('libraryStatus', `ได้ภาพปกของ "${video.title}" แล้ว`, 'ok')
            closeBookSheet()
        await loadLibrary()
          }), 'ให้ Google Flow สร้างภาพปกคลิปจากเนื้อเรื่อง (แนวเดียวกับคลิป)'),
      btn('📂', 'ghost', () => act(() => api(app, '/api/videos/reveal', { slug: video.slug, file: file.name })), 'เปิดโฟลเดอร์ของไฟล์นี้'),
      btn('🗑 ลบไฟล์นี้', 'danger', () => act(async () => {
        if (!confirm(`ลบวิดีโอ "${file.main ? 'ไฟล์หลัก' : file.name}" ของเรื่อง "${video.title}"?\n\nไฟล์จะถูกย้ายไปที่ projects/_trash (กู้คืนได้)`)) return
        await api(app, '/api/videos/delete', { slug: video.slug, file: file.name })
        closeBookSheet()
        await loadLibrary()
        setStatus('libraryStatus', 'ย้ายวิดีโอไปถังขยะแล้ว (projects/_trash)', 'ok')
      })),
      btn('🗑 ลบทั้งเรื่อง', 'danger', () => act(async () => {
        if (!confirm(`ลบทั้งเรื่อง "${video.title}"?\n\nบท เสียง ภาพ และวิดีโอทุกเวอร์ชันจะถูกย้ายไปที่ projects/_trash (กู้คืนได้)`)) return
        await api(app, '/api/videos/delete', { slug: video.slug, wholeProject: true })
        if (S.selected?.title === video.title) {
          Object.assign(S, { selected: null, script: null })
          await save()
          render()
        }
        closeBookSheet()
        await loadLibrary()
        setStatus('libraryStatus', `ย้าย "${video.title}" ไปถังขยะแล้ว (projects/_trash)`, 'ok')
      })),
    ),
  )

  const close = el('button', { type: 'button', className: 'primary sheetClose', textContent: 'ปิด' })
  close.addEventListener('click', closeBookSheet)
  $('bookSheetBody').replaceChildren(el('div', { className: 'sheetHead' }, cover, info), body, postSection(app, video), close)
  $('bookSheet').hidden = false
  close.focus()
}

$('openLibrary').addEventListener('click', openLibrary)
// โหมดโพสต์อัตโนมัติ (แผนกนกนางนวล) — หน้าจอแยก ใช้ api()/localApp() ตัวเดียวกับคลังวิดีโอ
// ห่อ try — หน้าจอโพสต์มีปัญหาเมื่อไรต้องไม่ทำให้ส่วนอื่นของแผงข้างหยุดทำงาน
try {
  const postingView = initPosting({ api, localApp })
  $('openPosting').addEventListener('click', () => postingView.open())
} catch (err) {
  console.error('[posting] เปิดหน้าจอโพสต์อัตโนมัติไม่ได้', err)
  $('openPosting').hidden = true
}
$('closeLibrary').addEventListener('click', () => {
  $('library').hidden = true
})

// ── คลังเสียง: เลือกเสียงที่ใช้ + เทรนเสียงใหม่ ──
// pendingChoice: เลือก ElevenLabs ในรายการแล้วแต่ยังไม่ได้ใส่ Voice ID — โชว์ไว้ในช่องเลือกก่อน ยังไม่บันทึกลง config
const V = { voices: [], selected: null, choice: null, pendingChoice: null, edge: null, gemini: null, elevenlabs: null, training: null, epochs: 40, loaded: false }
const NEW_VOICE = '__new__'
const STATUS_TEXT = { draft: 'ยังไม่เทรน', training: 'หยุดกลางคัน', failed: 'เทรนไม่สำเร็จ' }
let uploading = false

async function localApp() {
  const app = await chrome.runtime.sendMessage({ type: 'ENSURE_APP' })
  if (!app?.ok) throw new Error(app?.error ?? 'เปิดโปรแกรมในเครื่องไม่สำเร็จ')
  return app
}

async function loadVoices(app) {
  Object.assign(V, await api(app, '/api/voices'), { loaded: true })
  render()
}

function renderVoices() {
  const pick = $('voicePick')
  const target = $('trainTarget')
  const keepTarget = target.value
  pick.textContent = ''
  target.textContent = ''
  if (!V.loaded) pick.append(new Option('กำลังเชื่อมโปรแกรมในเครื่อง…', ''))
  // ช่องเลือกเสียงรวมทุกแหล่ง ค่าเป็น "<engine>:<id>"
  const group = (label) => Object.assign(document.createElement('optgroup'), { label })
  for (const v of V.voices) {
    const vox = V.voxcpm?.voices?.find((x) => x.id === v.id)
    target.append(new Option(`${v.label}${vox ? '' : ' — ยังไม่มีคลิปเสียง'}`, v.id))
  }
  // VoxCPM2 — โคลนเสียงของเราจากคลิปต้นแบบ อ่านไทยแม่นกว่า (ไม่ต้องเทรน)
  if (V.voxcpm?.voices?.length) {
    const g = group(`VoxCPM2 — เสียงของเรา อ่านแม่นกว่า${V.voxcpm.ready ? '' : ' (ยังไม่ได้ติดตั้ง)'}`)
    for (const v of V.voxcpm.voices) {
      const opt = new Option(`${v.label} · VoxCPM2`, `voxcpm:${v.id}`)
      opt.disabled = !V.voxcpm.ready
      g.append(opt)
    }
    pick.prepend(g)
  }
  // VoxCPM2 ที่เครื่องการ์ดจอแรง (คิว) — เครื่องนี้การ์ดอ่อน/รันไม่ได้ ส่งไปพากย์ที่เครื่องอื่น ปิดอยู่ก็เลือกได้ งานรอคิว
  // ยังไม่เปิดบริการให้ลูกค้า (ใช้เองบนเครื่อง 24hrs) — แสดงเฉพาะเครื่องที่มีเครื่องพากย์มาเชื่อมแล้ว และติดป้ายไว้ ลูกค้าจะได้ไม่เลือก
  const remote = V.voxcpmRemote
  if (V.voxcpm?.voices?.length && (remote?.seen || V.choice?.startsWith('voxcpm-remote:'))) {
    const where = remote?.name ? `${remote.name}${remote.gpu ? ` · ${remote.gpu}` : ''}` : 'เครื่องการ์ดจอแรง'
    const g = group(`VoxCPM2 — พากย์ที่ ${where} (ยังไม่เปิดบริการ · ${remote?.online ? 'ออนไลน์' : 'ปิดอยู่ งานจะรอคิวจนเปิด'})`)
    for (const v of V.voxcpm.voices) g.append(new Option(`${v.label} · VoxCPM2 ส่งไปพากย์ (ยังไม่เปิดบริการ)`, `voxcpm-remote:${v.id}`))
    pick.prepend(g)
  }
  if (V.edge) {
    // พากย์ไทย: ซ่อนเสียงอังกฤษล้วน — อ่านไทยไม่ออก (Microsoft ไม่ส่งเสียงกลับมา) · พากย์อังกฤษ: แสดงครบทุกเสียง
    // พากย์จีน: แสดงเสียงจีน + หลายภาษา · พากย์ไทย: ไทย + หลายภาษา · อังกฤษ: ทุกกลุ่มยกเว้นจีน
    const vlang = S.language ?? V.language
    const EDGE_GROUPS = vlang === 'zh'
      ? [['chinese', 'Edge — เสียงจีน'], ['multi', 'Edge — หลายภาษา']]
      : [
          ['thai', 'Edge — เสียงไทย'],
          ['multi', 'Edge — หลายภาษา (พากย์ไทยและอังกฤษได้)'],
          ...(vlang === 'en' ? [['english', 'Edge — อังกฤษ']] : []),
        ]
    for (const [key, label] of EDGE_GROUPS) {
      const voices = V.edge.voices.filter((v) => (v.group ?? 'english') === key)
      if (!voices.length) continue
      const g = group(label)
      for (const v of voices) {
        const opt = new Option(v.label, `edge:${v.id}`)
        opt.disabled = !V.edge.ready
        g.append(opt)
      }
      pick.append(g)
    }
  }
  if (V.gemini) {
    const g = group(`Gemini — ออนไลน์${V.gemini.hasKey ? '' : ' (ต้องใส่ API key)'}`)
    for (const v of V.gemini.voices) g.append(new Option(v.label, `gemini:${v.id}`))
    pick.append(g)
  }
  // ElevenLabs ไม่มีรายการเสียงให้เลือก — มีช่องเดียว แล้วใส่ Voice ID ของเสียงที่โคลนไว้ในช่องด้านล่าง
  const el = V.elevenlabs
  if (el) {
    const g = group('ElevenLabs — เสียงโคลนในบัญชีของคุณ')
    g.append(new Option(el.voiceId ? `${el.voiceName || el.voiceId} · ElevenLabs` : 'ElevenLabs · ใส่ Voice ID…', `elevenlabs:${el.voiceId ?? ''}`))
    pick.append(g)
  }
  const shown = V.pendingChoice ?? V.choice
  const choiceShown = !shown || [...pick.options].some((o) => o.value === shown)
  if (shown && choiceShown) pick.value = shown
  const [engine, pickedId] = pick.value.split(/:(.*)/)
  $('voiceNote').textContent = {
    'my-voice': 'ปรับได้ทั้งอารมณ์และความเร็ว · ใช้การ์ดจอ',
    voxcpm: 'อ่านไทย ตัวเลข คำอังกฤษได้แม่นที่สุด · เลือกอารมณ์และความเร็วได้ · ใช้การ์ดจอ (ฟังตัวอย่างครั้งแรกรอโหลดโมเดล ~30 วิ)',
    'voxcpm-remote': remote?.online
      ? `(ยังไม่เปิดบริการ) เสียงเดียวกับ VoxCPM2 แต่พากย์ที่ ${remote.name ?? 'เครื่องการ์ดจอแรง'} · ไม่ใช้การ์ดจอเครื่องนี้ (ฟังตัวอย่างรอ ~1 นาที)`
      : `(ยังไม่เปิดบริการ) พากย์ที่ ${remote?.name ?? 'เครื่องการ์ดจอแรง'} ซึ่งปิดอยู่ — ทำคลิปได้ ขั้นเสียงจะรอคิวจนเครื่องนั้นเปิด แล้วพากย์ส่งกลับเอง`,
    edge: 'ปรับได้แค่ความเร็ว (Edge ไม่มีอารมณ์เสียงภาษาไทย) · เร็วมาก ไม่ใช้การ์ดจอ',
    gemini: `อารมณ์และความเร็วส่งเป็นคำสั่งให้ Gemini · โควตาฟรีจำกัดต่อวัน · รุ่น ${V.gemini?.model ?? ''}`,
    elevenlabs: el?.model === 'eleven_v3'
      ? 'อารมณ์และความเร็วใช้ค่าที่ตั้งไว้กับเสียงบน ElevenLabs · ไม่ใช้การ์ดจอ · ใช้เครดิตตามจำนวนตัวอักษร'
      : 'ปรับความเร็วได้ 0.7–1.2 (ถ้ารุ่นนี้ไม่รับ ระบบใช้ค่าของเสียงบน ElevenLabs แทน) · อารมณ์ใช้ค่าที่ตั้งไว้กับเสียง · ใช้เครดิตตามจำนวนตัวอักษร',
  }[engine] ?? ''
  // เสียงที่ตั้งไว้เป็นอังกฤษล้วนแต่ตอนนี้พากย์ไทย → ขั้นเสียงจะใช้ Niwat แทนให้เอง บอกให้รู้
  if (!choiceShown) {
    $('voiceNote').textContent = V.choice.startsWith('my-voice:')
      ? 'เสียงที่ตั้งไว้เป็นระบบเสียงแบบเดิมที่เลิกใช้แล้ว — เลือกเสียง VoxCPM2 จากรายการ'
      : `เสียงที่ตั้งไว้ (${V.choice.split(':').pop()}) พากย์ไทยไม่ได้ — ระบบจะใช้ Niwat แทน หรือเลือกเสียงใหม่จากรายการ`
  }
  $('geminiKeyRow').hidden = !(engine === 'gemini' && !V.gemini?.hasKey)
  renderEleven(engine)
  $('previewVoice').hidden = !V.loaded || !engine || engine === 'my-voice' || (engine === 'elevenlabs' && !pickedId)
  target.prepend(new Option('＋ สร้างเสียงใหม่', NEW_VOICE))
  target.value = [...target.options].some((o) => o.value === keepTarget) ? keepTarget : NEW_VOICE

  const locked = busy || localBusy() || uploading
  pick.disabled = locked || !V.loaded
  target.disabled = locked
  const isNew = target.value === NEW_VOICE
  $('newVoiceRow').hidden = !isNew
  $('newVoiceName').disabled = locked

  const voice = V.voices.find((v) => v.id === target.value)
  // เสียงที่ทำกับ VoxCPM2 แล้ว → แสดงข้อความอ้างอิงให้แก้ได้
  const voxVoice = V.voxcpm?.voices?.find((v) => v.id === target.value)
  $('voxRefBox').hidden = !voxVoice?.refText
  if (voxVoice?.refText && document.activeElement !== $('voxRefText')) $('voxRefText').value = voxVoice.refText
  $('useVoxcpm').disabled = locked || !V.voxcpm?.ready

  const raw = voice?.raw ?? []
  const newest = [...raw].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))[0]
  $('useVoxcpm').textContent = voxVoice?.refSource ? '⚡ สร้างเสียงใหม่จากไฟล์นี้' : '⚡ สร้างเสียงจากไฟล์นี้'
  $('useVoxcpm').disabled = locked || !V.voxcpm?.ready || !raw.length
  // เสียงอ้างอิงทำจากไฟล์เก่า แต่ผู้ใช้อัปโหลดไฟล์ใหม่แล้ว → เตือนให้กดใหม่
  const staleRef = voxVoice?.refSource && newest && newest.name !== voxVoice.refSource
  $('voxRefLabel').textContent = staleRef
    ? `⚠️ เสียงอ้างอิงยังเป็นไฟล์เก่า (${voxVoice.refSource}) — กด ⚡ อีกครั้งเพื่อใช้ไฟล์ใหม่ ${newest.name}`
    : `ข้อความที่พูดในคลิปอ้างอิง${voxVoice?.refSource ? ` (${voxVoice.refSource})` : ''} — แก้ให้ตรงทุกคำ (ไม่ตรง = เสียงที่ได้เพี้ยน)`
  const list = $('trainFileList')
  list.textContent = ''
  for (const f of voice?.raw ?? []) {
    const li = document.createElement('li')
    const del = Object.assign(document.createElement('button'), { type: 'button', title: 'เอาไฟล์นี้ออก' })
    del.setAttribute('aria-label', `เอาไฟล์ ${f.name} ออก`)
    del.dataset.icon = 'close'
    del.disabled = locked
    del.addEventListener('click', () => removeTrainFile(voice.id, f.name))
    li.append(Object.assign(document.createElement('span'), { textContent: `${f.name} · ${f.seconds ? `${Math.round(f.seconds)} วินาที` : `${f.mb} MB`}` }), del)
    list.append(li)
  }

  $('trainFiles').disabled = locked
}

$('voicePick').addEventListener('change', async (e) => {
  const [engine, id] = e.target.value.split(/:(.*)/)
  const label = e.target.selectedOptions[0]?.text ?? id
  $('previewAudio').hidden = true
  V.pendingChoice = null
  // ElevenLabs ที่ยังไม่มี Voice ID → แค่เปิดช่องให้กรอก ยังไม่เปลี่ยนเสียงที่ใช้จริง
  if (engine === 'elevenlabs' && !id) {
    V.pendingChoice = e.target.value
    setStatus('voicePickStatus', 'ใส่ API key และ Voice ID ด้านล่าง แล้วกด "ตรวจและใช้เสียงนี้"')
    render()
    return $('elevenVoiceId').focus()
  }
  try {
    const { choice } = await api(await localApp(), '/api/voices/select', { engine, id })
    V.choice = choice
    setStatus('voicePickStatus', `ใช้เสียง: ${label}`, 'ok')
  } catch (err) {
    setStatus('voicePickStatus', err.message, 'error')
  }
  render()
})

$('previewVoice').addEventListener('click', async () => {
  const [engine, id] = $('voicePick').value.split(/:(.*)/)
  $('previewVoice').disabled = true
  setStatus('voicePickStatus', 'กำลังสร้างเสียงตัวอย่าง…', 'busy')
  try {
    const app = await localApp()
    // ใช้ประโยคแรกของบทจริงถ้ามี จะได้ฟังคำที่จะใช้ในคลิป
    const firstLine = S.script?.text.split('\n').map((l) => l.trim()).find(Boolean)
    // เสียงอังกฤษล้วนอ่านบทไทยไม่ออก → ให้โปรแกรมในเครื่องใช้ประโยคตัวอย่างภาษาอังกฤษแทน
    const englishOnly = engine === 'edge' && V.edge?.voices.find((v) => v.id === id)?.readsThai === false
    const text = englishOnly && /[฀-๿]/.test(firstLine ?? '') ? undefined : firstLine
    const { url } = await api(app, '/api/voices/preview', { engine, id, text, emotion: S.emotion, speed: S.speed })
    $('previewAudio').src = `${app.url}${url.slice(1)}&k=${app.token}`
    $('previewAudio').hidden = false
    $('previewAudio').play().catch(() => {})
    setStatus('voicePickStatus', '')
  } catch (err) {
    setStatus('voicePickStatus', err.message, 'error')
  } finally {
    $('previewVoice').disabled = false
  }
})

/** ช่องตั้งค่า ElevenLabs — แสดงเมื่อเลือก ElevenLabs ในรายการเสียง */
function renderEleven(engine) {
  const el = V.elevenlabs
  $('elevenRow').hidden = !(el && engine === 'elevenlabs')
  if (!el) return
  const model = $('elevenModel')
  if (!model.options.length) for (const m of el.models ?? []) model.append(new Option(m.label, m.id))
  if (document.activeElement !== model) model.value = el.model
  if (document.activeElement !== $('elevenVoiceId') && !$('elevenVoiceId').value) $('elevenVoiceId').value = el.voiceId ?? ''
  $('elevenKey').placeholder = el.hasKey ? 'ใส่ key ไว้แล้ว — เว้นว่างได้ ใส่ใหม่เมื่ออยากเปลี่ยน' : 'วาง ElevenLabs API key'
  const locked = busy || localBusy()
  for (const id of ['elevenKey', 'elevenVoiceId', 'elevenModel', 'saveEleven']) $(id).disabled = locked
}

/** ส่งให้โปรแกรมในเครื่องตรวจกับ ElevenLabs จริง แล้วตั้งเป็นเสียงที่ใช้ */
async function saveEleven() {
  const key = $('elevenKey').value.trim()
  const voiceId = $('elevenVoiceId').value.trim()
  if (!voiceId) return setStatus('voicePickStatus', 'ใส่ Voice ID ก่อน', 'error'), $('elevenVoiceId').focus()
  if (!key && !V.elevenlabs?.hasKey) return setStatus('voicePickStatus', 'ใส่ ElevenLabs API key ก่อน', 'error'), $('elevenKey').focus()
  $('saveEleven').disabled = true
  setStatus('voicePickStatus', 'กำลังตรวจ Voice ID กับ ElevenLabs…', 'busy')
  try {
    const r = await api(await localApp(), '/api/elevenlabs', { key, voiceId, model: $('elevenModel').value })
    Object.assign(V.elevenlabs, { hasKey: true, voiceId: r.voiceId, voiceName: r.voiceName, model: r.model })
    V.choice = r.choice
    V.pendingChoice = null
    $('elevenKey').value = ''
    $('elevenVoiceId').value = r.voiceId
    setStatus('voicePickStatus', `ใช้เสียง ElevenLabs: ${r.voiceName}${r.category ? ` (${r.category})` : ''}`, 'ok')
  } catch (err) {
    setStatus('voicePickStatus', err.message, 'error')
  }
  render()
}

// ขั้นที่ 3 ไม่มีช่องเลือกเสียงแล้ว — ลิงก์พากลับไปกล่องปรับแต่งเสียงในส่วนทำคลิปอัตโนมัติ
$('gotoVoiceSettings').addEventListener('click', () => {
  $('voiceSettingsBox').open = true
  $('voiceSettingsBox').scrollIntoView({ behavior: 'smooth', block: 'start' })
})

$('saveEleven').addEventListener('click', saveEleven)
$('elevenVoiceId').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveEleven() })
// เปลี่ยนรุ่นของเสียงที่ตั้งไว้แล้ว → บันทึกทันที ไม่ต้องกดปุ่มซ้ำ
$('elevenModel').addEventListener('change', () => { if (V.elevenlabs?.voiceId && !V.pendingChoice) saveEleven() })

async function saveGeminiKey(inputId, statusId) {
  const input = $(inputId)
  const key = input.value.trim()
  if (!key) return input.focus()
  try {
    await api(await localApp(), '/api/gemini-key', { key })
    input.value = ''
    if (V.gemini) V.gemini.hasKey = true
    if (clip) clip.writerHasKey = true
    setStatus(statusId, 'บันทึก Gemini API key แล้ว', 'ok')
  } catch (err) {
    setStatus(statusId, err.message, 'error')
  }
  render()
}
$('saveGeminiKey').addEventListener('click', () => saveGeminiKey('geminiKey', 'voicePickStatus'))
$('saveWriterGeminiKey').addEventListener('click', () => saveGeminiKey('writerGeminiKey', 'writerKeyStatus'))
$('writerGeminiKey').addEventListener('keydown', event => {
  if (event.key === 'Enter') saveGeminiKey('writerGeminiKey', 'writerKeyStatus')
})

$('trainTarget').addEventListener('change', () => {
  const voice = V.voices.find((v) => v.id === $('trainTarget').value)
  if (voice?.status === 'failed' && voice.error) setStatus('trainStatus', voice.error, 'error')
  else setStatus('trainStatus', '')
  render()
})

/** เสียงที่จะเทรน — ถ้าเลือก "สร้างเสียงใหม่" ให้สร้างก่อนแล้วสลับไปที่เสียงนั้น */
async function ensureTrainVoice(app) {
  if ($('trainTarget').value !== NEW_VOICE) return $('trainTarget').value
  const label = $('newVoiceName').value.trim()
  if (!label) throw new Error('ตั้งชื่อเสียงก่อน')
  const { id } = await api(app, '/api/voices/create', { label })
  $('newVoiceName').value = ''
  await loadVoices(app)
  $('trainTarget').value = id
  render()
  return id
}

$('trainFiles').addEventListener('change', async (e) => {
  const files = [...e.target.files]
  e.target.value = ''
  if (!files.length) return
  uploading = true
  render()
  try {
    const app = await localApp()
    const id = await ensureTrainVoice(app)
    for (const [i, file] of files.entries()) {
      setStatus('trainStatus', `กำลังส่งไฟล์ ${i + 1}/${files.length}: ${file.name} (${(file.size / 1048576).toFixed(1)} MB)`, 'busy')
      // ส่งเป็นไฟล์ดิบ ไม่แปลง base64 — ไฟล์เทรนใหญ่หลายสิบ MB
      const res = await fetch(`${app.url}api/voices/upload?voice=${encodeURIComponent(id)}&name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'x-bridge-token': app.token, 'content-type': 'application/octet-stream' },
        body: file,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(`${file.name}: ${data.error ?? res.status}`)
    }
    await loadVoices(app)
    $('trainTarget').value = id
    setStatus('trainStatus', `เพิ่มไฟล์แล้ว ${files.length} ไฟล์ — กดเริ่มเทรนได้เลย`, 'ok')
  } catch (err) {
    setStatus('trainStatus', err.message, 'error')
  } finally {
    uploading = false
    render()
  }
})

async function removeTrainFile(voice, name) {
  try {
    const app = await localApp()
    await api(app, '/api/voices/remove-file', { voice, name })
    await loadVoices(app)
  } catch (err) {
    setStatus('trainStatus', err.message, 'error')
  }
}

// ── เสียงใหม่แบบไม่ต้องเทรน: ไฟล์ 10–15 วิ → VoxCPM2 ──
$('useVoxcpm').addEventListener('click', async () => {
  uploading = true
  render()
  setStatus('trainStatus', 'กำลังเตรียมเสียงอ้างอิงและถอดข้อความที่พูด… (ครั้งแรกรอโหลด Whisper ~30 วิ)', 'busy')
  try {
    const app = await localApp()
    const id = await ensureTrainVoice(app)
    if (!V.voices.find((v) => v.id === id)?.raw.length) throw new Error('เลือกไฟล์เสียงก่อน (พูดชัด 10–15 วินาที)')
    setStatus('trainStatus', 'กำลังสร้างเสียงและถอดข้อความที่พูด… (ครั้งแรกรอโหลด Whisper ~30 วิ)', 'busy')
    const { text } = await api(app, '/api/voices/voxcpm-ref', { voice: id })
    await api(app, '/api/voices/select', { engine: 'voxcpm', id })
    await loadVoices(app)
    $('voxRefText').value = text
    $('voxRefBox').hidden = false
    setStatus('trainStatus', 'พร้อมใช้แล้ว และเลือกเป็นเสียงพากย์ให้แล้ว — ตรวจข้อความด้านล่างให้ตรงกับที่พูดในคลิป แล้วกดฟังตัวอย่าง', 'ok')
  } catch (err) {
    setStatus('trainStatus', err.message, 'error')
  } finally {
    uploading = false
    render()
  }
})
$('saveVoxRef').addEventListener('click', async () => {
  try {
    const app = await localApp()
    const id = $('trainTarget').value
    await api(app, '/api/voices/voxcpm-text', { voice: id, text: $('voxRefText').value })
    await loadVoices(app)
    setStatus('trainStatus', 'บันทึกข้อความแล้ว — กดฟังตัวอย่างเพื่อเช็คเสียง', 'ok')
  } catch (err) {
    setStatus('trainStatus', err.message, 'error')
  }
})

/** เปิดแผงใหม่ระหว่างที่เสียงยังสร้างอยู่ → ต่อการติดตามให้เอง */
async function resumeVoice() {
  const app = await localApp().catch(() => null)
  if (!app) return
  await loadVoices(app).catch((err) => setStatus('voicePickStatus', err.message, 'error'))
  if (!S.script) return
  loadShots(app)
  loadTranscript(app)
  const st = await api(app, '/api/state').catch(() => null)
  if (st?.run?.step === 'tts' && st.run.status === 'running') watchVoice(app)
  else if (st?.project?.audio && st.project.slug === slugify(S.selected.title)) {
    $('voiceAudio').src = `${app.url}${st.project.audio.url.slice(1)}&k=${app.token}`
    $('voiceAudio').hidden = false
  }
}

// ── 4–7 โปรแกรมในเครื่อง ──
$('openLocal').addEventListener('click', async () => {
  $('openLocal').disabled = true
  setStatus('localStatus', 'กำลังเปิดโปรแกรมในเครื่อง…', 'busy')
  try {
    const app = await connectApp()
    setStatus('localStatus', '')
    $('app').src = app.url
    $('appView').hidden = false
  } catch (err) {
    setStatus('localStatus', err.message, 'error')
  } finally {
    $('openLocal').disabled = false
  }
})
$('backFromApp').addEventListener('click', () => {
  $('appView').hidden = true
})

// ── ปุ่มเลือกหนึ่งตัว ──
for (const [id, key] of [['titleLang', 'titleLanguage'], ['voLang', 'language'], ['emotion', 'emotion']]) {
  $(id).addEventListener('click', async (e) => {
    const b = e.target.closest('button')
    if (!b || busy || localBusy()) return
    S[key] = b.dataset.value
    await save()
    render()
  })
}

// ── วาดหน้า ──

/**
 * ขั้นที่ยังทำไม่ได้: ไม่ซ่อนทั้งขั้น — แสดงหัวขั้น (รูปสัตว์ · ป้ายแผนก) แบบพับไว้ พร้อมบอกว่าต้องทำอะไรก่อน
 * ผู้ใช้เห็นทีมครบทุกตัวตั้งแต่แรก (ปลาหมึก/ปูไม่หายไปจนกว่าจะถึงคิว)
 */
function lockStep(id, locked, reason) {
  const section = $(id)
  section.hidden = false
  section.toggleAttribute('data-locked', locked)
  let note = section.querySelector(':scope > .lockNote')
  if (!note) {
    note = Object.assign(document.createElement('p'), { className: 'lockNote' })
    section.querySelector(':scope > h2').after(note)
  }
  note.textContent = locked ? `ยังทำขั้นนี้ไม่ได้ — ${reason}` : ''
  note.hidden = !locked
}

function render() {
  for (const [id, key] of [['titleLang', 'titleLanguage'], ['voLang', 'language'], ['emotion', 'emotion']]) {
    for (const b of $(id).querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.value === S[key]))
      b.disabled = busy
    }
  }
  $('askTopics').disabled = savingWriter || busy || localBusy()
  setIconLabel($('askTopics'), 'idea', S.topics.length ? 'เริ่มหาหัวข้อใหม่' : 'เริ่มหาหัวข้อ')
  $('stopTopics').disabled = !busy
  $('stopScript').disabled = !busy

  const list = $('topicList')
  list.textContent = ''
  for (const t of S.topics) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'topic'
    btn.disabled = busy
    btn.setAttribute('role', 'radio')
    btn.setAttribute('aria-checked', String(S.selected?.title === t.title))
    btn.append(
      Object.assign(document.createElement('span'), { className: 'num', textContent: t.n }),
      Object.assign(document.createElement('span'), { className: 'title', textContent: t.title }),
    )
    btn.addEventListener('click', () => selectTopic(t))
    const li = document.createElement('li')
    li.append(btn)
    list.append(li)
  }
  $('question').hidden = !S.topics.length

  lockStep('scriptSection', !S.selected, 'เลือกหัวข้อในขั้นที่ 1 ก่อน')
  if (S.selected) $('pickedTitle').textContent = `หัวข้อ: ${S.selected.title}`
  showLength('minutes', 'minutesUnit', 60)
  $('minutes').disabled = busy
  $('minutesUnit').disabled = busy
  $('askScript').disabled = savingWriter || busy || workBusy() || !S.selected
  $('rewriteScript').disabled = savingWriter || busy || workBusy() || !S.selected
  setIconLabel($('askScript'), 'script', S.script ? 'เริ่มเขียนบทใหม่' : 'เริ่มเขียนบทพากย์')

  const sc = S.script
  scriptEditor.render()
  $('scriptResult').hidden = !sc
  if (sc) {
    const est = estimateMinutes(scriptEditor.text(), WORDS_PER_MINUTE)
    $('estMinutes').textContent = lengthLabel(est)
    $('target').textContent = lengthLabel(sc.minutes)
    $('offTarget').hidden = Math.abs(est - sc.minutes) <= sc.minutes * 0.25

  }

  // เสียงสร้างจากบทล่าสุด — ระหว่างสร้างห้ามเขียนบทใหม่ ส่วนเขียนบทอยู่ก็ห้ามเริ่มสร้างเสียง
  $('startVoice').disabled = busy || localBusy() || !sc
  $('startVoice').title = sc ? '' : 'ต้องมีบทพากย์ก่อน'
  $('importFile').disabled = busy || localBusy()
  $('importTitle').disabled = busy || localBusy()
  $('stopVoice').disabled = !voiceRunning
  $('speed').disabled = voiceRunning
  if (document.activeElement !== $('speed')) $('speed').value = S.speed
  for (const b of $('emotion').querySelectorAll('button')) b.disabled = busy || localBusy()

  lockStep('imageSection', !sc, 'ต้องมีบทพากย์จากขั้นที่ 2 ก่อน')
  $('startShots').disabled = busy || localBusy() || !sc
  setIconLabel($('startShots'), 'shots', shotsData ? 'สร้าง prompt ภาพใหม่' : 'เริ่มสร้าง prompt ภาพ')
  $('resumeShots').disabled = busy || localBusy()
  $('stopShots').disabled = !shotsRunning

  lockStep('flowSection', !shotsData, 'ต้องมี prompt ภาพจากขั้นที่ 4 ก่อน')
  lockStep('clipsSection', !shotsData, 'ต้องมีภาพจากขั้นที่ 5 ก่อน')
  $('startClips').disabled = busy || localBusy() || !shotsData || $('startClips').dataset.off === 'true'
  $('stopClips').disabled = !clipsRunning
  $('startFlow').disabled = busy || localBusy() || !shotsData?.withPrompt
  $('stopFlow').disabled = !flowRunning

  lockStep('renderSection', !sc, 'ต้องมีบทพากย์ก่อน แล้วทำเสียง (ขั้นที่ 3) และภาพ (ขั้นที่ 5)')
  $('startRender').disabled = busy || localBusy() || !sc
  $('stopRender').disabled = !renderRunning
  $('retimeAudio').disabled = busy || localBusy() || !sc
  renderClipSettings()

  $('startAuto').disabled = savingWriter || busy || localBusy()
  $('newAuto').disabled = busy || localBusy()
  renderTopicMode()
  // ปุ่มหยุด ↔ ทำต่อ
  const resumeMode = !autoRunning && !!autoResume
  $('stopAuto').disabled = !(autoRunning || (resumeMode && !busy && !localBusy()))
  $('stopAuto').className = resumeMode ? 'primary resume' : 'stop'
  // ไอคอนมาจาก data-icon — ไม่ใส่สัญลักษณ์ในข้อความซ้ำ
  $('stopAuto').textContent = resumeMode ? 'ทำต่อ' : 'หยุด'
  $('stopAuto').dataset.icon = resumeMode ? 'next' : 'stop'
  $('stopAuto').title = resumeMode ? `ทำต่อ "${autoResume.title}" จาก${autoResume.stage ?? 'จุดที่ค้าง'}` : 'หยุดไว้ก่อน กดทำต่อได้ภายหลัง'
  // เริ่มใหม่: คลิปที่หยุด/พัง/เสร็จแล้ว — ทิ้งงานเดิมตั้งแต่แผนกที่เลือก
  const restartTarget = !autoRunning && agentAutopilot?.title && agentAutopilot.status !== 'running' ? agentAutopilot : null
  $('restartRow').hidden = !restartTarget
  $('restartAuto').disabled = savingWriter || busy || localBusy()
  $('restartFrom').disabled = busy || localBusy()
  if (restartTarget) $('restartAuto').title = `เริ่ม "${restartTarget.title}" ใหม่ — งานเดิมย้ายไปเก็บในโฟลเดอร์ _restart (กู้คืนได้)`
  $('autoTitle').disabled = autoRunning
  $('autoMinutes').disabled = autoRunning
  $('autoUnit').disabled = autoRunning
  showLength('autoMinutes', 'autoUnit', 30)
  if (!$('autoTitle').value && S.autoTitle && !autoRunning) $('autoTitle').value = S.autoTitle
  for (const b of $('autoLang').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === S.language))
    b.disabled = busy || localBusy()
  }
  const voiceName = voiceLabel()
  // หัวกล่องปรับแต่งเสียงบอกเสียงที่ใช้อยู่ — เก็บกล่องแล้วยังเห็น · ขั้นที่ 3 แสดงชื่อเดียวกันพร้อมลิงก์กลับมาที่กล่องนี้
  $('autoVoice').textContent = voiceName ? `เสียงพากย์: ${voiceName}` : 'เสียงพากย์'
  $('voiceCurrent').textContent = voiceName ? `เสียงที่ใช้: ${voiceName}` : 'ยังไม่ได้เลือกเสียง'

  $('nextSection').hidden = !sc
  $('currentProject').textContent = S.selected ? S.selected.title : 'ยังไม่มี — เริ่มจากหาหัวข้อ'
  $('openProjects').disabled = busy || localBusy()
  $('openLocal').disabled = busy || localBusy()
  renderVoices()
  renderUpdate() // ปุ่มอัปเดตล็อกตามสถานะงาน
}

// ── อัปเดตจาก GitHub — โปรแกรมในเครื่องตรวจเองทุก 30 นาที แผงนี้แค่อ่านผลมาแสดง ──

function renderUpdate() {
  const banner = $('updateBanner')
  // แผงเปิดค้างหลังอัปเดต แล้ว GitHub มีรุ่นใหม่อีก → เลิกบอก "อัปเดตแล้ว" (เคยค้างข้อความนี้จนกดตรวจกี่ครั้งก็ไม่เจออัปเดต)
  if (updateApplied && gitUpdate?.available) updateApplied = null
  if (updateApplied) {
    banner.hidden = false
    banner.classList.add('done')
    $('updateTitle').textContent = `✅ อัปเดตแล้ว ${updateApplied.count} รายการ`
    $('updateNote').textContent = 'โปรแกรมในเครื่องจะรีสตาร์ทเอง และแผงนี้จะโหลดตัวใหม่เองภายในไม่กี่นาที — ไม่ต้องทำอะไร'
      + (updateApplied.stashKept ? ' · ⚠️ ไฟล์ที่แก้ไว้ในเครื่องบางไฟล์ชนกับอัปเดต ระบบใช้ของใหม่ไปก่อน ส่วนของเดิมเก็บไว้ใน git stash (ไม่หาย) — ให้คนดูแลโค้ดรวมให้' : '')
      + (updateApplied.notes?.length ? ` · ⚠️ ${updateApplied.notes.join(' · ')}` : '')
    $('applyUpdate').hidden = true
    $('updateDetails').hidden = true
    return
  }
  banner.classList.remove('done')
  banner.hidden = !gitUpdate?.available
  if (banner.hidden) return
  $('updateTitle').textContent = `🔔 มีอัปเดตใหม่ ${gitUpdate.behind} รายการบน GitHub`
  const working = busy || localBusy() || gitUpdate.applying
  const notes = [...(gitUpdate.notes ?? [])]
  if (gitUpdate.ahead) notes.unshift(`เครื่องนี้มีงาน ${gitUpdate.ahead} commit ที่ยังไม่ได้ส่งขึ้น GitHub — ต้อง push ก่อนจึงอัปเดตได้`)
  else if (working) notes.unshift('กำลังทำงานอยู่ — กดอัปเดตได้เมื่อทำคลิปเสร็จหรือกดหยุด')
  if (gitUpdate.dirty?.length) notes.push(`การตั้งค่าที่แก้ไว้ในเครื่อง (${gitUpdate.dirty.length} ไฟล์) จะถูกเก็บไว้ให้ ไม่หาย`)
  $('updateNote').textContent = notes.join(' · ')
  $('applyUpdate').hidden = false
  $('applyUpdate').disabled = working || gitUpdate.ahead > 0
  $('updateDetails').hidden = false
  const list = $('updateCommits')
  list.textContent = ''
  for (const c of gitUpdate.commits ?? []) {
    const li = document.createElement('li')
    li.append(c.subject, ' ', Object.assign(document.createElement('small'), { textContent: new Date(c.date).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) }))
    list.append(li)
  }
  if (gitUpdate.behind > (gitUpdate.commits?.length ?? 0)) list.append(Object.assign(document.createElement('li'), { textContent: `…และอีก ${gitUpdate.behind - gitUpdate.commits.length} รายการ` }))
}

async function loadUpdate(action) {
  try {
    const app = await localApp()
    gitUpdate = await api(app, action ? `/api/update/${action}` : '/api/update', action ? {} : undefined)
  } catch (err) {
    if (action) throw err
  }
  renderUpdate()
  return gitUpdate
}

$('checkUpdate').addEventListener('click', async () => {
  $('checkUpdate').disabled = true
  setStatus('projectsStatus', 'กำลังตรวจอัปเดตจาก GitHub…', 'busy')
  try {
    const u = await loadUpdate('check')
    if (u.error) setStatus('projectsStatus', u.error, 'error')
    else if (u.available) setStatus('projectsStatus', '')
    else setStatus('projectsStatus', u.ahead ? `เป็นรุ่นล่าสุดแล้ว (เครื่องนี้นำหน้า GitHub ${u.ahead} commit ที่ยังไม่ได้ push)` : 'เป็นรุ่นล่าสุดแล้ว ✓', 'ok')
  } catch (err) {
    setStatus('projectsStatus', err.message, 'error')
  } finally {
    $('checkUpdate').disabled = false
  }
})

$('applyUpdate').addEventListener('click', async () => {
  $('applyUpdate').disabled = true
  $('updateNote').textContent = 'กำลังดึงอัปเดตจาก GitHub…'
  try {
    const app = await localApp()
    const count = gitUpdate?.behind ?? 0
    gitUpdate = await api(app, '/api/update/apply', {})
    updateApplied = { count, stashKept: !!gitUpdate.applied?.stashKept, notes: gitUpdate.applied?.notes ?? [] }
  } catch (err) {
    await loadUpdate().catch(() => {})
    $('updateNote').textContent = err.message // หลัง renderUpdate ใน loadUpdate — ไม่งั้นข้อความ error ถูกทับ
    return
  }
  renderUpdate()
})

await load()
aiNotes.load({ text: S.aiInstructions ?? '', pending: S.aiInstructionsPending === true }).catch(() => {})
render()
// กล่อง "คำที่อ่านผิดบ่อย" ในหัวข้อเสียงพากย์ (extension/readings_panel.js)
initReadingsPanel({ api, localApp })
resumeVoice()
resumeAuto()
loadUpdate()
setInterval(() => loadUpdate(), 10 * 60_000)

/**
 * ⏹ หยุดทุกอย่าง (ยกมาจากตำนานจีน — ผู้ใช้ 21 พ.ย. 2026: "บางทีปุ่มหยุดใช้ไม่ได้ มันยังทำงานเอง")
 * ปุ่มเดียวหยุด: ผลิตต่อเนื่อง · คลิปที่ทำอยู่ · งานในแท็บ ChatGPT/Flow · โพสต์อัตโนมัติ · process ที่หลุดการควบคุม
 * หยุดแล้วค้างไว้ (รอดการรีสตาร์ท) จนกด "ทำงานต่อ" — ทำงานต่อแล้วก็ไม่เริ่มอะไรเอง
 * อยู่นอกส่วน 🏭 ผลิตต่อเนื่อง ด้านล่าง (มีเทสต์ตัดส่วนนั้นไปรันเดี่ยว ๆ)
 */
let halt = null
let haltBusy = false
function renderHalt() {
  const bar = $('haltBar')
  bar.hidden = !halt
  if (!halt) return
  const on = !!halt.halted
  bar.dataset.halted = String(on)
  const at = halt.at ? new Date(halt.at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : ''
  $('haltTitle').textContent = on ? `⏹ หยุดทุกอย่างไว้${at ? ` ตั้งแต่ ${at} น.` : ''}` : 'ระบบทำงานปกติ'
  $('haltSub').textContent = on
    ? `ไม่มีอะไรทำงานเองจนกว่าจะกดทำงานต่อ: ผลิตต่อเนื่อง โพสต์อัตโนมัติ และงานในแท็บ AI หยุดหมด${halt.run === 'running' ? ' · ⚠️ ยังมีขั้นหนึ่งกำลังปิดตัว' : ''}`
    : 'กดหยุดทุกอย่างเมื่ออยากให้ทุกส่วนหยุดทันที: ผลิตต่อเนื่อง คลิปที่ทำอยู่ งานในแท็บ AI และโพสต์อัตโนมัติ'
  const btn = $('haltButton')
  btn.textContent = haltBusy ? (on ? 'กำลังปลด…' : 'กำลังหยุด…') : on ? '▶ ทำงานต่อ' : '⏹ หยุดทุกอย่าง'
  btn.disabled = haltBusy
}
async function haltCall(on) {
  try {
    const app = await localApp()
    halt = await api(app, '/api/halt', on === undefined ? undefined : { on })
  } catch {
    // โปรแกรมในเครื่องรุ่นเก่ายังไม่มีปุ่มนี้ / ยังไม่เปิด → ซ่อนแถบ
    if (on === undefined) halt = null
    else throw new Error('สั่งไม่สำเร็จ — โปรแกรมในเครื่องยังไม่เปิด')
  }
  renderHalt()
}
$('haltButton').addEventListener('click', async () => {
  const stopping = !halt?.halted
  haltBusy = true
  renderHalt()
  try {
    await haltCall(stopping)
    if (stopping) {
      // แท็บ ChatGPT ที่แผงข้างสั่งตรง (ไม่ผ่านโปรแกรม) ก็ต้องหยุดด้วย
      chrome.runtime.sendMessage({ type: 'STOP_ALL_TABS' }).catch(() => {})
      // กล่อง 🏭 แสดงว่าหยุดผลิตแล้ว (prodCall ประกาศในส่วนด้านล่าง — ตอนกดปุ่มประกาศเสร็จแล้ว)
      if (typeof prodCall === 'function') prodCall('/api/production')
    }
  } catch (err) {
    $('haltSub').textContent = err.message
  } finally {
    haltBusy = false
    renderHalt()
  }
})
haltCall()
setInterval(() => haltCall(), 20_000)

/**
 * เครดิตคงเหลือ (ยกมาจากตำนานจีน — ผู้ใช้ 21 พ.ย. 2026: "ให้มีสถานะเครดิตทุกอย่างแสดงค้างไว้ด้านบน เช่น ElevenLabs และ Kie")
 * โปรแกรมในเครื่องจำค่าไว้ 5 นาที แผงถามทุก 1 นาที · กด ↻ อ่านใหม่ทันที · บริการที่ไม่มี key ไม่แสดง
 * creditNum ไม่ใช่ fmtNum — ชื่อนั้นมีอยู่แล้วในไฟล์นี้ (ค่าใช้จ่ายของคลิป)
 */
let credits = null
const creditNum = (n) => Number(n).toLocaleString('th-TH')
function renderCredits() {
  const list = $('creditList')
  const services = credits?.services ?? []
  $('creditBar').hidden = !services.length
  const readAt = credits?.at ? new Date(credits.at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : ''
  list.replaceChildren(...services.map((s) => {
    const li = document.createElement('li')
    li.className = 'creditItem'
    li.tabIndex = 0 // กดด้วยคีย์บอร์ด/แตะ ก็เปิดรายละเอียดได้ ไม่ใช่แค่เมาส์
    const name = Object.assign(document.createElement('span'), { textContent: s.label })
    const value = document.createElement('b')
    const note = document.createElement('small')
    // รายละเอียดเต็ม — ซ่อนไว้ โผล่เป็นกล่องใต้ตัวเลขเมื่อชี้เมาส์/โฟกัส (แถบบนสุดจึงบางได้)
    const more = document.createElement('div')
    more.className = 'creditMore'
    more.setAttribute('role', 'tooltip')
    const row = (label, text, strong = false) => {
      const line = document.createElement('div')
      line.append(Object.assign(document.createElement('span'), { textContent: label }), Object.assign(document.createElement(strong ? 'b' : 'span'), { textContent: text }))
      more.append(line)
    }
    more.append(Object.assign(document.createElement('strong'), { className: 'creditMoreTitle', textContent: s.label }))
    if (s.error) {
      li.dataset.level = 'error'
      value.textContent = 'อ่านไม่ได้'
      note.textContent = s.short ?? (s.error.length > 40 ? '' : s.error)
      more.append(Object.assign(document.createElement('p'), { textContent: s.error }))
    } else {
      const ratio = s.limit ? s.remaining / s.limit : null
      li.dataset.level = s.remaining <= 0 ? 'out' : ratio != null && ratio < 0.15 ? 'low' : 'ok'
      value.textContent = creditNum(s.remaining)
      note.textContent = s.remaining <= 0 ? 'หมด' : ''
      row('เหลือ', `${creditNum(s.remaining)}${s.limit ? ` / ${creditNum(s.limit)}` : ''} ${s.unit ?? ''}`.trim(), true)
      if (s.limit) row('ใช้ไป', `${creditNum(s.used)} (${Math.round((s.used / s.limit) * 100)}%)`)
      if (s.resetAt) row('รีเซ็ต', new Date(s.resetAt).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' }))
      if (s.tier) row('แพ็กเกจ', s.tier)
      if (s.remaining <= 0) more.append(Object.assign(document.createElement('p'), { textContent: 'หมดแล้ว — งานที่ใช้บริการนี้จะหยุดจนกว่าจะเติมหรือถึงวันรีเซ็ต' }))
    }
    if (readAt) more.append(Object.assign(document.createElement('small'), { className: 'creditMoreAt', textContent: `อ่านเมื่อ ${readAt} น. · กด ↻ อ่านใหม่` }))
    li.append(name, value, note, more)
    return li
  }))
}
async function creditsCall(refresh = false) {
  try {
    credits = await api(await localApp(), `/api/credits${refresh ? '?refresh=1' : ''}`)
  } catch {
    credits = null // โปรแกรมในเครื่องรุ่นเก่า / ยังไม่เปิด → ซ่อน
  }
  renderCredits()
}
$('creditRefresh').addEventListener('click', async () => {
  $('creditRefresh').disabled = true
  await creditsCall(true)
  $('creditRefresh').disabled = false
})
creditsCall()
setInterval(() => creditsCall(), 60_000)

// ── 🏭 ผลิตต่อเนื่อง — โปรแกรมในเครื่องเป็นคนคุมเวลา (ปิดแผงนี้ได้) แผงนี้แค่ตั้งค่า/ดูสถานะ ──
let prod = null
let prodFilled = false
const PROD_LANG = { th: 'ไทย', zh: 'จีน', en: 'อังกฤษ' }
const prodTime = (t) => new Date(t).toLocaleString('th-TH', { hour: '2-digit', minute: '2-digit', day: new Date(t).toDateString() === new Date().toDateString() ? undefined : 'numeric', month: new Date(t).toDateString() === new Date().toDateString() ? undefined : 'short' })

const prodMode = () => document.querySelector('input[name="prodMode"]:checked')?.value ?? ''

function prodOptions() {
  return {
    random: { narration: $('prodRandNarration').checked, language: $('prodRandLang').checked },
    languages: [...$('prodLangs').querySelectorAll('input:checked')].map((i) => i.value),
    autoPost: $('prodAutoPost').querySelector('[aria-pressed="true"]')?.dataset.value ?? 'now',
  }
}

function prodForm() {
  const s = scheduleFromMode({ mode: prodMode(),
    batchCount: $('prodBatchCount').value, later: $('prodBatchLater').checked, batchTime: $('prodBatchTime').value,
    dailyTime: $('prodDailyTime').value, dailyCount: $('prodDailyCount').value, loopHours: $('prodLoopHours').value, loopMins: $('prodLoopMins').value })
  const f = { ...prodOptions(), ...s }
  if (f.random.language && !f.languages.length) throw Object.assign(new Error('เลือกภาษาที่จะสุ่มอย่างน้อย 1 ภาษา'), { field: 'prodRandLang' })
  return f
}

function prodValidation(err, focus = false) {
  $('prodSaveState').textContent = err.message
  $('prodSaveState').classList.add('error')
  if (err.field) {
    $(err.field).setAttribute('aria-invalid', 'true')
    if (focus) {
      const disclosure = $(err.field).closest('.prodOptions')
      if (disclosure) disclosure.open = true
      $(err.field).focus()
    }
  }
}

/** แถบ "ผลิตครั้งต่อไป" ค้างบนแผง — แสดงตลอดที่เปิดตั้งเวลาผลิตไว้ นับถอยหลังเองทุก 20 วิ */
function renderProdNext() {
  const label = nextProductionLabel(prod)
  $('prodNext').hidden = !label
  if (!label) return
  $('prodNext').dataset.mode = label.mode
  $('prodNextMain').textContent = label.main
  $('prodNextSub').textContent = label.sub
}
$('prodNext').addEventListener('click', () => {
  $('prodBox').open = true
  $('prodBox').scrollIntoView({ behavior: 'smooth', block: 'center' })
})
setInterval(renderProdNext, 20_000)

function renderProd() {
  renderProdNext()
  if (!prod) return
  const { settings: s, state: st } = prod
  if (!prodFilled) {
    prodFilled = true
    const f = modeFields(s)
    for (const r of document.querySelectorAll('input[name="prodMode"]')) r.checked = r.value === f.mode
    $('prodBatchCount').value = f.batchCount
    $('prodBatchLater').checked = f.later
    $('prodBatchTime').value = f.batchTime
    $('prodDailyTime').value = f.dailyTime
    $('prodDailyCount').value = f.dailyCount
    $('prodLoopHours').value = f.loopHours
    $('prodLoopMins').value = f.loopMins
    $('prodRandNarration').checked = s.random.narration
    $('prodRandLang').checked = s.random.language
    for (const i of $('prodLangs').querySelectorAll('input')) i.checked = s.languages.includes(i.value)
    for (const b of $('prodAutoPost').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.value === s.autoPost))
  }
  const postMode = prodOptions().autoPost
  $('prodPostHint').textContent = postMode === 'off'
    ? 'คลิปที่เสร็จอยู่ในคลังวิดีโอ ไม่เข้าคิวโพสต์'
    : !prod.postTargets
      ? 'ยังไม่ได้เชื่อมเพจ/ช่อง — คลิปจะรอในคิว เปิดหน้า “โพสต์อัตโนมัติ” เพื่อเชื่อมช่องทาง'
      : 'คลิปเข้าคิวทันทีที่เสร็จ แล้วลงช่องเวลาโพสต์ถัดไปเลย'
  $('prodBatchTime').disabled = !$('prodBatchLater').checked
  try {
    const copy = scheduleCopy(prodForm())
    $('prodPlanTitle').textContent = copy.headline
    const s2 = prodForm()
    $('prodPlanDetail').textContent = `คลิปละ ${lengthLabel(S.minutes)} (ตามช่อง "ยาว" ด้านบน) · ${copy.detail}${s2.start === 'now' ? '' : ` · ${copy.firstStart}`}`
    $('prodGo').textContent = copy.action
  } catch {
    $('prodPlanTitle').textContent = 'กรอกค่าที่เลือกให้ครบก่อนเริ่มผลิต'
    $('prodPlanDetail').textContent = ''
    $('prodGo').textContent = 'เริ่มผลิต'
  }
  for (const input of $('prodLangs').querySelectorAll('input')) input.disabled = !$('prodRandLang').checked
  const total = s.count ? `/${s.count}` : ''
  const waiting = st.active && !st.run && st.nextAt > Date.now()
  $('prodStatus').textContent = st.active
    ? `${st.run ? `กำลังทำคลิป ${st.made + 1}${total}` : waiting ? `คลิปถัดไป ${prodTime(st.nextAt)}` : 'รอเริ่มคลิปถัดไป'} · เสร็จแล้ว ${st.made}${total}${st.failed ? ` · ไม่สำเร็จ ${st.failed}` : ''}${st.message ? ` — ${st.message}` : ''}`
    : st.message || 'ยังไม่ได้เปิดผลิตอัตโนมัติ'
  $('prodBadge').textContent = st.active ? (st.run ? `กำลังผลิต ${st.made + 1}${total}` : waiting ? `รอ ${prodTime(st.nextAt)}` : 'รอเริ่มผลิต') : ''
  const list = $('prodHistory')
  list.textContent = ''
  for (const h of st.history ?? []) {
    const li = document.createElement('li')
    // สถานะในคิวโพสต์: ตั้งเวลา / AI กำลังตรวจ / รอคนตรวจ / โพสต์แล้ว
    const p = h.post
    const postText = !p ? '' : p.status === 'scheduled' ? ` · 📣 โพสต์ ${prodTime(p.scheduleAt)}`
      : p.status === 'posted' ? ' · 📣 โพสต์แล้ว'
        : p.status === 'failed' ? ' · 📣 โพสต์ไม่สำเร็จ'
          : p.status === 'review' ? (p.ai === 'running' ? ' · 📣 AI กำลังตรวจ' : p.ai === 'fix' ? ' · 📣 AI ให้แก้ — รอคุณตรวจ' : ' · 📣 รอในคิว') : ''
    li.append(`${h.ok ? '✓' : '✗'} ${h.title ?? h.slug ?? 'คลิป'}${h.language ? ` (${PROD_LANG[h.language] ?? h.language})` : ''}${h.ok ? postText : ` — ${String(h.error ?? '').slice(0, 80)}`} `)
    if (h.ok && h.slug) {
      // ▶ ดูในแผงนี้ทันที (หน้าต่างวิดีโอเดียวกับตอนทำคลิปอัตโนมัติเสร็จ)
      const play = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: '▶ ดู', title: 'เปิดดูคลิปนี้' })
      play.style.cssText = 'padding:0 8px;min-height:0;font-size:12px'
      play.addEventListener('click', async () => {
        const ok = await showFinishedVideo(await localApp(), h.slug).catch(() => false)
        if (!ok) $('prodStatus').textContent = 'ไม่พบไฟล์วิดีโอของคลิปนี้ (อาจถูกลบหรือย้าย)'
      })
      li.append(play)
    }
    list.append(li)
  }
  $('prodReady').style.display = st.ready ? '' : 'none' // .controls ตั้ง display เอง — hidden ไม่มีผล
  $('prodHistoryBox').hidden = !st.ready && !st.history?.length
  if (st.ready) $('prodReadyText').textContent = `🎬 ชุดล่าสุด ${st.ready.files.length} คลิป พร้อมดู`
  $('prodGo').disabled = st.active || prodCommandBusy
  $('prodStop').disabled = !st.active || prodCommandBusy
  if (st.active) $('prodGo').textContent = st.run ? 'กำลังผลิต' : 'ตั้งเวลาไว้แล้ว'
}

let prodRequest = 0, prodAppliedRequest = 0
async function prodCall(path, body) {
  if (path === '/api/production' && prodCommandBusy) return false
  const request = ++prodRequest
  try {
    const result = await api(await localApp(), path, body)
    if (request >= prodAppliedRequest) {
      prodAppliedRequest = request
      prod = result
      renderProd()
    }
    return true
  } catch (err) {
    if (path === '/api/production/settings') prodValidation(new Error(`บันทึกไม่สำเร็จ: ${err.message} — ลองเปลี่ยนค่าอีกครั้ง`))
    else $('prodStatus').textContent = err.message
    return false
  }
}

let prodSaveTimer = null
let prodSaveRevision = 0
let prodSettingsWrites = Promise.resolve()
let prodCommandBusy = false
function prodSave() {
  clearTimeout(prodSaveTimer)
  const revision = ++prodSaveRevision
  for (const el of $('prodBox').querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid')
  renderProd()
  let f
  try { f = prodForm() } catch (err) { prodValidation(err); return }
  $('prodSaveState').classList.remove('error')
  $('prodSaveState').textContent = 'กำลังบันทึก…'
  prodSaveTimer = setTimeout(() => {
    prodSettingsWrites = prodSettingsWrites.then(async () => {
      if (revision !== prodSaveRevision) return
      const ok = await prodCall('/api/production/settings', f)
      if (ok && revision === prodSaveRevision) $('prodSaveState').textContent = 'บันทึกค่าที่เลือกแล้ว'
    })
  }, 500)
}

$('prodBox').addEventListener('toggle', () => {
  if ($('prodBox').open) prodCall('/api/production')
})
$('prodAutoPost').addEventListener('click', (e) => {
  const b = e.target.closest('button')
  if (!b) return
  for (const x of $('prodAutoPost').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b))
  prodSave()
})
for (const id of ['prodBatchLater', 'prodRandNarration', 'prodRandLang']) {
  $(id).addEventListener('change', prodSave)
}
// แตะตรงไหนของการ์ด หรือพิมพ์ตัวเลขในประโยคของการ์ดไหน = เลือกแบบนั้น
function pickProdCard(el) {
  const radio = el?.closest('.prodMode')?.querySelector('input[name="prodMode"]')
  if (!radio || radio.checked) return false
  radio.checked = true
  return true
}
for (const id of ['prodBatchCount', 'prodBatchTime', 'prodDailyTime', 'prodDailyCount', 'prodLoopHours', 'prodLoopMins']) {
  $(id).addEventListener('input', (e) => { pickProdCard(e.target); prodSave() })
}
$('prodModes').addEventListener('change', (e) => { if (e.target.name === 'prodMode') prodSave() })
$('prodModes').addEventListener('click', (e) => { if (pickProdCard(e.target)) prodSave() })
$('prodModes').addEventListener('focusin', (e) => { if (pickProdCard(e.target)) prodSave() })
$('prodLangs').addEventListener('change', prodSave)
$('prodGo').addEventListener('click', async () => {
  let f
  try { f = prodForm() } catch (err) { prodValidation(err, true); return }
  S.minutes = readLength('autoMinutes', 30)
  try {
    if (!(await confirmStart({ kind: 'prod', schedule: f }))) return
    // ตั้งเวลาผลิตอ่านความยาว ภาษา และหมวดจาก config ของโปรแกรมในเครื่อง — ส่งค่าที่เห็นในแผงไปก่อนเริ่ม
    await api(await localApp(), '/api/clip-settings', { minutes: S.minutes, language: S.language, ...(S.genre && { genre: S.genre }) })
  } catch (err) {
    $('prodStatus').textContent = err.message
    return
  }
  await prodCommand('/api/production/start', { settings: f })
})
$('prodStop').addEventListener('click', () => prodCommand('/api/production/stop', {}))
async function prodCommand(path, body) {
  if (prodCommandBusy) return
  if (path.endsWith('/start')) {
    clearTimeout(prodSaveTimer)
    ++prodSaveRevision
  }
  prodCommandBusy = true
  renderProd()
  try {
    // Serialize mutations, including a debounce that fires while Stop is in flight.
    const operation = prodSettingsWrites.then(() => prodCall(path, body))
    prodSettingsWrites = operation
    const ok = await operation
    if (ok && path.endsWith('/start')) {
      $('prodSaveState').classList.remove('error')
      $('prodSaveState').textContent = 'บันทึกและเปิดผลิตแล้ว'
    }
  } finally { prodCommandBusy = false; renderProd() }
}
$('prodReadyPlay').addEventListener('click', () => prodCall('/api/production/open', { what: 'play', index: 0 }))
$('prodReadyFolder').addEventListener('click', () => prodCall('/api/production/open', { what: 'folder' }))

// ดูสถานะ: ตอนเปิดแผง + ทุก 20 วิ ขณะกำลังผลิตหรือกล่องเปิดอยู่ (ไม่ปลุกโปรแกรมในเครื่องถ้าไม่ได้ใช้)
chrome.runtime.sendMessage({ type: 'ENSURE_APP' }).then((app) => app?.ok && api(app, '/api/production')).then((p) => {
  if (!p) return
  prod = p
  renderProd()
  if (p.state.active) $('prodBox').open = true
}).catch(() => {})
// ยังไม่ได้สถานะเลย (เปิดแผงตอนโปรแกรมในเครื่องยังเปิดไม่เสร็จ) → ลองใหม่เองช่วง 2 นาทีแรก
// เดิมไม่ลองอีก: กล่อง 🏭 ค้างหน้าตาเริ่มต้น ปุ่ม "เริ่มผลิต" กดไม่ได้จนกว่าจะปิดแผงเปิดใหม่ (เจอ 18 พ.ย. 2026)
let prodRetries = 6
setInterval(() => {
  if (prod?.state.active || $('prodBox').open || (!prod && prodRetries-- > 0)) prodCall('/api/production')
}, 20_000)
