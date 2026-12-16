import { customGenreRule } from '../../extension/custom-category.js'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, loadConfig, slugify } from './config.mjs'
import { activeCharacter, characterFlowNote, bodyStyleRule, bodyStyleFlowNote } from './character.mjs'
import { artStyleOf, artBodyRule, artImageRule, artFlowNote, artIsPhoto, artPastNote } from './art_style.mjs'

/** ผู้ใช้แนบรูปตัวละครไว้ไหม — ลายเส้นบางแบบมีกฎตัวละครคนละชุดระหว่างแนบ/ไม่แนบ */
const hasCharacterRef = () => !!activeCharacter()?.images.length

import { insightsText, clipExplores } from './analysis.mjs'
import { plannedPage } from './posting.mjs'
import * as shared from '../../extension/prompts.js'

export const { cleanScript, parseTopics, GENRES } = shared

/** Blueprint คือแหล่งความจริงเดียวของกติกาทั้งหมด — ส่งไปทั้งฉบับทุกครั้ง ไม่สรุปย่อ */
export function blueprint(config) {
  return readFileSync(join(ROOT, config.blueprint), 'utf8')
}

export function topicsPrompt(config) {
  return shared.topicsPrompt(blueprint(config), { aiInstructions: config.script.aiInstructions, titleLanguage: config.script.titleLanguage, genre: config.script.genre })
}

export const { parseScoredTopics } = shared

/** หัวข้อพร้อมคะแนน — ชื่อหัวข้อใช้ภาษาเดียวกับเสียงพากย์ของคลิป */
export function scoredTopicsPrompt(config, { avoid = [], seen = [], insights = '' } = {}) {
  return shared.scoredTopicsPrompt(blueprint(config), { aiInstructions: config.script.aiInstructions, titleLanguage: config.script.language, minutes: config.script.targetMinutes, avoid, seen, genre: config.script.genre, insights })
}

export function scriptPrompt(config, title) {
  return shared.scriptPrompt(blueprint(config), title, { ...config.script, insights: clipExplores(slugify(title)) ? '' : insightsText('script', { page: plannedPage(slugify(title))?.key }) })
}


/** ขั้นที่ 4 — ให้ AI เติม prompt ภาพลงในช่อง shot ที่เราคำนวณจังหวะมาแล้ว */
export function shotlistPrompt(config, { title, slots, timecodeText, slug }) {
  const table = slots
    .map((s) => `${s.filename} | SHOT ${String(s.shot).padStart(2, '0')} | ${s.duration}s | ${s.continuation ? '(ภาพต่อเนื่องจากช็อตก่อน)' : ''} ${s.narration}`)
    .join('\n')

  return `${blueprint(config)}

═══════════════════════════════════════
สร้าง OUTPUT 5 ให้ครบทั้ง 3 ส่วน สำหรับคลิปนี้:

หัวข้อ: "${title}"

Timecode Map:
${timecodeText}

ช่อง shot ที่คำนวณจังหวะมาแล้ว (${slots.length} ช็อต) — ห้ามเพิ่ม ห้ามลด ห้ามแก้ชื่อไฟล์:
${table}

ข้อกำหนดของ output:
- ตอบเป็นข้อความล้วนในแชต ห้ามใส่ code block ครอบทั้งคำตอบ อย่าสร้างไฟล์
- เรียงตามนี้: 5.1 Style Bible → 5.2 Character Bible → 5.3 Shot List
- ส่วน 5.3 ต้องขึ้นต้นด้วยบรรทัด "=== SHOT LIST ===" แล้วตามด้วย shot ทีละบรรทัด
- ทุก shot ขึ้นต้นด้วยชื่อไฟล์ที่ให้มาเป๊ะๆ ตามด้วย | คั่นแต่ละ field
- เว้น 1 บรรทัดว่างระหว่าง shot
- ช็อตที่กำกับว่า "ภาพต่อเนื่อง" ให้เป็น mini-sequence ของช็อตก่อนหน้า ไม่ใช่ฉากใหม่
- ใส่ pattern interrupt ทุก 15-30 วิ ตามกฎ 6
- ตัวละครทุกตัวต้องมี @TAG และห้ามเปลี่ยนรูปร่าง/สี/อุปกรณ์ข้ามช็อต
${artBodyRule(artStyleOf(slug, config), bodyStyleRule(), hasCharacterRef())}${artImageRule(artStyleOf(slug, config))}
- Env ต้องเป็นฉากที่มีรายละเอียดตาม BACKGROUNDS ใน Style Bible (สถานที่ + ของประกอบฉาก 3–6 ชิ้น + แสง/บรรยากาศ + โทนสี) ห้ามเขียนแค่ "พื้นหลังสีเรียบ"
${NO_FRAME_RULE}
${NO_YELLOW_RULE}
${imageLanguageRule(clipLanguage(config, slug), noTextOn(config))}${config.script.genre === 'custom' ? customGenreRule() : ''}${shared.aiInstructionsRule(config.script.aiInstructions, "กำกับภาพ")}`
}

