/**
 * Service worker — วนรับงานจาก bridge แล้วส่งต่อให้ content script ของเว็บที่เกี่ยวข้อง
 *
 * ข้อควรระวังของ MV3: service worker ถูกฆ่าเมื่อ idle ~30 วิ
 * จึงตั้ง alarm ทุก 1 นาทีมาปลุกให้ poll ใหม่ และ long-poll ฝั่ง bridge ตั้งไว้ 25 วิ
 * เพื่อให้จบก่อนถูกฆ่า
 */

const NATIVE_HOST = 'com.cartoon_auto.bridge'
import { createTabClaims, CLAIM_REFRESH_MS } from './tab-claim.js'

const AGENTS = {
  gemini: { match: 'https://gemini.google.com/app', pattern: 'https://gemini.google.com/*', key: 'geminiTabId' },
  chatgpt: { match: 'https://chatgpt.com/', pattern: ['https://chatgpt.com/*', 'https://chat.openai.com/*'], key: 'chatTabId' },
  // Google Flow ย้ายจาก labs.google/fx/tools/flow มาที่ flow.google.com แล้ว
  // ?hl=en: บัญชีที่ตั้งภาษาไทย Flow จะเป็นภาษาไทย (ปุ่ม "โปรเจ็กต์ใหม่") — ตัวขับหาปุ่มจากข้อความอังกฤษ จึงบังคับภาษาอังกฤษเสมอ
  flow: { match: 'https://flow.google.com/?hl=en', pattern: 'https://flow.google.com/*', key: 'flowTabId' },
  // Gemini เว็บ — ตัวแทน ChatGPT เมื่อ ChatGPT แจ้งเกินโควตา (29 พ.ย. 2026 · ตัวขับเดียวกับตำนานจีน)
  gemini: { match: 'https://gemini.google.com/app', pattern: 'https://gemini.google.com/*', key: 'geminiTabId' },
}
const CONTENT_FILES = {
  gemini: ['content-common.js', 'content-gemini.js'],
  chatgpt: ['selectors.js', 'content-common.js', 'content-chatgpt.js'],
  flow: ['flow-text.js', 'content-flow-agent.js'],
  gemini: ['content-common.js', 'content-gemini.js'],
}

async function settings() {
  const { port = 8765, token = '', enabled = false } = await chrome.storage.local.get(['port', 'token', 'enabled'])
  return { base: `http://127.0.0.1:${port}`, token, enabled }
}

async function post(path, body) {
  const { base, token } = await settings()
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-token': token },
    body: JSON.stringify(body),
  })
}

/** ส่งผลลัพธ์ให้ bridge จนกว่าจะรับจริง — bridge อาจกำลังเปิดใหม่ หรือเน็ตในเครื่องสะดุดชั่วครู่ */
async function postReliable(path, body, { tries = 8 } = {}) {
  let lastError = ''
  for (let i = 0; i < tries; i++) {
    try {
      const res = await post(path, body)
      if (res.ok) return { ok: true }
      lastError = `bridge ตอบ ${res.status}: ${await res.text()}`
      if (res.status === 400 || res.status === 404) break // ส่งซ้ำก็ไม่ผ่าน
    } catch (err) {
      lastError = String(err?.message ?? err)
    }
    await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * 2 ** i)))
  }
  return { ok: false, error: lastError }
}

async function setStatus(text) {
  await chrome.storage.local.set({ status: text, statusAt: Date.now() })
}

// แผงข้างกับคิวอัตโนมัติต้องผ่านจุดเดียวกัน ตั้งแต่ค้นหาแท็บจนเปิดหน้าเสร็จ
const opening = new Map()
const claims = createTabClaims({ scripting: chrome.scripting, id: chrome.runtime.id, name: chrome.runtime.getManifest().name })
const touchedAt = {}
const held = {}
const acquiring = new Set()
const agentName = agent => ({ flow: 'Google Flow', chatgpt: 'ChatGPT', gemini: 'Gemini' })[agent]

