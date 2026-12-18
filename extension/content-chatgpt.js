(() => {
if (globalThis.__cartoon_content_chatgpt) return // ฉีดซ้ำ → ไม่เพิ่ม listener ซ้ำ
globalThis.__cartoon_content_chatgpt = true

/**
 * ขับ ChatGPT — ข้อ 1 ของสเปก: new chat → วาง prompt → enter → ดึงคำตอบกลับ
 *
 * งานที่รับ: { kind: 'prompt', payload: { prompt, newChat } }
 * ตอบกลับ: { text } ให้ฝั่ง pipeline เอาไปเขียนเป็นไฟล์เอง
 */
const { typeInto, pressEnter, toBridge, heartbeat, pasteFiles } = bridgeHelpers
const S = SELECTORS.chatgpt

// ปุ่มหยุดในแผงข้าง → ตั้งธง stopped ให้ทุกจุดที่รออยู่เลิกรอทันที
let stopped = false
const guard = () => {
  if (stopped) throw new Error('หยุดแล้ว')
}
const waitFor = (fn, opts) => bridgeHelpers.waitFor(() => (guard(), fn()), opts)
const sleep = async (ms) => {
  await bridgeHelpers.sleep(ms)
  guard()
}

/**
 * เปิดแชตใหม่แล้วรอจนหน้าว่างจริง — SPA ลบแชตเก่าออกช้าได้หลายวินาที ถ้านับคำตอบตอนแชตเก่ายังค้าง
 * คำตอบใหม่ (ใบที่ 1) จะเท่ากับจำนวนเดิม → ไม่เคยรู้ว่าตอบจบ ค้างรอ 30 นาที (เจอจริง ก.ย. 2026)
 */
async function startNewChat() {
  const empty = () => location.pathname === '/' && !assistantTurns().length && pick(S.input)
  // service worker โหลดหน้าแรกให้ก่อนส่งงานแล้ว — หน้าว่างอยู่แล้วก็ไม่ต้องกดอะไร
  if (await waitFor(empty, { timeout: 8000, label: 'หน้าแชตใหม่' }).then(() => true, () => false)) return sleep(500)
  for (let attempt = 0; attempt < 2; attempt++) {
    // เจาะจงปุ่มที่มองเห็น — ในแถบข้างมีปุ่ม "New chat in <โปรเจกต์>" ซ่อนอยู่หลายปุ่ม กดผิดจะไปเปิดแชตในโปรเจกต์อื่น
    const btn = [...document.querySelectorAll('a[data-testid="create-new-chat-button"], button[aria-label="New chat" i], button[aria-label="แชทใหม่"], button[aria-label="แชตใหม่"]')].find((b) => b.offsetParent) ?? pick(S.newChat)
    if (btn) btn.click()
    else if (location.pathname !== '/') {
      // ไม่เจอปุ่ม → ไปหน้าแรกตรงๆ (SPA จะ reset เป็น chat ใหม่เอง)
      location.href = 'https://chatgpt.com/'
      await sleep(3000)
    }
    if (await waitFor(empty, { timeout: 10_000, label: 'แชตใหม่' }).then(() => true, () => false)) return sleep(500)
  }
  throw new Error('เปิดแชตใหม่ใน ChatGPT ไม่สำเร็จ — แชตเก่ายังค้างอยู่บนหน้า')
}

/**
 * ล้างช่องพิมพ์ก่อนวางงาน — ChatGPT จำไฟล์/รูปที่แนบค้างไว้ในช่องพิมพ์ข้ามการกด New chat ได้
 * (เคยมีรูปจากงานอื่นติดไปกับ prompt กำกับภาพ) และข้อความร่างที่ค้างอยู่ก็จะไปปนกับ prompt
 */
/**
 * อ่านบทสนทนา — รองรับ DOM สองรุ่น
 * รุ่นเก่า: กล่องข้อความมี [data-message-author-role] · ปุ่ม copy อยู่ใน article / conversation-turn
 * รุ่นใหม่ (ตรวจกับหน้าจริง ต.ค. 2026): ไม่มี attribute นั้นแล้ว คำตอบอยู่ในกล่องที่ครอบหัว sr-only
 *   h4[data-conversation-role="assistant"] ("ChatGPT said:") · แถบปุ่มใต้คำตอบ (.turn-action-controls) เป็นลูกตรงของกล่องกลุ่มที่ครอบทั้งคำถาม-คำตอบ
 *   ข้อความของผู้ใช้ก็มีปุ่ม Copy ของตัวเองอยู่ลึกลงไป — จึงต้องเจาะจงลูกตรงเท่านั้น ไม่งั้นเข้าใจว่าตอบจบตั้งแต่ยังไม่เริ่มพิมพ์
 */
const NEW_HEAD = 'h4[data-conversation-role="assistant"]'
const assistantTurns = () => {
  const old = document.querySelectorAll('[data-message-author-role="assistant"]')
  const headed = [...document.querySelectorAll(NEW_HEAD)].map(h => h.parentElement)
    .filter(turn => ![...old].some(message => turn.contains(message)))
  return [...old, ...headed].sort((a, b) => a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
}
const userTurns = () => [...document.querySelectorAll('[data-message-author-role="user"], [data-user-message-bubble]')]
// คำตอบที่อ้างไฟล์แนบของ prompt ยาวจะมีป้าย "Pasted text" แทรกท้ายประโยค — ไม่ใช่เนื้อคำตอบ
const CITATION = /[ \t]*Pasted text(?:\([\d-]+\))?(?:\.txt)?/g
/**
 * ตาราง → markdown (| a | b |) — หน้ารุ่นใหม่ (ต.ค. 2026) ห่อข้อความทุกช่องด้วย <p> innerText จึงแตกแต่ละช่องเป็นคนละบรรทัด
 * ไม่ใช่แถวละบรรทัดคั่น tab อย่างเดิม ตัวอ่านตารางหัวข้อ/shotlist เลยไม่เจอแถวสักแถว
 */
function tableMarkdown(table) {
  return [...table.rows]
    .map((r, i) => {
      const cells = [...r.cells]
      const line = `| ${cells.map((c) => c.innerText.replace(/\s+/g, ' ').replace(/\|/g, '/').trim()).join(' | ')} |`
      return i === 0 && cells.some((c) => c.tagName === 'TH') ? `${line}\n|${' --- |'.repeat(cells.length)}` : line
    })
    .join('\n')
}
function turnText(turn) {
  let text = turn?.innerText ?? ''
  const head = turn?.querySelector(`:scope > ${NEW_HEAD}`)?.innerText
  if (head && text.startsWith(head)) text = text.slice(head.length)
  for (const table of turn?.querySelectorAll('table') ?? []) {
    const raw = table.innerText.trim()
    const at = raw ? text.indexOf(raw) : -1
    text = at >= 0 ? text.slice(0, at) + tableMarkdown(table) + text.slice(at + raw.length) : `${text}\n\n${tableMarkdown(table)}`
  }
  return text.replace(CITATION, '').trim()
}
function turnFinished(turn) {
  const old = turn.closest('article, [data-testid^="conversation-turn"]')
  if (old && pick(S.copyButton, old)) return true
  // กล่องกลุ่มอยู่เหนือคำตอบ 2-3 ชั้น (แต่ละบทสนทนาไม่เท่ากัน) — ไล่ขึ้นไปหาชั้นที่มีแถบปุ่มเป็นลูกตรง
  // ปุ่มไม่มี data-testid · ป้ายเปลี่ยนตามภาษา (Copy / คัดลอก) — ป้ายไม่ตรงก็ยังนับแถบปุ่มแทน:
  // แถบใต้คำตอบมีปุ่ม Copy · Rate · Read aloud · Share · Regenerate · More (6 ปุ่ม) และโผล่เมื่อตอบจบเท่านั้น
  for (let el = turn.parentElement, i = 0; el && i < 5; el = el.parentElement, i++) {
    const bar = el.querySelector(':scope > [class*="turn-action-controls"]')
    if (!bar) continue
    if (bar.querySelector('button[aria-label^="Copy" i], button[aria-label^="คัดลอก"]')) return true
    if (bar.querySelectorAll('button').length >= 4) return true
  }
  return false
}

/**
 * ChatGPT ตอบไม่สำเร็จ — ข้อความ error ขึ้นในกล่องคำตอบแทนเนื้อหา (เจอจริง ต.ค. 2026)
 * เดิมเก็บ "This response couldn't load" (27 ตัวอักษร) ไปเป็นบท · หรือถ้าปุ่มหยุดค้างไว้ด้วย รอจนครบ 30 นาทีต่อรอบ
 * ดูเฉพาะคำตอบสั้นๆ ที่ทั้งบรรทัดเป็นข้อความ error — บทจริงที่บังเอิญมีคำเหล่านี้ไม่โดน
 */
const ERROR_LINE = /^(this response couldn.?t load|something went wrong\b.*|an error occurred\b.*|there was an error generating a response\b.*|network error\b.*|hmm\.*\s*something seems to have gone wrong\b.*|error in message stream|เกิดข้อผิดพลาด.*|โหลดคำตอบนี้ไม่ได้.*|ไม่สามารถโหลดคำตอบนี้ได้.*)$/i
const LIMIT_LINE = /(you(?:['’]?ve| have) (?:hit|reached) (?:your|our|the|a) .*limit|usage (cap|limit)|too many requests|ถึงขีดจำกัด|เกินโควตา|ใช้โควตา(?:ครบ|หมด))/i
function chatgptError(text) {
  const t = String(text ?? '').trim()
  if (!t || t.length > 400) return null
  const lines = t.split(/\n+/).map((l) => l.trim()).filter(Boolean)
  if (lines.some((l) => LIMIT_LINE.test(l))) return `ChatGPT แจ้งว่าใช้เกินโควตา — "${t.slice(0, 120)}" · รอให้โควตากลับมา หรือเปลี่ยนบัญชี/อัปเกรดแพ็กเกจ`
  const line = lines.find((l) => ERROR_LINE.test(l))
  return line ? `ChatGPT ตอบไม่สำเร็จ ("${line.slice(0, 80)}") — เปิดแชตใหม่ลองอีกครั้ง` : null
}
// ข้อความ error นิ่งเกินนี้ (แม้ปุ่มหยุดยังค้าง) = ChatGPT จะไม่ตอบต่อแล้ว
function checkQuotaNotice() {
  // โควตาอาจแสดงในหน้าต่างแจ้งเตือนแทนคำตอบ ห้ามค้นทั้งหน้าเพราะอาจตรงกับเนื้อหาของบท
  for (const el of document.querySelectorAll('[role="alert"], [role="alertdialog"], [role="dialog"]')) {
    if (!el.getClientRects().length || el.closest('[data-message-author-role]')) continue
    const failure = chatgptError(el.innerText)
    if (failure?.startsWith('ChatGPT แจ้งว่าใช้เกินโควตา')) throw new Error(failure)
  }
}
const ERROR_SETTLE_MS = 8000
const RETRY_SETTLE_MS = 20_000
const MAX_RETRIES = 2

/**
 * ปุ่ม Retry ที่ ChatGPT แสดงคู่กับข้อความ error — ยังไม่มี data-testid ให้จับ จึงหาจากป้ายปุ่ม
 * ไล่จากกล่องคำตอบขึ้นไปทีละชั้น (ปุ่มอยู่ในกล่องคำตอบหรือแถบปุ่มของกลุ่มคำถาม-คำตอบ) แล้วค่อยหาทั้งพื้นที่แชต
 */
const RETRY_LABEL = /^(retry|try again|regenerate|ลองอีกครั้ง|ลองใหม่(อีกครั้ง)?|สร้างใหม่|สร้างคำตอบใหม่)$/i
function retryButton(turn) {
  const label = (b) => (b.getAttribute('aria-label') || b.textContent || '').trim()
  const usable = (b) => !!b.offsetParent && !b.disabled && RETRY_LABEL.test(label(b))
  for (let el = turn, i = 0; el && i < 6; el = el.parentElement, i++) {
    const hit = [...el.querySelectorAll('button')].find(usable)
    if (hit) return hit
  }
  return [...document.querySelectorAll('main button')].find(usable) ?? null
}

// ป้ายปุ่มลบไฟล์แนบเป็น "Remove <ชื่อไฟล์>" (เช่น Remove Pasted text.txt) — เดิมหา "Remove file" จึงไม่เจอ ไฟล์จากรอบที่ล้มค้างสะสม
const REMOVE = 'button[aria-label^="Remove" i], button[aria-label^="ลบ"], button[aria-label^="นำออก"]'
/** ของที่อยู่ในช่องพิมพ์ตอนนี้ — prompt ยาว ChatGPT แปลงเป็นไฟล์แนบ ช่องพิมพ์จึงว่างได้ทั้งที่วางสำเร็จ */
function composerState() {
  const input = pick(S.input)
  return { chars: input?.textContent.trim().length ?? 0, files: (input?.closest('form') ?? document).querySelectorAll(REMOVE).length }
}

/**
 * วาง prompt ลงช่องพิมพ์แล้วตรวจว่าลงจริง (เป็นข้อความ หรือเป็นไฟล์แนบเพิ่มขึ้น)
 * วางจากฝั่งหน้าเว็บก่อน (ผ่าน service worker) ไม่ลงค่อยใช้ typeInto ของ content script
 */
async function fillPrompt(input, prompt) {
  const before = composerState().files
  const filled = () => {
    const s = composerState()
    return s.chars > 0 || s.files > before
  }
  const landed = () => waitFor(filled, { timeout: 5000, interval: 200, label: 'prompt ลงช่องพิมพ์' }).then(() => true, () => false)
  input.focus()
  input.click()
  await chrome.runtime.sendMessage({ type: 'CHATGPT_PASTE', text: prompt, selectors: S.input }).catch(() => null)
  if (await landed()) return
  await typeInto(pick(S.input) ?? input, prompt)
  if (await landed()) return
  throw new Error('วาง prompt ลงช่องพิมพ์ของ ChatGPT ไม่ได้ — ช่องพิมพ์ยังว่างอยู่ · กด F5 ที่แท็บ ChatGPT แล้วสั่งใหม่')
}

async function clearComposer(input) {
  const form = input.closest('form') ?? document
  for (let i = 0; i < 20; i++) {
    const remove = form.querySelector(REMOVE)
    if (!remove) break
    remove.click()
    await sleep(300)
  }
  if (input.isContentEditable ? input.innerText.trim() : input.value) {
    input.focus()
    document.execCommand('selectAll')
    document.execCommand('delete')
    await sleep(200)
  }
  const left = form.querySelectorAll(REMOVE).length
  if (left) throw new Error(`ช่องพิมพ์ของ ChatGPT มีไฟล์แนบค้างอยู่ ${left} ไฟล์ที่เอาออกไม่ได้ — ลบในแท็บ ChatGPT เองแล้วสั่งใหม่`)
}

// สำหรับขั้นหาหัวข้อแบบทำทีละขั้น ให้รับตารางครบห้าแถวได้แม้เว็บไม่แสดงแถบปุ่ม
function hasCompleteTopicTable(text) {
  const rows = [...text.matchAll(/^\|?[^\S\r\n]*([1-5])[^\S\r\n]*[|\t][^\S\r\n]*([^|\t\r\n]+)[|\t]([^|\t\r\n]+?)[^\S\r\n]*\|?[^\S\r\n]*$/gm)]
  return rows.length === 5 && rows.every((row, index) => Number(row[1]) === index + 1 && row[2].trim() && row[3].trim())
}

async function runPrompt(prompt, { newChat = true, attachments = [], expectTopicTable = false } = {}) {
  if (newChat) await startNewChat()

  const input = await waitFor(() => pick(S.input), { label: 'ช่องพิมพ์ของ ChatGPT' })
  await clearComposer(input)
  // รูปตัวละคร: วางรูปก่อน แล้วรอให้ขึ้นเป็นไฟล์แนบ (ปุ่มส่งจะรอจนอัปโหลดเสร็จอีกชั้น)
  if (attachments.length) {
    const before = document.querySelectorAll('form img[src^="blob:"], form img[src^="https:"]').length
    pasteFiles(input, attachments)
    await waitFor(() => document.querySelectorAll('form img[src^="blob:"], form img[src^="https:"]').length >= before + attachments.length, {
      timeout: 30_000,
      label: 'ChatGPT รับรูปตัวละคร',
    }).catch(() => null)
    await sleep(1500)
  }
  await fillPrompt(input, prompt)

  // prompt ยาว ChatGPT แปลงเป็นไฟล์แนบ — รอจนปุ่มส่งพร้อม (แนบเสร็จ) ก่อนกด Enter
  await waitFor(() => {
    const btn = pick(S.send)
    return btn && !btn.disabled
  }, { timeout: 60_000, label: 'ปุ่มส่งของ ChatGPT พร้อม' }).catch(() => null)
  guard()
  await sleep(500)

  // ส่งแล้ว = ข้อความของเราขึ้นในแชต (หรือหน้าเปลี่ยนเป็น /c/...) — โหมดคิดนาน (High) ปุ่ม stop/คำตอบโผล่ช้า
  // ดูแค่สองอย่างนั้นเคยเข้าใจผิดว่ายังไม่ส่ง แล้วฟ้อง "กด Enter แล้วไม่ส่ง" ทั้งที่ส่งไปแล้ว
  // จำ element ของข้อความเดิมไว้ — คำตอบใหม่ = element ที่ไม่อยู่ในชุดนี้ (นับจำนวนพลาดได้ตอนแชตเก่ายังไม่หาย)
  const oldTurns = new Set(assistantTurns())
  const oldUsers = new Set(userTurns())
  const newTurns = () => assistantTurns().filter((t) => !oldTurns.has(t))
  const pathBefore = location.pathname
  const started = () =>
    pick(S.stop) ||
    newTurns().length ||
    userTurns().some((u) => !oldUsers.has(u)) ||
    (location.pathname !== pathBefore && location.pathname.startsWith('/c/'))
  let sent = false
  // สลับวิธี: Enter → คลิกปุ่มส่ง → Enter — ChatGPT บางจังหวะไม่รับ Enter ที่จำลองขึ้น
  for (let attempt = 0; attempt < 3 && !sent; attempt++) {
    const box = pick(S.input) ?? input
    const sendBtn = pick(S.send)
    if (attempt === 1 && sendBtn && !sendBtn.disabled) sendBtn.click()
    else {
      box.focus()
      await pressEnter(box)
    }
    sent = await waitFor(started, { timeout: 8000, label: 'ChatGPT รับข้อความ' }).then(() => true, () => false)
  }
  guard()
  if (!sent) {
    checkQuotaNotice()
    const btn = pick(S.send)
    const why = !btn ? 'ไม่เจอปุ่มส่ง' : btn.disabled ? 'ปุ่มส่งกดไม่ได้ (ไฟล์แนบยังอัปโหลดไม่เสร็จ หรือมีหน้าต่างแจ้งเตือนบังอยู่)' : 'ChatGPT ไม่ตอบสนอง'
    const { chars, files } = composerState()
    throw new Error(`ส่งข้อความไป ChatGPT ไม่สำเร็จ — ${why} [ช่องพิมพ์: ${chars} ตัวอักษร, ไฟล์แนบ ${files}] · ดูที่แท็บ ChatGPT แล้วสั่งใหม่`)
  }

  // รอให้ตอบจบ — ห้ามดูแค่ "ปุ่ม stop หาย": โหมดคิดนาน (High) ปุ่มนั้นไม่ตรง selector เสมอ
  // ทำให้เคยดึงคำตอบกลางคัน (ได้แค่ "=== SHOT LIST === 00_01_33")
  // สัญญาณที่เชื่อได้ (ตรวจกับหน้าจริงแล้ว): ปุ่ม "Copy response" โผล่ใต้คำตอบเมื่อพิมพ์เสร็จเท่านั้น + ข้อความนิ่ง
  // โหมดคิดนานพิมพ์เป็นช่วงๆ เว้นได้เกิน 2 วิ → เคยดึงไปก่อนท่อนสุดท้าย (บทขาด "…พัฒนาเ" เสียงท้ายคลิปขาด)
  // จึงต้องนิ่ง 5 วิ · ปุ่ม stop โผล่ = นับใหม่ · ผ่านแล้วรออีก 1.5 วิเช็คซ้ำว่าไม่มีข้อความเพิ่ม
  const STABLE_MS = 5000
  const DONE_QUIET_SEC = 15
  let lastText = ''
  let stableSince = Date.now()
  let textSince = Date.now() // ข้อความเปลี่ยนล่าสุด (ไม่นับปุ่มหยุด) — ใช้กับทางสำรองด้านล่าง
  let errorSince = Date.now()
  let retries = 0
  let fallback = null
  const lastTurnText = () => turnText(newTurns().at(-1))
  for (;;) {
    await waitFor(
      () => {
        const last = newTurns().at(-1) ?? null
        const current = turnText(last)
        const stopBtn = pick(S.stop)
        if (!current && !stopBtn) checkQuotaNotice()
        if (current !== lastText) errorSince = textSince = Date.now()
        if (current !== lastText || stopBtn) {
          lastText = current
          stableSince = Date.now()
        }
        // ข้อความ error ค้างนิ่ง → กด Retry ของ ChatGPT ในแชตเดิมก่อน (error ส่วนใหญ่เป็นชั่วคราว ไม่ต้องส่ง prompt ยาวใหม่ทั้งก้อน)
        // กดครบแล้วยังไม่ได้ / หาปุ่มไม่เจอ → เลิกรอทันที ให้ฝั่งโปรแกรมเปิดแชตใหม่ลองใหม่ (ไม่ต้องรอปุ่มหยุดหาย)
        const failed = chatgptError(current)
        if (failed) {
          // หลังกด Retry ให้เวลา ChatGPT เริ่มตอบใหม่นานกว่า — ข้อความ error เดิมอาจค้างอยู่สักพัก
          if (Date.now() - errorSince < (retries ? RETRY_SETTLE_MS : ERROR_SETTLE_MS)) return false
          if (failed.startsWith('ChatGPT แจ้งว่าใช้เกินโควตา')) throw new Error(failed)
          const btn = retries < MAX_RETRIES ? retryButton(last) : null
          if (!btn) throw new Error(retries ? `${failed} · กด Retry ในแชตเดิมแล้ว ${retries} ครั้ง` : failed)
          retries++
          console.warn(`[cartoon] ChatGPT error "${current.slice(0, 60)}" — กด Retry ครั้งที่ ${retries}`)
          btn.click()
          errorSince = stableSince = Date.now()
          return false
        }
        const done = !!last && turnFinished(last)
        if (done && !stopBtn && current && Date.now() - stableSince >= STABLE_MS) return true
        // ทางสำรอง (ยกมาจากธรรมะ Auto 1.0.70/1.0.72 — เจอจริง 26–27 พ.ย. 2026):
        // ปุ่ม aria-label "Stop" ค้างบนหน้าหลังตอบจบ → เดิมรอจนหมดเวลา 30 นาทีแล้วล้ม
        // แถบปุ่มใต้คำตอบขึ้นแล้ว (โผล่เมื่อตอบจบเท่านั้น) + ข้อความนิ่ง 15 วิ = จบ แม้ปุ่มหยุดค้าง
        const quietSec = Math.round((Date.now() - textSince) / 1000)
        if (done && current && quietSec >= DONE_QUIET_SEC) return (fallback = 'แถบปุ่มขึ้นแล้วแต่ปุ่มหยุดยังค้าง'), true
        if (expectTopicTable && quietSec >= DONE_QUIET_SEC && hasCompleteTopicTable(current)) {
          fallback = 'ตารางหัวข้อครบห้าแถวและข้อความหยุดเปลี่ยนแล้ว'
          return true
        }
        // หาแถบปุ่มใต้คำตอบไม่เจอ: ไม่มีปุ่มหยุด + นิ่ง 90 วิ · หรือนิ่ง 4 นาทีแม้ปุ่มหยุดค้าง
        // ต้องยาว ≥ 200 ตัวอักษร — หัว "Thinking…" ช่วงคิดนานนิ่งได้หลายนาทีแต่สั้น ไม่เอาไปเป็นคำตอบ
        const long = current.length >= 200
        if (long && !stopBtn && quietSec >= 90) return (fallback = 'ไม่เจอแถบปุ่มใต้คำตอบ'), true
        if (long && quietSec >= 240) return (fallback = 'ปุ่มหยุดยังอยู่'), true
        return false
      },
      { timeout: expectTopicTable ? 5 * 60_000 : 30 * 60_000, interval: 1000, label: expectTopicTable ? 'ChatGPT ส่งตารางหัวข้อ' : 'ChatGPT ตอบจบ' },
    )
    await sleep(1500)
    if (lastTurnText() === lastText && (fallback || !pick(S.stop))) break
    fallback = null
    stableSince = Date.now() // ยังพิมพ์ต่อ → รอรอบใหม่
  }
  if (fallback) console.warn(`[cartoon] รับคำตอบด้วยทางสำรอง: ${fallback}`)

  const turns = newTurns()
  if (!turns.length) throw new Error('ไม่พบข้อความตอบกลับ — selector assistantTurns อาจเปลี่ยน')
  const text = turnText(turns.at(-1))
  if (!text) throw new Error('ข้อความตอบกลับว่าง')
  const failed = chatgptError(text)
  if (failed) throw new Error(failed)
  return text
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  // หน้าตรวจความพร้อม: ChatGPT ใช้แบบไม่ล็อกอินได้ แต่โควตาน้อยและตอบยาวไม่ได้ → ถือว่ายังไม่พร้อม
  if (msg.type === 'PING') {
    const loginButton = document.querySelector('[data-testid="login-button"], a[href*="/auth/login"]')
    const input = pick(S.input)
    sendResponse({ ok: true, loggedIn: loginButton ? false : input ? true : null, url: location.href })
    return
  }
  // แผงข้างสั่งตรง — ส่ง prompt แล้วคืนคำตอบให้แผงเลย ไม่ผ่านโปรแกรมในเครื่อง
  if (msg.type === 'STOP') {
    stopped = true
    pick(S.stop)?.click() // สั่ง ChatGPT หยุดพิมพ์คำตอบด้วย
    sendResponse({ ok: true })
    return
  }
  if (msg.type === 'ASK') {
    stopped = false
    runPrompt(msg.prompt, { newChat: msg.newChat ?? true, attachments: msg.attachments ?? [], expectTopicTable: msg.expectTopicTable === true })
      .then((text) => sendResponse({ ok: true, text }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message) }))
    return true
  }
  if (msg.type !== 'RUN_JOB') return
  const { job } = msg
  stopped = false
  ;(async () => {
    const stopBeat = heartbeat(job.id, () => {
      stopped = true // pipeline ไม่รอแล้ว → เลิกรอคำตอบ ปล่อยแท็บให้งานถัดไป
      pick(S.stop)?.click()
    })
    try {
      if (job.kind !== 'prompt') throw new Error(`ChatGPT ไม่รู้จักงาน: ${job.kind}`)
      const text = await runPrompt(job.payload.prompt, job.payload)
      // ส่งผลเองผ่าน RESULT (ลองซ้ำจนได้) — ไม่พึ่ง sendResponse เพราะ service worker อาจถูกปิดไปแล้วระหว่างรอ
      await toBridge('RESULT', { id: job.id, text })
      sendResponse({ ok: true })
    } catch (err) {
      // หน้าถูก Chrome แปลอยู่ (คลาส translated-ltr/rtl) → บอกสาเหตุนี้ก่อน เพราะชื่อปุ่มเปลี่ยนจนหาไม่เจอ
      const translated = /\btranslated-(ltr|rtl)\b/.test(document.documentElement.className || '')
      const hint = translated ? 'หน้า ChatGPT ถูก Chrome แปลเป็นภาษาไทยอยู่ — กดไอคอนแปลภาษาที่ช่องที่อยู่ เลือก "แสดงต้นฉบับ" แล้วสั่งใหม่ · ' : ''
      await toBridge('ERROR', { id: job.id, message: hint + String(err.message) }).catch(() => {})
      sendResponse({ ok: true, reported: true })
    } finally {
      stopBeat()
    }
  })()
  return true // ตอบแบบ async
})
})()