/**
 * ภาพห้ามมีกรอบ — ลายเส้นภาพวาด (สีน้ำ/หมึกจีน) ชอบได้ภาพเว้นขอบกระดาษขาว เส้นกรอบรอบภาพ หรือขอบสีจาง
 * พอขยายเต็มจอตอนตัดต่อ กรอบจะโผล่เป็นแถบข้างภาพ · กรอบของสิ่งของในฉาก (ประตู แว่น หน้าต่าง) ไม่เกี่ยว
 *   NO_FRAME_RULE   — กฎตอนขอ Shot List จาก ChatGPT (ไม่ให้เขียนกรอบลง Style Bible/ช็อต)
 *   NO_FRAME_FLOW   — บรรทัดในคำสั่งแรกของ Flow
 *   NO_FRAME_REMIND — ฉบับสั้น ย้ำทุกคำสั่งรอบถัดไป (คำสั่งแรกจางหายเมื่อสั่งเป็นชุด)
 */
export const NO_FRAME_RULE = `- ภาพไม่มีกรอบ: ทุกช็อตเป็นภาพเต็มเฟรม (full-bleed) ฉากและสียาวถึงขอบภาพทั้ง 4 ด้าน — ห้ามสั่งหรือบรรยายกรอบรอบภาพ เส้นขอบภาพ ขอบขาว ขอบกระดาษ ขอบสีจาง/vignette มุมโค้ง กรอบรูป โพลารอยด์ ช่องการ์ตูน (comic panel) หรือภาพเล็กวางบนพื้นหลัง ทั้งใน Style Bible และทุกช็อต · เขียนกฎนี้ลงใน Style Bible ด้วย (full-bleed edge to edge, no border, no frame) · สิ่งของในฉากที่มีกรอบของมันเอง (ประตู หน้าต่าง แว่น รูปบนผนัง) เขียนได้ตามปกติ`
export const NO_FRAME_FLOW = 'ทุกภาพต้องเต็มเฟรม (full-bleed) ฉากหลังและสียาวถึงขอบภาพทั้ง 4 ด้าน — ห้ามมีกรอบทุกชนิด: เส้นกรอบรอบภาพ ขอบขาว ขอบสี ขอบกระดาษ ขอบสีจางหรือฟุ้งแบบ vignette มุมโค้ง กรอบรูป โพลารอยด์ หรือภาพเล็กวางบนพื้นหลัง · ห้ามมีแถบว่างหรือพื้นที่เปล่าด้านบน/ล่าง/ข้าง (สิ่งของในฉากที่มีกรอบของมันเอง เช่น ประตู หน้าต่าง แว่น วาดได้ตามปกติ)'
export const NO_FRAME_REMIND = 'ทุกภาพเต็มเฟรมถึงขอบทั้ง 4 ด้าน ห้ามมีกรอบ เส้นกรอบรอบภาพ ขอบขาว ขอบกระดาษ หรือขอบสีจาง'

/**
 * ห้ามภาพติดโทนเหลือง — Flow ชอบเติมแสงทอง/ฟิลเตอร์อุ่นจนทั้งภาพอมเหลืองส้ม (ผู้ใช้แจ้ง 17 พ.ย. 2026)
 * ของที่เป็นสีทองจริง (เหรียญ มงกุฎ บัลลังก์) ยังวาดสีทองได้ ที่ห้ามคือทั้งภาพติดโทน
 */