function matchesService(agent, url = '') {
  if (agent === 'flow' && /^https:\/\/labs\.google\/fx\/(?:[^/]+\/)?tools\/flow(?:[/?#]|$)/.test(url)) return true
  return [AGENTS[agent].pattern].flat().some(pattern => url.startsWith(pattern.slice(0, -1)))
}

async function existingTabs(agent) {
  // query ด้วย url อย่างเดียวมองไม่เห็นแท็บที่เพิ่งเปิดและยังมีแค่ pendingUrl
  // ห้ามใช้เลขแท็บที่จำไว้ถ้าผู้ใช้เปลี่ยนไปเปิดเว็บอื่นแล้ว
  const tabs = await chrome.tabs.query({})
  return tabs.filter(tab => matchesService(agent, tab.pendingUrl || tab.url))
}

async function findOrOpen(agent, { create = true, focus = false } = {}) {
  const { key, match } = AGENTS[agent]
  const { [key]: savedId } = await chrome.storage.session.get(key)
  for (let attempt = 0; attempt <= 10; attempt++) {
    const all = await existingTabs(agent)
    const tabs = focus ? all : await claims.free(all)
    const existing = tabs.find(t => t.id === savedId) ?? tabs.find(t => t.active && !t.discarded)
      ?? tabs.find(t => !t.discarded) ?? tabs[0]
    if (existing) {
      if (existing.id !== savedId && !focus) await chrome.storage.session.set({ [key]: existing.id })
      return existing
    }
    if (!create) return null
    if (!all.length) {
      const tab = await chrome.tabs.create({ url: match, active: false })
      await chrome.storage.session.set({ [key]: tab.id })
      await waitForLoad(tab.id)
      return await chrome.tabs.get(tab.id)
    }
    // ทุกแท็บกำลังทำงานของแอปอื่น รอแทนการเปิดซ้ำหรือแย่งแท็บ
    if (attempt < 10) await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('แท็บ ' + agentName(agent) + ' กำลังถูกแอปอื่นใช้งานอยู่ ลองอีกครั้งเมื่องานนั้นเสร็จ')
}

function pickTab(agent) {
  if (!opening.has(agent)) opening.set(agent, findOrOpen(agent).finally(() => opening.delete(agent)))
  return opening.get(agent)
}

async function ensureTab(agent, owner = 'queue', create = true) {
  if (held[agent] || acquiring.has(agent)) throw new Error('แท็บ ' + agentName(agent) + ' กำลังทำงานอยู่')
  acquiring.add(agent)
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const tab = create ? await pickTab(agent) : await findOrOpen(agent, { create: false })
      if (!tab) throw new Error('ไม่พบแท็บ ' + agentName(agent) + ' ที่ว่าง เปิดโปรเจกต์ไว้ก่อน')
      if (tab.pendingUrl || tab.status === 'loading') await waitForLoad(tab.id)
      const current = await chrome.tabs.get(tab.id).catch(() => null)
      if (!current || !matchesService(agent, current.pendingUrl || current.url)) {
        if (current?.url?.startsWith('https://accounts.google.com/')) throw new Error('ลงชื่อเข้าใช้ Google ก่อน แล้วลองใหม่')
        continue
      }
      if (!await claims.claim(tab.id)) continue
      const timer = setInterval(async () => {
        if (owner !== 'queue' && owner !== 'panel' && chrome.runtime.getContexts) {
          const contexts = await chrome.runtime.getContexts({ documentIds: [owner] }).catch(() => null)
          if (contexts?.length === 0) return releaseTab(agent, owner)
        }
        if (held[agent]?.timer === timer) await claims.touch(tab.id)
      }, CLAIM_REFRESH_MS)
      held[agent] = { owner, tabId: tab.id, timer }
      return current
    }
    throw new Error('ยังใช้แท็บ ' + agentName(agent) + ' ไม่ได้ กรุณาลองอีกครั้ง')
  } finally {
    acquiring.delete(agent)
  }
}

function releaseTab(agent, owner = 'queue') {
  const h = held[agent]
  if (!h || h.owner !== owner) return
  if (h.releasing) return h.releasing
  clearInterval(h.timer)
  h.releasing = claims.release(h.tabId).catch(() => {}).finally(() => { delete held[agent] })
  return h.releasing
}

async function panelTab(agent, action, owner = 'panel') {
  if (!Object.hasOwn(AGENTS, agent)) throw new Error('ไม่รู้จักเว็บที่ขอ')
  if (action === 'release') return releaseTab(agent, owner)
  if (action === 'find') return findOrOpen(agent, { create: false, focus: true })
  if (action === 'focus') {
    const tab = await findOrOpen(agent, { create: false, focus: true }) ?? await pickTab(agent)
    await chrome.tabs.update(tab.id, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true })
    return tab
  }
  const tab = await ensureTab(agent, owner, action !== 'existing')
  try {
    if (action !== 'existing') await prepareHome(agent, tab)
    await claims.touch(tab.id)
    return tab
  } catch (err) {
    await releaseTab(agent, owner)
    throw err
  }
}

function waitForLoad(tabId) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(listener)
      resolve()
    }
    const listener = (id, change) => { if (id === tabId && change.status === 'complete') done() }
    const timer = setTimeout(done, 30_000)
    chrome.tabs.onUpdated.addListener(listener)
    chrome.tabs.get(tabId).then(tab => {
      if (!tab.pendingUrl && tab.status === 'complete') done()
    }).catch(done)
  })
}

