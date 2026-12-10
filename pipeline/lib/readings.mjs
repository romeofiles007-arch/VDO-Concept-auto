/**
 * พจนานุกรมคำอ่านของเสียง VoxCPM2 — คำที่สะกดไม่ตรงเสียงอ่าน (บาลี/สันสกฤต/ชื่อเฉพาะ) โมเดลอ่านเพี้ยน
 * เจอจริง 10 ธ.ค. 2026: "ปฏิจจสมุปบาท" ออกเสียงเป็น "ประติศจสมุบประบาท" — โมเดลไม่มีที่ให้บอกคำอ่าน
 * → เปลี่ยนคำในบทเป็นตัวสะกดตามเสียงก่อนส่งให้โมเดล (บท/ซับไตเติลยังเป็นตัวสะกดเดิม)
 *
 * คำอ่านมาจาก 3 ที่ (ทีหลังชนะ):
 *   tts/voxcpm/readings.json            คำธรรมะที่ใช้บ่อย (ติดมากับโปรแกรม)
 *   projects/<slug>/01_script/readings.json   คำอ่านที่ ChatGPT แนบมากับบทของคลิปนั้น (ขั้นเขียนบท)
 *   config/readings.json                แก้เองในแผงข้าง (ทับคำอ่านอื่นทั้งหมด · คำอ่านว่าง = ไม่ต้องแปลงคำนี้)
 * เครื่องพากย์เก็บคำอ่านที่ได้จากทุกโปรแกรมสะสมไว้ใน projects/_tts_worker/readings_learned.json ด้วย
 * ไฟล์คำอ่านเป็น { _note, words: { คำ: คำอ่าน } } (รูปแบบเดิมของโปรแกรมพุทธ 1.0.75) — อ่านแบบ { คำ: คำอ่าน } ตรงๆ ได้ด้วย
 *
 * ไฟล์นี้ใช้ร่วมกันทุกโปรแกรม (China / พุทธ / ๑บาท) — แก้แล้วคัดลอกให้เหมือนกันทุกที่
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ROOT, projectDir } from './config.mjs'
import { cleanReadings, parseReadingsBlock, READINGS_HEADING } from '../../extension/readings_block.js'

export { cleanReadings, parseReadingsBlock, READINGS_HEADING }

export const SEED_FILE = join(ROOT, 'tts', 'voxcpm', 'readings.json')
export const USER_FILE = join(ROOT, 'config', 'readings.json')
export const projectReadingsFile = (slug) => join(ROOT, 'projects', slug, '01_script', 'readings.json')
export const misreadFile = (slug) => join(ROOT, 'projects', slug, '02_audio', 'misread.json')

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** { _note, words } หรือ { คำ: คำอ่าน } → { คำ: คำอ่าน } */
const wordsOf = (json) => (json && typeof json.words === 'object' && !Array.isArray(json.words) ? json.words : json)

const NOTES = {
  user: 'คำที่ระบบเสียงอ่านผิด → คำอ่านที่ต้องการ ใช้กับทุกคลิป (ชนะคำอ่านอื่นทั้งหมด) · คำอ่านว่าง = ไม่ต้องแปลงคำนี้ · มีผลกับเสียงเท่านั้น ซับไตเติลใช้ตัวสะกดเดิม',
  project: 'คำอ่านที่ส่งไปพากย์แทนคำเดิม (ChatGPT แนบมากับบท) · แก้แล้วกดทำเสียงใหม่ได้',
}

export function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
}

export const seedReadings = () => cleanReadings(wordsOf(readJson(SEED_FILE)))
export const userReadings = () => cleanReadings(wordsOf(readJson(USER_FILE)), { keepEmpty: true })
export const projectReadings = (slug) => (slug ? cleanReadings(wordsOf(readJson(projectReadingsFile(slug)))) : {})

/** คำอ่านทั้งหมดของคลิปนี้ (คำธรรมะติดโปรแกรม → ของบท → ที่แก้เอง) · คำอ่านว่างจากที่แก้เอง = ไม่แปลงคำนั้น */
export function loadReadings(slug = null) {
  const merged = { ...seedReadings(), ...projectReadings(slug), ...userReadings() }
  for (const [w, r] of Object.entries(merged)) if (!r) delete merged[w]
  return merged
}