export const NO_YELLOW_RULE = `- ห้ามภาพติดโทนเหลือง: ทุกช็อตสีสดใสสะอาดหลากสี สมดุลแสงขาวเป็นกลาง (neutral white balance) — ห้ามสั่งหรือบรรยาย แสงสีทอง แสงอุ่น แสงส้มยามเย็น golden hour โทนทอง/เหลือง/ส้ม/น้ำตาล/ซีเปียทั้งภาพ หรือกระดาษเหลืองเก่า · แสงให้เป็นแสงกลางวันสว่างใส และเขียนโทนสีของฉากเป็นสีสด เช่น ฟ้าสด เขียวสด แดงสด ม่วง ชมพู (ของที่เป็นสีทองจริง เช่น เหรียญ มงกุฎ วาดสีทองได้ แต่ทั้งภาพต้องไม่อมเหลือง)`
export const NO_YELLOW_FLOW = 'สีสดใสสะอาด สมดุลแสงขาวเป็นกลาง — ห้ามทั้งภาพติดโทนเหลือง ส้ม ทอง น้ำตาล หรือซีเปีย ห้ามฟิลเตอร์อุ่นและแสงทองยามเย็น · สีขาวต้องขาวสะอาด ท้องฟ้าฟ้าสด ใบไม้เขียวสด ผิวคนเป็นสีธรรมชาติไม่อมเหลือง (ของที่เป็นสีทองจริงวาดสีทองได้)'
export const NO_YELLOW_REMIND = 'สีสดใส แสงขาวเป็นกลาง ห้ามทั้งภาพติดโทนเหลือง/ส้ม/ทอง/ซีเปีย'

/**
 * ตัดคำสั่ง "เว้นที่ว่างให้ซับไตเติล" ออกจาก prompt ภาพ — ถ้าส่งไป Flow จะวาดภาพมีแถบว่างด้านล่างทุกภาพ
 * (เคยใส่ไว้ในกฎแนวตั้ง ChatGPT จึงเขียนลงทั้ง Style Bible และทุกช็อต) ซับไตเติลมีกล่องพื้นทึบอยู่แล้ว ไม่ต้องเว้น
 */
export function stripSafeArea(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => !/subtitle[- ]safe|reserve the (lower|bottom)|caption[- ]safe/i.test(line) || /^\d{2}_\d{2}_\d{2}|^cover\.png/i.test(line.trim()))
    .join('\n')
    .replace(/[,;]?\s*(?:with\s+)?(?:a\s+)?(?:clear|clean|empty|leave|keep)?\s*(?:the\s+)?(?:lower|bottom)\s+\d{1,2}\s*%\s*(?:of the frame\s*)?(?:as\s+)?(?:clean\s+|clear\s+|empty\s+)?(?:subtitle|caption)[- ]safe\s+(?:area|space|zone)(?:\s+with minimal visual clutter)?/gi, '')
    .replace(/[,;]?\s*(?:away from|avoid(?:ing)?)\s+(?:the\s+)?(?:bottom\s+)?(?:subtitle|caption)[- ]safe\s+(?:area|space|zone)/gi, '')
    // "lower 25% kept clear" · "keep the bottom 20% empty" · "leave lower third clear"
    .replace(/[,;]?\s*(?:(?:keep|leave)\s+)?(?:the\s+)?(?:lower|bottom)\s+(?:\d{1,2}\s*%|third|quarter)\s*(?:of the frame\s*)?(?:is\s+|kept\s+|left\s+|stays?\s+)?(?:clear|empty|clean|blank|open)(?:\s+for\s+(?:subtitles?|captions?|text))?/gi, '')
}

/** ภาษาของคลิป — ใช้ของ project (meta.json) ก่อน เพราะตั้งค่าอาจเปลี่ยนหลังเขียนบทแล้ว */
export function clipLanguage(config, slug) {
  const meta = slug ? join(ROOT, 'projects', slug, '01_script', 'meta.json') : null
  if (meta && existsSync(meta)) {
    const language = JSON.parse(readFileSync(meta, 'utf8')).language
    if (language) return language
  }
  return config.script.language
}

/** โหมดไม่มีตัวหนังสือในภาพช็อต — ค่าเริ่มต้นเปิด ปิดเมื่อ images.noText เป็น false (ภาพปกยังมีหัวข้อตามเดิม) */
export const noTextOn = (config = loadConfig()) => config.images?.noText !== false