/**
 * Flow เป็นแท็บในหน้าต่างเดิมเสมอ — ไม่เปิดหน้าต่างใหม่
 * ผู้ใช้ (31 ต.ค. 2026): "มันเปิดหน้าต่างใหม่ตอน google flow เลยงง ให้เปิดเป็นแท็บใหม่นะ"
 *
 * เหตุที่เคยย้ายไปหน้าต่างแยก: แผงข้างของ Chrome บีบแท็บเหลือ ~350-1000px แล้ว Flow ซ่อนปุ่ม Agent (หน้าแบบมือถือ)
 * ตอนนี้ปิดแผงข้างเฉพาะแท็บ Flow แทน: ตอนดูแท็บ Flow แผงหลบให้ หน้ากว้างเต็มหน้าต่าง · แท็บอื่นยังเห็นแผงตามปกติ
 * แผงข้างแค่แสดงความคืบหน้า (งานจริงรันในโปรแกรมในเครื่อง) ซ่อนบนแท็บ Flow จึงไม่กระทบงาน
 * ต้องเรียกก่อนโหลดหน้า Flow เพื่อให้ Flow วาดช่องพิมพ์แบบกว้างตั้งแต่แรก
 */
async function keepFlowInTab(tab) {
  await chrome.sidePanel.setOptions({ tabId: tab.id, enabled: false }).catch(() => {})
  // แท็บ Flow ที่รุ่นก่อนย้ายไปอยู่หน้าต่างแยกตัวเดียว → ย้ายกลับมาเป็นแท็บท้ายสุดของหน้าต่างหลัก (หน้าต่างที่ว่างแล้วปิดเอง)
  const sameWindow = await chrome.tabs.query({ windowId: tab.windowId }).catch(() => [])
  if (sameWindow.length !== 1) return
  const others = (await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => [])).filter(
    (w) => w.id !== tab.windowId && !!w.incognito === !!tab.incognito,
  )
  if (!others.length) return
  const last = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null)
  const target = others.find((w) => w.id === last?.id) ?? others[0]
  await chrome.tabs.move(tab.id, { windowId: target.id, index: -1 }).catch(() => {})
}

/** โหลด URL ในแท็บแล้วรอจนเสร็จ (สูงสุด 30 วิ) + เผื่อ SPA render อีกนิด */
async function loadInTab(tabId, url, settleMs) {
  await chrome.tabs.update(tabId, { url, active: true })
  await waitForLoad(tabId)
  await new Promise((r) => setTimeout(r, settleMs))
}

/**
 * Chrome แปลหน้าไปแล้ว (คลาส translated-ltr/rtl ที่ <html>) — ชื่อปุ่ม/รุ่น/ไอคอนเปลี่ยนทั้งหน้า ตัวขับหาปุ่มไม่เจอ
 * no-translate.js กันไว้ตั้งแต่เริ่มโหลดแล้ว ถ้ายังหลุด → โหลดใหม่หนึ่งครั้งก่อนส่งงาน (ยังแปลอยู่ ตัวขับบอกสาเหตุใน error เอง)
 */
async function reloadIfTranslated(tabId, url, settleMs) {
  const [probe] = await chrome.scripting
    .executeScript({ target: { tabId }, func: () => /\btranslated-(ltr|rtl)\b/.test(document.documentElement.className || '') })
    .catch(() => [])
  if (!probe?.result) return
  console.warn('หน้าเว็บถูก Chrome แปลอยู่ — โหลดใหม่หนึ่งครั้ง', url)
  await loadInTab(tabId, url, settleMs)
}

