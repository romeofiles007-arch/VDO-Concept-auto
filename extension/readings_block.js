/**
 * รายการ "คำอ่าน:" ที่ ChatGPT แนบท้ายบท — ใช้ได้ทั้งในแผงข้าง (เบราว์เซอร์) และ pipeline (node)
 * pipeline/lib/readings.mjs ใช้ต่อ · ไฟล์นี้ใช้ร่วมกันทุกโปรแกรม (China / พุทธ / ๑บาท) — แก้แล้วคัดลอกให้เหมือนกันทุกที่
 */

const MAX_WORD = 40
const MAX_READING = 80

/** { คำ: คำอ่าน } ที่ใช้ได้เท่านั้น — ตัดช่องว่าง/เครื่องหมายรอบคำ · คำอ่านว่างเก็บไว้ (= ยกเลิกคำอ่านจากที่อื่น) */
export function cleanReadings(obj, { keepEmpty = false } = {}) {
  const out = {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out
  for (const [rawWord, rawReading] of Object.entries(obj)) {
    if (rawWord.startsWith('_')) continue // _note ฯลฯ
    const word = String(rawWord).replace(/^[\s"'“”‘’*\-•]+|[\s"'“”‘’*:.]+$/g, '').trim()
    const reading = String(rawReading ?? '').replace(/^[\s"'“”‘’*]+|[\s"'“”‘’*.]+$/g, '').replace(/[-‐–·\s]+/g, '').trim()
    if (!word || word.length > MAX_WORD || /\s/.test(word)) continue
    if (!reading && !keepEmpty) continue
    if (reading.length > MAX_READING || reading === word) continue
    out[word] = reading
  }
  return out
}

// หัวข้อรายการคำอ่านที่ขั้นเขียนบทขอให้ ChatGPT แนบท้ายบท
export const READINGS_HEADING = 'คำอ่าน'
// บรรทัดหัวข้อ: "คำอ่าน:" / "**คำอ่าน**" / "## คำอ่านคำยาก:" — มีข้อความต่อท้ายได้เฉพาะหลัง ":" ("คำอ่าน: ไม่มี")
// ไม่มี ":" แล้วมีข้อความต่อ = ประโยคธรรมดาในบท ("ลองฝึกคำอ่านทุกวัน") ไม่ใช่หัวข้อ
const HEADING_RE = /^[ \t]*(?:[#>*_\-•]+[ \t]*)*\[?คำอ่าน(?:ของคำยาก|คำยาก)?\]?[ \t]*(?:[*_]+[ \t]*)?(?:[:：][ \t]*(?:[*_]+[ \t]*)?(.*?))?[ \t]*$/m
const LINE_RE = /^[ \t]*(?:[-*•\d.)]+[ \t]*)?["“]?([^\s=:"”→()]{1,40})["”]?[ \t]*(?:=|:|→|->|อ่านว่า)[ \t]*(?:อ่านว่า[ \t]*)?["“]?([^"”\n]{1,80}?)["”]?[ \t]*$/

/**
 * ตัดรายการ "คำอ่าน:" ท้ายบทออก → { text: บทที่ไม่มีรายการ, readings }
 * ไม่มีรายการ → คืนบทเดิม · รูปแบบ: "คำ = คำอ่าน" ทีละบรรทัด (รับ : → และ "อ่านว่า" ด้วย) · "ไม่มี" = ไม่มีคำยาก
 */
export function parseReadingsBlock(raw) {
  const text = String(raw ?? '')
  const m = HEADING_RE.exec(text)
  if (!m) return { text, readings: {} }
  const before = text.slice(0, m.index).replace(/[\s\-—_*=]+$/, '')
  const block = [m[1] ?? '', ...text.slice(m.index + m[0].length).split(/\r?\n/)]
  const found = {}
  for (const line of block) {
    if (!line.trim()) continue
    const hit = LINE_RE.exec(line)
    if (hit) found[hit[1]] = hit[2]
  }
  return { text: before + '\n', readings: cleanReadings(found) }
}


/**
 * กฎท้าย prompt เขียนบท (บทภาษาไทย) — ให้ ChatGPT แนบคำอ่านของคำยากที่ใช้ในบท
 * เสียง VoxCPM2 อ่านตามตัวสะกด คำบาลี/สันสกฤต/ชื่อเฉพาะจึงเพี้ยน ("ปฏิจจสมุปบาท" → "ประติศจสมุบประบาท")
 */
export const READINGS_RULE = `- **คำอ่านท้ายบท (ข้อยกเว้นของข้อ "ห้ามมีคำปิดท้าย")** — ถ้าบทมีคำที่ออกเสียงไม่ตรงตัวสะกด (คำบาลี/สันสกฤต คำธรรมะ ชื่อเฉพาะ คำย่อ ตัวเลขที่อ่านได้หลายแบบ) ให้ต่อท้ายบทด้วยบรรทัด "คำอ่าน:" แล้วตามด้วยบรรทัดละคำ รูปแบบ "คำในบท = คำอ่านเขียนตามเสียงแบบไทย คั่นพยางค์ด้วยขีด" เช่น
คำอ่าน:
ปฏิจจสมุปบาท = ปะ-ติด-จะ-สะ-หมุบ-ปะ-บาด
ทิฏฐิ = ทิด-ถิ
  · ใส่เฉพาะคำที่คนทั่วไปมักอ่านผิด ไม่เกิน 15 คำ · คำในบทต้องสะกดตรงกับในบททุกตัวอักษร · ไม่มีคำยาก = ไม่ต้องมีบรรทัด "คำอ่าน:"`