const NO_TEXT_RULE = `- ภาพไม่มีตัวหนังสือ (ผู้ใช้เปิดโหมดนี้ไว้ — มีผลเหนือกฎ 7 และหัวข้อ ON-SCREEN TEXT, LABELS & ARROWS, THOUGHT BUBBLES ใน Style Bible): ทุกช็อตห้ามมีข้อความบนภาพ ป้ายคำ คำบรรยาย ตัวเลข หรือ speech/thought bubble ที่มีตัวอักษร · ห้ามเขียนข้อความในเครื่องหมายคำพูดเพื่อให้วาดลงภาพ · ป้าย หนังสือ จอ หรือกระดาษในฉากให้ว่างหรือเป็นลายเส้นที่อ่านไม่ออก · สื่อประเด็นด้วยท่าทาง สีหน้า สี ไอคอนภาพ (เช่น หลอดไฟ หัวใจ สายฟ้า) และองค์ประกอบภาพแทน`

/** ภาษาของคำอธิบายช็อตและตัวอักษรในภาพ — ตามภาษาเสียงพากย์ของคลิป */
export function imageLanguageRule(language, noText = false) {
  if (noText) {
    const desc = language === 'en'
      ? '- เขียนคำอธิบายใน field (Env/Action/Frame) เป็นภาษาอังกฤษ'
      : '- เขียนคำอธิบายใน field (Env/Action/Frame) เป็นภาษาไทย แต่คงชื่อ field (SHOT, Chars, Env, Action, Frame) และ @TAG เป็นภาษาอังกฤษตามเดิม'
    return `${desc}\n${NO_TEXT_RULE}`
  }
  if (language === 'zh') {
    return `- ภาษาในภาพ: จีน — เขียนคำอธิบายใน field (Env/Action/Frame) เป็นภาษาไทย แต่คงชื่อ field (SHOT, Chars, Env, Action, Frame) และ @TAG เป็นภาษาอังกฤษตามเดิม
- ตัวอักษรในภาพ (on-screen text, label, thought bubble) เป็นภาษาจีนอักษรตัวย่อ 1–4 ตัว ตัวหนา เขียนถูกต้อง — ใส่ข้อความที่จะให้อยู่ในภาพในเครื่องหมายคำพูด เช่น ข้อความบนภาพ "放下" · ห้ามใช้ภาษาไทยหรืออังกฤษในภาพ`
  }
  if (language === 'en') {
    return `- ภาษาในภาพ: English — เขียนคำอธิบายใน field (Env/Action/Frame) เป็นภาษาอังกฤษ · ตัวอักษรในภาพ (on-screen text, label, thought bubble) เป็นภาษาอังกฤษ ALL CAPS คำสั้น`
  }
  return `- ภาษาในภาพ: ไทย — เขียนคำอธิบายใน field (Env/Action/Frame) เป็นภาษาไทย แต่คงชื่อ field (SHOT, Chars, Env, Action, Frame) และ @TAG เป็นภาษาอังกฤษตามเดิม
- ตัวอักษรในภาพ (on-screen text, label, thought bubble) เป็นภาษาไทย คำสั้น 1–4 คำ ตัวหนา สะกดถูก — ใส่ข้อความที่จะให้อยู่ในภาพในเครื่องหมายคำพูด เช่น ข้อความบนภาพ "เวลาหยุด?" · ห้ามใช้ภาษาอังกฤษในภาพ`
}

/** แนวภาพของคลิปใหม่: landscape 16:9 (ค่าเดิมของ Blueprint) | portrait 9:16 */
export function orientationOf(config = loadConfig()) {
  return config.render?.orientation === 'portrait' ? 'portrait' : 'landscape'
}
export const aspectOf = (config) => (orientationOf(config) === 'portrait' ? '9:16' : '16:9')

/** Blueprint ใช้ 16:9 เป็นค่าเริ่มต้น — คลิปแนวตั้งต้องบอกให้ใช้ 9:16 แทน */
export function orientationRule(config = loadConfig()) {
  if (orientationOf(config) !== 'portrait') return ''
  return `- คลิปนี้เป็นวิดีโอแนวตั้ง 9:16 (Shorts / Reels / TikTok) — ใช้ ASPECT RATIO 9:16 แทนค่าเริ่มต้น 16:9 ใน Style Bible ของ Blueprint ทุกภาพเป็น 9:16
- จัดองค์ประกอบแนวตั้ง: ตัวละครและจุดสนใจอยู่กลางภาพ ฉากหลังต้องเต็มเฟรมถึงขอบทุกด้าน
- ห้ามเว้นพื้นที่ว่าง แถบสี ขอบขาว หรือโซน subtitle-safe ในภาพ และห้ามเขียนคำพวกนี้ลงใน prompt (ซับไตเติลมีกล่องพื้นทึบของตัวเองอยู่แล้ว)
- ห้ามใช้คำ wide / panoramic / พาโนรามา / landscape composition ในช็อตใดๆ และห้ามจัดฉากแบบซ้าย–ขวายาวทั้งภาพ — วางชั้นภาพจากล่างขึ้นบน (foreground ด้านล่าง ตัวละครกลางภาพ ท้องฟ้า/ฉากไกลด้านบน) ขอบฟ้าเป็นเส้นแนวนอนเสมอ`
}