/** เปิด Flow เป็นภาษาอังกฤษ — ตัวขับอ่านข้อความบนปุ่มภาษาอังกฤษ */
function withEnglish(url) {
  const u = new URL(url)
  u.searchParams.set('hl', 'en')
  return u.toString()
}

// รักษาบัญชี Google ที่เลือกไว้ในแท็บเดิม
function homeUrl(agent, tab) {
  const account = tab.url?.match(/^https:\/\/(?:gemini|flow)\.google\.com\/u\/(\d+)(?:\/|$)/)
  if (!account) return AGENTS[agent].match
  return AGENTS[agent].match.replace('.com/', '.com/u/' + account[1] + '/')
}

async function prepareHome(agent, tab) {
  const home = homeUrl(agent, tab)
  const active = agent !== 'chatgpt'
  if (tab.url !== home || tab.discarded) {
    await chrome.tabs.update(tab.id, { url: home, ...(active && { active: true }) })
    await waitForLoad(tab.id)
    await new Promise(resolve => setTimeout(resolve, agent === 'flow' ? 3000 : 2500))
  } else if (active && !tab.active) {
    await chrome.tabs.update(tab.id, { active: true })
  }
  if (agent === 'gemini' && (await chrome.tabs.get(tab.id)).url?.startsWith('https://accounts.google.com/')) {
    throw new Error('ลงชื่อเข้าใช้บัญชี Google ในแท็บ Gemini ก่อน แล้วลองใหม่')
  }
  await reloadIfTranslated(tab.id, home, 2500)
}

async function handleJob(job) {
  await setStatus(`กำลังทำ ${job.kind}`)
  const tab = await ensureTab(job.payload.agent ?? jobAgent(job))
  const agent = job.payload.agent ?? jobAgent(job)

  // Flow: เริ่มจากหน้าแรกทุกครั้ง → content script กด New project ได้ project ใหม่ต่อคลิป
  if (agent === 'flow' && job.kind === 'generate-images') {
    // คลิปนี้เคยมี project ใน Flow แล้ว → กลับไป project เดิม (ตัวละครเดิม ไม่เปิด project ใหม่ทุกครั้งที่ลองซ้ำ)
    // ลิงก์ project มีได้ทั้ง /project/<id> และ /u/<N>/project/<id> (บัญชีที่ 2 ขึ้นไป)
    const url = /^https:\/\/flow\.google\.com\/(?:u\/\d+\/)?project\//.test(job.payload.projectUrl ?? '') ? withEnglish(job.payload.projectUrl) : homeUrl('flow', tab)
    await keepFlowInTab(tab) // เป็นแท็บ ไม่ใช่หน้าต่างใหม่ · แผงข้างหลบบนแท็บนี้ หน้า Flow จึงกว้างพอมีปุ่ม Agent
    if (tab.url !== url || tab.discarded) await loadInTab(tab.id, url, 3000)
    else if (!tab.active) await chrome.tabs.update(tab.id, { active: true })
    await reloadIfTranslated(tab.id, url, 3000)
    // project เดิมเปิดไม่ได้ (เป็นของบัญชี Google อื่น/ถูกลบ) → Flow พาไปหน้า /404 "Project not found" ที่ไม่มีปุ่ม New project
    // → กลับหน้าแรกแล้วเปิด project ใหม่แทน ไม่ล้มทั้งคลิป (เจอจริง 23 พ.ย. 2026)
    const landed = url === AGENTS.flow.match ? '' : ((await chrome.tabs.get(tab.id).catch(() => null))?.url ?? '')
    if (/^https:\/\/flow\.google\.com\/(?:u\/\d+\/)?404\b/.test(landed)) {
      console.warn('เปิด project เดิมของ Flow ไม่ได้ (Project not found) — เปิด project ใหม่แทน', url)
      // หน้าแรกของบัญชีเดียวกัน (/u/N/ ถ้ามี) — content script กด New project ต่อเอง
      await loadInTab(tab.id, withEnglish(url.split('?')[0].replace(/project\/.*$/, '')), 3000)
    }
  }

  // ChatGPT: แชตใหม่ = โหลดหน้าแรกใหม่ (แบบเดียวกับแผงข้าง) — กดปุ่ม New chat จาก content script ไม่ได้ผลกับหน้ารุ่นใหม่ (ต.ค. 2026)
  // โหลดจากตรงนี้ก่อนส่งงาน เพราะถ้าให้ content script โหลดหน้าเอง ตัวมันจะหายไปกลางงาน
  if ((agent === 'chatgpt' || agent === 'gemini') && job.kind === 'prompt' && job.payload.newChat !== false) {
    await prepareHome(agent, tab)
  }

  await claims.touch(tab.id)
  const response = await chrome.tabs.sendMessage(tab.id, { type: 'RUN_JOB', job }).catch(async (err) => {
    // content script ยังไม่ถูกฉีด (เช่นเปิดหน้าค้างไว้ตั้งแต่ก่อนติดตั้ง) → ฉีดเองแล้วลองใหม่
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: CONTENT_FILES[agent] ?? CONTENT_FILES.chatgpt,
    })
    return chrome.tabs.sendMessage(tab.id, { type: 'RUN_JOB', job })
  })

  if (response?.ok) {
    await setStatus(`เสร็จ ${job.kind}`)
  } else if (response) {
    await postReliable('/error', { id: job.id, message: response.error ?? 'ไม่มีคำตอบจาก content script' })
    await setStatus(`ล้มเหลว: ${response.error ?? 'ไม่ทราบสาเหตุ'}`)
  }
  // ไม่มี response = service worker ถูกปลุกใหม่ระหว่างรอ — content script ยังทำงานต่อและส่งผลเอง
}