/** เฉพาะคำที่มีอยู่ในข้อความ — ส่งไปกับงานพากย์ไม่ต้องส่งทั้งพจนานุกรม */
export function readingsFor(text, dict) {
  const all = String(text ?? '')
  return Object.fromEntries(Object.entries(dict).filter(([w, r]) => r && all.includes(w)))
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** แทนคำในบทด้วยคำอ่าน — คำยาวก่อน (ปฏิจจสมุปบาท ก่อน ปฏิจจ) ผ่านเดียว ไม่แทนซ้ำในคำอ่านที่ใส่ไปแล้ว */
export function applyReadings(text, dict) {
  return respell(text, dict).text
}

// ตำแหน่งคำที่แทนด้วยคำอ่าน — Whisper เขียนคำบาลีตามแบบของมันเอง ("ประติศจสมุขประบาท") ไม่ตรงทั้งตัวสะกดเดิมและคำอ่าน
// ตรวจเสียงจึงข้ามคำนี้ (นับได้ทุกแบบ) แล้วดูเฉพาะคำอื่นในประโยค (tts/voxcpm/fix_tails.py)
export const WILD = ''

/** { text: ข้อความที่ให้โมเดลพูด, masked: ข้อความเดิมที่คำยากกลายเป็น WILD ยาวเท่าคำ (WILD ละไม่เกิน 2 ตัวที่ได้ยิน) } */
export function respell(text, dict) {
  const words = Object.keys(dict ?? {}).filter((w) => dict[w]).sort((a, b) => b.length - a.length)
  if (!words.length) return { text: String(text), masked: String(text) }
  const re = new RegExp(words.map(escapeRe).join('|'), 'g')
  const src = String(text).normalize('NFC')
  return { text: src.replace(re, (m) => dict[m]), masked: src.replace(re, (m) => WILD.repeat(Math.max(m.length, dict[m].length))) }
}

/** บันทึกคำอ่านของคลิป (รวมกับของเดิม) */
export function saveProjectReadings(slug, readings) {
  const clean = cleanReadings(readings)
  if (!slug || !Object.keys(clean).length) return {}
  const merged = { ...projectReadings(slug), ...clean }
  writeJson(projectReadingsFile(slug), { _note: NOTES.project, words: merged })
  return merged
}

/** แก้คำอ่านเองจากแผงข้าง — reading ว่าง = ไม่แปลงคำนี้ (ปิดคำอ่านที่ผิด) · remove = ลบออกจากรายการที่แก้เอง */
export function setUserReading(word, reading, { remove = false } = {}) {
  const w = Object.keys(cleanReadings({ [word]: 'x' }))[0]
  if (!w) throw new Error('คำไม่ถูกต้อง — ใส่คำเดียว ไม่มีช่องว่าง ยาวไม่เกิน 40 ตัวอักษร')
  const all = userReadings()
  if (remove) delete all[w]
  else {
    const r = cleanReadings({ [w]: reading }, { keepEmpty: true })
    if (!(w in r)) throw new Error('คำอ่านไม่ถูกต้อง — ยาวไม่เกิน 80 ตัวอักษร และต้องไม่เหมือนคำเดิม')
    all[w] = r[w]
  }
  writeJson(USER_FILE, { _note: NOTES.user, words: all })
  return all
}

/** รายการให้แผงข้าง: คำอ่านทุกคำพร้อมที่มา */
export function listReadings(slug = null) {
  const rows = new Map()
  for (const [w, r] of Object.entries(seedReadings())) rows.set(w, { word: w, reading: r, source: 'seed' })
  for (const [w, r] of Object.entries(projectReadings(slug))) rows.set(w, { word: w, reading: r, source: 'script' })
  for (const [w, r] of Object.entries(userReadings())) rows.set(w, { word: w, reading: r, source: 'user' })
  return [...rows.values()].sort((a, b) => (a.source === b.source ? a.word.localeCompare(b.word, 'th') : a.source === 'user' ? -1 : b.source === 'user' ? 1 : 0))
}

/** ประโยคที่พากย์ใหม่แล้วยังฟังไม่ตรงบท (เครื่องพากย์ส่งมากับเสียง) */
export function saveMisread(slug, report) {
  const items = Array.isArray(report) ? report.filter((r) => r && r.text) : []
  writeJson(misreadFile(slug), { at: Date.now(), items })
  return items
}

export const readMisread = (slug) => readJson(misreadFile(slug)) ?? { at: null, items: [] }

/** ข้อมูลกล่อง "คำที่อ่านผิดบ่อย" ในแผงข้าง: ประโยคที่ยังฟังไม่ตรงบทของคลิปล่าสุด + คำอ่านที่แก้เอง */
export function readingsPanel({ clips = 5 } = {}) {
  const found = []
  try {
    for (const slug of readdirSync(join(ROOT, 'projects'))) {
      if (slug.startsWith('_')) continue
      const m = readJson(misreadFile(slug))
      if (m?.items?.length) found.push({ slug, at: m.at ?? 0, items: m.items.slice(0, 30).map(({ index, text, heard }) => ({ index, text, heard })) })
    }
  } catch {}
  found.sort((a, b) => b.at - a.at)
  const user = Object.entries(userReadings()).map(([word, reading]) => ({ word, reading }))
  return { misread: found.slice(0, clips), user, seed: Object.keys(seedReadings()).length }
}

// ── ของเดิมในโปรแกรมพุทธ (1.0.75): autopilot ขอคำอ่านจาก ChatGPT แยกอีกรอบก่อนพากย์ ถ้าบทไม่มีรายการ "คำอ่าน:" ──
export const GLOBAL_READINGS = USER_FILE
export const clipReadingsFile = (slug) => join(projectDir(slug, 'script'), 'readings.json')

const THAI_ONLY = /^[\u0E00-\u0E7F]+$/
const MAX_WORDS = 40

/** เก็บเฉพาะคู่ คำ → คำอ่าน ที่เป็นอักษรไทยล้วนและต่างจากคำเดิม (คีย์ที่ขึ้นต้น _ คือหมายเหตุ) */
export function cleanWords(words, script = null) {
  const out = {}
  for (const [word, reading] of Object.entries(words ?? {})) {
    if (word.startsWith('_') || typeof reading !== 'string') continue
    const w = word.normalize('NFC').trim()
    const r = reading.normalize('NFC').replace(/[\s\-–·]/g, '')
    if (w.length < 2 || !THAI_ONLY.test(w) || !THAI_ONLY.test(r) || w === r) continue
    if (r.length > w.length * 3 + 6) continue // คำอ่านยาวผิดปกติ = ChatGPT ตอบมั่ว
    if (script && !script.includes(w)) continue // คำที่ไม่มีในบทจริง
    out[w] = r
  }
  return out
}

export function readingsPrompt(script) {
  return `ด้านล่างคือบทพากย์ภาษาไทยที่จะส่งให้ระบบอ่านออกเสียง (TTS) ระบบนี้มักอ่านคำบาลี/สันสกฤต ชื่อพระสูตร ชื่อชาดก ชื่อเทวดา ชื่อบุคคล และศัพท์ธรรมะผิด

งาน: หาคำในบทที่ TTS น่าจะอ่านผิด แล้วเขียนคำอ่านตามที่คนไทยอ่านจริง (ตามหลักการอ่านคำบาลีในภาษาไทย)

กติกา:
- คีย์ต้องเป็นคำที่ปรากฏในบทตรงทุกตัวอักษร (คัดลอกจากบท) และเป็นทั้งคำ ไม่ตัดครึ่งคำ
- คำอ่านเขียนด้วยอักษรไทยสะกดตามเสียงแบบที่อ่านได้ทางเดียว ไม่มีขีด ไม่มีเว้นวรรค
  ตัวอย่าง: "อัมพัฏฐ" → "อำพัดถะ", "โอตตัปปะ" → "โอดตับปะ", "สติปัฏฐาน" → "สะติปัดถาน"
- ไม่ต้องใส่คำไทยทั่วไปที่อ่านได้อยู่แล้ว
- ไม่เกิน ${MAX_WORDS} คำ ถ้าไม่มีคำที่ต้องแก้ ให้ตอบ {}

ตอบเป็น JSON object รูปแบบ {"คำในบท": "คำอ่าน"} เท่านั้น ไม่ต้องอธิบาย

บท:
${script}`
}

export function parseReadings(text, script) {
  const raw = String(text).match(/\{[\s\S]*\}/)?.[0]
  if (!raw) throw new Error('ไม่พบ JSON คำอ่านในคำตอบ')
  const words = cleanWords(JSON.parse(raw), script.normalize('NFC'))
  return Object.fromEntries(Object.entries(words).slice(0, MAX_WORDS))
}

export function saveClipReadings(slug, words) {
  writeJson(clipReadingsFile(slug), { _note: NOTES.project, words })
}