/**
 * คลิปแนวตั้ง: คำสั่ง "ภาพกว้าง/พาโนรามา" ทำให้ Flow วาดฉากแนวนอนแล้วหมุนตะแคงใส่กรอบแนวตั้ง
 * (7 พ.ย. 2026 ช็อต "wide panoramic composition ภายในเฟรมแนวตั้ง" ได้ภาพสัตว์วิ่งข้าง ขอบฟ้าตั้ง) — เปลี่ยนเป็นองค์ประกอบแนวตั้ง
 * คำว่า landscape ที่แปลว่าทิวทัศน์ไม่แตะ แก้เฉพาะที่หมายถึงแนวภาพ
 */
export function fitPortrait(text) {
  return String(text ?? '')
    .replace(/\b(?:ultra[- ]?)?wide(?:[- ]angle)?[- ]panoram\w*(?:\s+(?:composition|view|shot|scene))?/gi, 'tall vertical composition')
    .replace(/\bpanoram\w*(?:\s+(?:composition|view|shot|scene))?/gi, 'tall vertical composition')
    .replace(/\blandscape[- ](?:orientation|format|composition|framing)\b/gi, 'portrait framing')
    .replace(/(?:ภาพ|แบบ)?พาโนรามา/g, 'องค์ประกอบแนวตั้ง')
    .replace(/tall vertical composition\s+ภายในเฟรมแนวตั้ง/g, 'tall vertical composition')
}

/**
 * บรรทัดลายเส้นของคลิป — ส่งไปกับงานด้วย เพื่อให้ extension ย้ำได้ทุกคำสั่งรอบถัดๆ ไป
 * (คลิปยาวสั่งเป็นชุดละ 10 ช็อต ลายเส้นในข้อความแรกจางหาย → รอบหลังได้ภาพถ่ายสมจริงปนการ์ตูน)
 */
export function flowStyleNote(config = loadConfig(), slug = null) {
  return `${artFlowNote(artStyleOf(slug, config), bodyStyleFlowNote(), hasCharacterRef())}\n${NO_FRAME_REMIND}\n${NO_YELLOW_REMIND}`
}