function jobAgent(job) {
  return job.agent ?? 'chatgpt'
}

/**
 * แต่ละเว็บ (ChatGPT / Flow) มีคิวของตัวเอง — งาน Flow ที่ใช้ 30 นาทีต้องไม่บังงาน ChatGPT
 * และห้ามรับงานใหม่ของเว็บเดียวกันจนกว่างานเดิมจะจบ (ใช้แท็บเดียวกัน)
 */
const busy = new Set()
let polling = false
async function pollLoop() {
  if (polling) return
  polling = true
  try {
    for (;;) {
      const { base, token, enabled } = await settings()
      if (!enabled || !token) {
        await setStatus('ปิดอยู่')
        return
      }
      // แผงข้างกำลังถาม ChatGPT ตรงๆ (หัวข้อ/บท/prompt ภาพ) → ยังไม่รับงาน ChatGPT จาก bridge
      // ไม่งั้นงานจากคิว (เช่น AI ตรวจคลิปของโหมดโพสต์) โหลดแท็บใหม่ทับคำตอบที่กำลังมา
      const { chatAskUntil = 0 } = await chrome.storage.session.get('chatAskUntil')
      const free = Object.keys(AGENTS).filter((a) => !busy.has(a) && !held[a] && !acquiring.has(a) && !(a === 'chatgpt' && chatAskUntil > Date.now()))
      if (!free.length) {
        await new Promise((r) => setTimeout(r, 5000))
        continue
      }
      const results = await Promise.all(
        free.map(async (agent) => {
          try {
            const res = await fetch(`${base}/job?agent=${agent}&v=${encodeURIComponent(chrome.runtime.getManifest().version)}`, { headers: { 'x-bridge-token': token } })
            if (res.status === 401) return 'auth'
            if (res.status === 409) return 'stale' // ไฟล์ extension เป็นรุ่นใหม่แล้ว แต่ตัวที่โหลดอยู่ยังเป็นรุ่นเก่า
            if (res.status !== 200) return 'idle'
            const job = await res.json()
            busy.add(agent)
            handleJob({ ...job, agent })
              .catch((err) => {
                let message = String(err?.message ?? err)
                // แท็บหายกลางงาน = มีคนปิดแท็บ Flow / ChatGPT ที่ extension เปิดให้
                if (/No tab with id/i.test(message)) {
                  message = `แท็บ ${agentName(agent)} ถูกปิดระหว่างทำงาน — อย่าปิดแท็บที่ extension เปิดให้ กดทำต่อได้เลย (${message})`
                }
                return postReliable('/error', { id: job.id, message })
              })
              .finally(() => {
                busy.delete(agent)
                releaseTab(agent)
              })
            return 'job'
          } catch {
            return 'offline'
          }
        }),
      )
      if (results.includes('stale')) {
        // ไม่รับงานด้วยโค้ดเก่า — ว่างเมื่อไหร่ reload ตัวเอง (งานที่ทำค้างอยู่ทำต่อจนจบก่อน)
        // reload แล้วยังไม่ตรง (เช่นโหลด extension จากคนละโฟลเดอร์กับโปรแกรม) → ไม่ reload วนซ้ำ บอกผู้ใช้แทน
        const { staleReloadAt = 0 } = await chrome.storage.local.get('staleReloadAt')
        if (!busy.size && Date.now() - staleReloadAt > 5 * 60_000) {
          await setStatus('extension มีรุ่นใหม่ — กำลังโหลดใหม่')
          await chrome.storage.local.set({ staleReloadAt: Date.now() })
          return chrome.runtime.reload()
        }
        await setStatus(busy.size ? 'extension มีรุ่นใหม่ — จะโหลดใหม่เมื่องานนี้เสร็จ' : 'extension ไม่ตรงรุ่นกับโปรแกรม — กด reload ที่ chrome://extensions')
        await new Promise((r) => setTimeout(r, 30_000))
        continue
      }
      if (results.includes('auth')) {
        await setStatus('token ไม่ตรงกับ .env')
        return
      }
      if (results.every((r) => r === 'offline')) {
        await setStatus('ต่อ bridge ไม่ได้ — รัน node bridge/server.js หรือยัง')
        await new Promise((r) => setTimeout(r, 5000))
      } else if (!results.includes('job') && !busy.size) {
        await setStatus('รองาน...')
      }
    }
  } finally {
    polling = false
  }
}