/** ข้อความที่วางลง Flow — คำกำกับข้างบนตามที่ผู้ใช้ระบุในข้อ 5 ของสเปก */
export function flowPrompt(agentBrief, config = loadConfig(), slug = null) {
  const portrait = orientationOf(config) === 'portrait'
  const style = artStyleOf(slug, config)
  const photo = artIsPhoto(style) // ลายเส้นภาพถ่าย — กฎ "สีสด ห้ามโทนหม่น" ของภาพวาดใช้ไม่ได้
  const charNote = characterFlowNote(undefined, { photo })
  // ภาพวาด: กันภาพลายเส้นไม่ลงสี/ขาวดำ · ภาพถ่าย: กันภาพซีด แต่ยอมให้เกรดสีและเงาเข้มแบบหนัง
  // ลายเส้นที่ให้ช็อตเล่าอดีตสีจางลง (สีน้ำพู่กันจีน) ต้องบอกข้อยกเว้นไว้ตรงนี้ ไม่งั้น "ห้ามสีซีดเด็ดขาด" จะชนะ
  const past = artPastNote(style)
  const colorRule = photo
    ? 'ทุกภาพเป็นภาพสีเต็มเฟรม สีและแสงสมจริง — ห้ามภาพขาวดำหรือซีเปีย (เงาเข้ม แสงสลัว และการเกรดสีให้เข้ากับอารมณ์ฉากทำได้)'
    : `ทุกภาพลงสีเต็มทั้งภาพ สีสดอิ่ม ทั้งตัวละครและฉากหลัง — ห้ามภาพขาวดำ โทนเทา ซีเปีย สีซีด หรือลายเส้นไม่ลงสีเด็ดขาด${past ? ` · ${past}` : ''}`
  const colorReminder = photo ? 'ทุกภาพเป็นภาพสี ห้ามขาวดำ/ซีเปีย' : 'ทุกภาพลงสีเต็ม ห้ามขาวดำ/โทนเทา'
  const textRule = noTextOn(config)
    ? 'ห้ามมีตัวหนังสือทุกชนิดในภาพช็อต — ไม่มีข้อความ ป้ายคำ คำบรรยาย ตัวเลข หรือ bubble ที่มีตัวอักษร · ป้าย หนังสือ จอในฉากให้ว่างหรือเป็นลายเส้นอ่านไม่ออก · ถ้าช็อตไหนสั่งข้อความในเครื่องหมายคำพูดไว้ ให้ข้ามข้อความนั้น (ยกเว้นภาพปก cover.png ใส่หัวข้อตามที่สั่ง)'
    : 'ตัวอักษรในภาพมีได้เฉพาะข้อความที่ shot สั่งไว้ในเครื่องหมายคำพูดเท่านั้น'
  return `สร้างรูป ตามนี้ อย่าลืม lock ตัวละครต่างๆ ด้วยนะ
เริ่มสร้างภาพทุกช็อตทันทีจนครบ ไม่ต้องสรุปแผน Storyboard และไม่ต้องถามยืนยันก่อน
${artFlowNote(artStyleOf(slug, config), bodyStyleFlowNote(), hasCharacterRef())}${charNote ? `\n${charNote}` : ''}${portrait ? '\nทุกภาพเป็นแนวตั้ง 9:16 จัดองค์ประกอบแนวตั้ง ตัวละครอยู่กลางภาพ · ห้ามวาดภาพแนวนอนแล้วหมุนตะแคงใส่กรอบแนวตั้ง — ขอบฟ้าเป็นแนวนอน พื้นอยู่ล่าง ท้องฟ้าอยู่บน ตัวละครยืนตั้งตรง' : ''}
${NO_FRAME_FLOW}
${colorRule}
${NO_YELLOW_FLOW}
ตั้งชื่อแต่ละภาพเป็นชื่อไฟล์ที่อยู่หน้าบรรทัดของ shot นั้นเป๊ะๆ เช่น "00_00_00.png SHOT 01"
ชื่อไฟล์ เลข SHOT และ @TAG ใช้ตั้งชื่อภาพเท่านั้น ห้ามเขียนลงในภาพ
@TAG (เช่น @main @crowd1) เป็นชื่อเรียกตัวละครในคำสั่งเท่านั้น ห้ามวาดป้ายชื่อ ตัวอักษร @ หรือชื่อตัวละครลอยเหนือหัว/บนตัวละครเด็ดขาด

${portrait ? fitPortrait(agentBrief) : agentBrief}

ย้ำ: ${colorReminder} · ${NO_YELLOW_REMIND} · ${NO_FRAME_REMIND} · ห้ามมีป้ายชื่อ @TAG หรือชื่อตัวละครในภาพ — ${textRule}${config.script.genre === 'custom' ? customGenreRule() : ''}${shared.aiInstructionsRule(config.script.aiInstructions, "วาดภาพ")}`
}

/** แยก shot list ออกจาก OUTPUT 5 แล้วจับคู่กับช่อง shot ที่เราคำนวณไว้ */
export function parseShotList(text, slots) {
  const byFilename = new Map()
  // ChatGPT อาจใส่ bullet / เลขข้อ / ตัวหนา หน้าชื่อไฟล์ — ยอมรับได้ ขอแค่ชื่อไฟล์อยู่ต้นบรรทัด
  for (const m of text.matchAll(/^(?:[ \t>*•-]+|\d+[.)][ \t]+)?\**(\d{2}_\d{2}_\d{2}(?:_\d)?\.png)\**[ \t:]*(.*)$/gm)) {
    if (m[2].trim()) byFilename.set(m[1], m[2].trim())
  }
  const matched = slots.map((s) => ({ ...s, prompt: byFilename.get(s.filename) ?? null }))
  return { shots: matched, missing: matched.filter((s) => !s.prompt).map((s) => s.filename) }
}