/**
 * แผงข้างเปิดมาแล้วพร้อมใช้: ให้ native host เปิด bridge (ถ้ายังไม่เปิด) และส่ง token มา
 * ตั้งค่าเองทั้งหมด — ผู้ใช้ไม่ต้องคัดลอกรหัสหรือรันไฟล์ใดๆ
 */
async function ensureApp() {
  let info
  try {
    info = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'ensure' })
  } catch (err) {
    const notInstalled = /not found|forbidden/i.test(String(err?.message))
    return {
      ok: false,
      error: notInstalled
        ? 'ยังไม่ได้เชื่อมกับ Chrome (ตัวติดตั้งยังไม่ได้รันจนจบ หรือย้ายโฟลเดอร์มา)'
        : `ติดต่อโปรแกรมไม่ได้: ${err?.message ?? err}`,
    }
  }
  if (!info?.ok) return { ok: false, error: info?.error ?? 'เปิดโปรแกรมไม่สำเร็จ' }

  await chrome.storage.local.set({ port: info.port, token: info.token, enabled: true })
  pollLoop()
  return { ok: true, url: info.url, token: info.token }
}

/**
 * ทำคลิปอัตโนมัติจบ (สำเร็จหรือหยุดกลางทาง) → แจ้งเตือนบนเครื่อง แม้ปิดแผงข้างไปแล้ว
 * เช็กทุกนาทีพร้อม alarm ที่ปลุก service worker อยู่แล้ว
 */
async function checkAutopilot() {
  const { base, token, enabled } = await settings()
  if (!enabled || !token) return
  const a = await fetch(`${base}/api/autopilot`, { headers: { 'x-bridge-token': token } })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
  const st = a?.status
  // ตัวเลข % บนไอคอน extension
  const running = a?.run?.status === 'running' || st?.status === 'running'
  const badge = running ? `${a?.progress?.percent ?? 0}%` : st?.status === 'done' && Date.now() - st.updatedAt < 30 * 60_000 ? '✓' : ['failed', 'error'].includes(st?.status) ? '!' : ''
  chrome.action.setBadgeText({ text: badge }).catch(() => {})
  if (badge) chrome.action.setBadgeBackgroundColor({ color: running ? '#0a7488' : st?.status === 'done' ? '#2b7552' : '#b8432a' }).catch(() => {})
  if (!st || !['done', 'failed'].includes(st.status)) return
  const key = `${st.slug}:${st.updatedAt}`
  const { notifiedAutopilot } = await chrome.storage.local.get('notifiedAutopilot')
  if (notifiedAutopilot === key) return
  await chrome.storage.local.set({ notifiedAutopilot: key })
  if (Date.now() - st.updatedAt > 30 * 60_000) return // งานเก่าตั้งแต่ก่อนเปิด Chrome — ไม่ต้องเตือน
  const done = st.status === 'done'
  chrome.notifications.create(key, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title: done ? 'ทำคลิปเสร็จแล้ว 🎬' : 'ทำคลิปอัตโนมัติหยุดกลางทาง',
    message: done ? st.title : `${st.title}\n${st.error ?? ''}\nกดทำคลิปอัตโนมัติอีกครั้งเพื่อทำต่อ`,
    priority: 2,
    requireInteraction: true,
  })
}

chrome.notifications?.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id)
  const win = await chrome.windows.getLastFocused().catch(() => null)
  if (win) chrome.sidePanel.open({ windowId: win.id }).catch(() => {})
})

// กดไอคอน = เลื่อนแผงข้างออกมา
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('poll', { periodInMinutes: 1 })
  pollLoop()
})
chrome.runtime.onStartup.addListener(pollLoop)
chrome.alarms?.onAlarm.addListener(() => {
  pollLoop()
  checkAutopilot()
  checkExtensionUpdate()
})

/**
 * ไฟล์ของ extension เปลี่ยน (แก้โค้ดแล้ว) → reload ตัวเองเมื่อไม่มีงานค้าง ไม่ต้องเข้า chrome://extensions เอง
 * ลายนิ้วมือตอนโหลดเก็บใน storage.session (ล้างเองทุกครั้งที่ extension reload)
 */
async function checkExtensionUpdate() {
  const { base, token, enabled } = await settings()
  if (!enabled || !token) return
  const info = await fetch(`${base}/ext-version`, { headers: { 'x-bridge-token': token } })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
  if (!info?.version) return
  const { extVersion } = await chrome.storage.session.get('extVersion')
  if (!extVersion) return chrome.storage.session.set({ extVersion: info.version })
  if (extVersion === info.version || info.busy || busy.size || Object.keys(held).length || acquiring.size) return
  chrome.runtime.reload()
}
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'SERVICE_TAB') {
    panelTab(msg.agent, msg.action, _sender.documentId)
      .then(tab => sendResponse({ ok: true, tab }))
      .catch(err => sendResponse({ ok: false, error: err.message }))
    return true
  }
  // ส่ง STOP เฉพาะแท็บที่ Cartoon Auto ใช้งานอยู่
  if (msg.type === 'STOP_ALL_TABS') {
    ;(async () => {
      const ids = new Set(Object.values(held).map(h => h.tabId))
      await Promise.all([...ids].map(id => chrome.tabs.sendMessage(id, { type: 'STOP' }).catch(() => null)))
      sendResponse({ ok: true, tabs: ids.size })
    })()
    return true
  }
  if (msg.type === 'FLOW_TRUSTED_ENTER') {
    const sender = _sender
    if (!sender.tab?.id || !/^https:\/\/flow\.google\.com\//.test(sender.tab.url ?? '')) {
      sendResponse({ ok: false, error: 'คำขอไม่ได้มาจากแท็บ Google Flow' })
      return
    }
    ;(async () => {
      const target = { tabId: sender.tab.id }
      const command = (method, params) => new Promise((resolve, reject) => {
        chrome.debugger.sendCommand(target, method, params, (result) =>
          chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result))
      })
      let attached = false
      try {
        await new Promise((resolve, reject) => {
          chrome.debugger.attach(target, '1.3', () =>
            chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve())
        })
        attached = true
        // ต่อ debugger แล้ว Chrome ขึ้นแถบ "กำลังแก้ไขข้อบกพร่อง" หน้าเว็บหดลง → รอ layout นิ่งก่อน แล้วโฟกัสช่องพิมพ์ใหม่
        await new Promise((r) => setTimeout(r, 400))
        if (msg.click) {
          // ทางสำรอง: กดปุ่มส่ง (ลูกศร) ด้วยเมาส์จริง — หาตำแหน่งหลังต่อ debugger แล้ว เพราะหน้าเลื่อนไปตามแถบ
          const labels = JSON.stringify(Array.isArray(msg.labels) ? msg.labels : [])
          const probe = await command('Runtime.evaluate', {
            returnByValue: true,
            expression: `(() => {
              const labels = ${labels}
              const b = [...document.querySelectorAll('button')].find((el) => labels.includes(el.getAttribute('aria-label')) && el.getBoundingClientRect().width > 0 && !el.disabled)
              if (!b) return null
              b.scrollIntoView({ block: 'center' })
              const r = b.getBoundingClientRect()
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
            })()`,
          })
          const at = probe?.result?.value
          if (!at) return { ok: false, error: 'ไม่เจอปุ่มส่งที่กดได้' }
          const mouse = { x: at.x, y: at.y, button: 'left', clickCount: 1 }
          await command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
          await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse })
          await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse })
          return { ok: true, method: 'click' }
        }
        await command('Runtime.evaluate', {
          expression: `(() => {
            const ed = [...document.querySelectorAll('flow-base-prompt-box .ProseMirror, flow-creative-agent-prompt-box .ProseMirror, flow-prompt-box .ProseMirror')]
              .find((e) => e.getBoundingClientRect().width > 0 && !e.closest('flow-agent-panel'))
            if (!ed || document.activeElement === ed) return
            ed.focus()
            const sel = getSelection(); sel.selectAllChildren(ed); sel.collapseToEnd()
          })()`,
        })
        const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
        await command('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' })
        await command('Input.dispatchKeyEvent', { type: 'keyUp', ...enter })
        return { ok: true, method: 'enter' }
      } catch (err) {
        return { ok: false, error: err?.message ?? String(err) }
      } finally {
        if (attached) await new Promise((resolve) => chrome.debugger.detach(target, () => resolve()))
      }
    })().then(sendResponse)
    return true
  }
  // วาง prompt ลงช่องพิมพ์ของ ChatGPT จากฝั่งหน้าเว็บเอง (world MAIN) — paste ที่ยิงจาก content script ไม่ลงช่องพิมพ์ (เจอจริง ต.ค. 2026)
  if (msg.type === 'CHATGPT_PASTE') {
    if (!_sender.tab?.id || !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(_sender.tab.url ?? '')) {
      sendResponse({ ok: false, error: 'คำขอไม่ได้มาจากแท็บ ChatGPT' })
      return
    }
    chrome.scripting
      .executeScript({
        target: { tabId: _sender.tab.id },
        world: 'MAIN',
        args: [msg.text, msg.selectors],
        func: (text, selectors) => {
          const el = selectors.map((s) => document.querySelector(s)).find(Boolean)
          if (!el) return false
          el.focus()
          const data = new DataTransfer()
          data.setData('text/plain', text)
          el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
          return true
        },
      })
      .then(([r]) => sendResponse({ ok: !!r?.result, error: r?.result ? undefined : 'ไม่เจอช่องพิมพ์' }))
      .catch((err) => sendResponse({ ok: false, error: String(err?.message ?? err) }))
    return true
  }
  if (msg.type === 'ENSURE_APP') {
    ensureApp().then(sendResponse)
    return true
  }
  if (msg.type === 'WAKE') {
    pollLoop()
    sendResponse({ ok: true })
  }
  if (msg.type === 'PARTIAL' || msg.type === 'RESULT' || msg.type === 'ERROR') {
    const path = { PARTIAL: '/partial', RESULT: '/result', ERROR: '/error' }[msg.type]
    postReliable(path, msg.body).then(sendResponse)
    return true
  }
  // PROGRESS ทุก 20 วิ = heartbeat ด้วย — ปลุก service worker และบอก bridge ว่างานยังไม่หลุด
  if (msg.type === 'PROGRESS') {
    if (!polling) pollLoop()
    // งาน Flow ยาวเป็นสิบนาที — ต่ออายุป้ายเจ้าของแท็บทุกครั้งที่มีความคืบหน้า (service worker อาจถูกปลุกใหม่ ตัวจับเวลาหาย)
    if (_sender.tab?.id && Date.now() - (touchedAt[_sender.tab.id] ?? 0) > CLAIM_REFRESH_MS) {
      touchedAt[_sender.tab.id] = Date.now()
      claims.touch(_sender.tab.id).catch(() => {})
    }
    post('/progress', msg.body)
      .then((res) => res.json())
      .then((data) => sendResponse({ ok: true, cancelled: !!data?.cancelled }))
      .catch(() => sendResponse({ ok: true }))
    return true
  }
})