/**
 * ชื่อเรียกของ @TAG จาก Character Bible ("@crowd1 = นักศึกษาหญิงในห้อง")
 * ตัดคำพูดและส่วน "แทน …" ออก ("ตัวละครหลักแทน “คุณ”" → "ตัวละครหลัก") ไม่ให้กลายเป็นข้อความในภาพ
 */
export function tagNames(bible) {
  const names = {}
  for (const m of String(bible).matchAll(/^\s*(@\w+)\s*[=:：]\s*(.+)$/gm)) {
    const name = m[2].replace(/["“”'‘’「」]/g, '').replace(/\s*แทน.*$/, '').trim()
    if (name && !names[m[1]]) names[m[1]] = name
  }
  return names
}

/**
 * Flow วาด @TAG ในคำบรรยายฉากเป็นป้ายชื่อบนหัวตัวละคร (เจอ "@crowd1" ลอยทุกภาพ ก.ย. 2026)
 * — ในช่อง Env/Action/Frame เปลี่ยน @TAG เป็นชื่อเรียกจาก Bible · ช่อง Chars: คง @TAG ไว้ให้ Flow lock ตัวละคร
 */
export function untagShotPrompt(prompt, names) {
  return String(prompt)
    .split(' | ')
    .map((field) => (/^\s*Chars\s*:/i.test(field) ? field : field.replace(/@\w+/g, (tag) => names[tag] ?? tag.slice(1))))
    .join(' | ')
}

/**
 * โทนเทา/หม่นในคำบรรยายฉากทำให้ Flow วาดภาพเกือบขาวดำ (เจอ ก.ย. 2026: "โทนน้ำเงินเทา" "ฟ้าเทาหม่น")
 * แก้เฉพาะคำบรรยายฉากและโทนสี — สีเสื้อผ้าตัวละคร ("เบลเซอร์สีเทา") ไม่แตะ
 */
export function recolorScene(text) {
  return String(text)
    .replace(/(ฟ้า|น้ำเงิน|ครีม|เขียว|ม่วง|ฟ้าอ่อน)เทา/g, '$1')
    .replace(/เทาหม่น|หม่นหมอง/g, 'เข้มอิ่ม')
    .replace(/โทน(สี)?เทา/g, 'โทน$1ฟ้าเข้ม')
    .replace(/หม่น(ลง)?/g, 'เข้มขึ้น')
    // โทนอุ่นในคำบรรยายฉากทำให้ Flow เกรดทั้งภาพอมเหลือง (ผู้ใช้แจ้ง 17 พ.ย. 2026) — สีของสิ่งของ ("บัลลังก์ทองคำ") ไม่แตะ
    .replace(/แสง(อาทิตย์|แดด|ไฟ|เทียน|คบเพลิง|ตะเกียง|ยามเย็น)?\s*(?:สี)?(?:ทอง|ส้ม|เหลือง|อำพัน|อุ่น)(?:อ่อน|นวล|อุ่น|เข้ม)?/g, 'แสง$1สว่างใส')
    .replace(/โทน(?:หลัก)?(?:สี)?(?:ทอง|เหลือง|ส้ม|น้ำตาล|ซีเปีย|อุ่น|อบอุ่น)(?:อ่อน|เข้ม)?/g, 'โทนสีสดใสหลากสี')
    .replace(/\b(?:warm\s+)?golden(?:[- ]hour)?\s+(?:light(?:ing)?|glow|tones?|hues?)|\bgolden[- ]hour\b|\bwarm\s+(?:light(?:ing)?|glow|tones?|palette|hues?)|\bamber\s+(?:light|glow)/gi, 'bright clear daylight')
    .replace(/\bsepia(?:[- ]toned?)?\b/gi, 'vivid')
    .replace(/ขาวดำ|monochrome|grayscale|greyscale|black and white/gi, 'ลงสีสด')
}
/** ใช้กับบรรทัดใน Style Bible ที่พูดถึงฉากหลัง/โทนสี/บรรยากาศ และช่อง Env/Frame ของ shot */
export function recolorBrief(bible) {
  return String(bible).split(/\r?\n/).map((line) => (/ฉากหลัง|โทน|บรรยากาศ|แสง|background|palette|light/i.test(line) ? recolorScene(line) : line)).join('\n')
}
export function recolorShotPrompt(prompt) {
  return String(prompt).split(' | ').map((f) => (/^\s*(Env|Frame)\s*:/i.test(f) ? recolorScene(f) : f)).join(' | ')
}
