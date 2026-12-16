import { normalizeAiInstructions, aiInstructionsRule } from './ai-instructions.js'
export const CUSTOM_GENRE_LABEL = 'กำหนดหมวดหมู่เอง'
export function customGenreRule() {
  return '**หมวดของคลิปนี้: กำหนดหมวดหมู่เอง** — ใช้หมวดและรายละเอียดจากช่อง “คำแนะนำเพิ่มเติมที่ AI ต้องทำตาม” เป็นหลัก ไม่บังคับให้เข้าหมวดสำเร็จรูป ไม่สุ่มหมวดอื่นมาแทน กฎภาษา ลายเส้น รูปแบบไฟล์ จำนวนช็อต รุ่นโมเดล และเครดิตยังใช้ตามค่าที่โปรแกรมกำหนด'
}
function requiredNotes(value) {
  const text = normalizeAiInstructions(value)
  if (!text) throw new Error('เลือกกำหนดหมวดหมู่เองแล้ว — กรุณาระบุหมวดหรือเนื้อหาที่ต้องการในช่องคำแนะนำเพิ่มเติมที่ AI ต้องทำตาม')
  return text
}
export function customTopicsPrompt({ aiInstructions, languageName, minutes = 1, scored = false, avoid = [], seen = [], insights = '' }) {
  const notes = requiredNotes(aiInstructions)
  const table = scored
    ? '| # | Video Title | Genre | Hook | Search | Visual | Score | Why |\n|---|---|---|---|---|---|---|---|'
    : '| # | Video Title | Genre |\n|---|---|---|'
  return customGenreRule() + '\n\nเสนอหัวข้อคลิป 5 หัวข้อที่น่าสนใจ คนละเรื่อง คนละมุมเล่า ยาวประมาณ ' + minutes + ' นาที\nชื่อหัวข้อทั้ง 5 ต้องเป็น' + languageName + 'เท่านั้น\nคอลัมน์ Genre ใส่ชื่อหมวดจริงตามที่ผู้ใช้ระบุ ไม่ใส่คำว่า custom\n'
    + (scored ? 'ให้คะแนน Hook, Search, Visual ข้อละ 1–10 และ Score รวม 0–100 อย่างตรงไปตรงมา พร้อมเหตุผลสั้น ๆ ใน Why\n' : '')
    + (avoid.length ? 'ห้ามซ้ำหรือคล้ายหัวข้อที่ทำแล้ว:\n' + avoid.map(t => '- ' + t).join('\n') + '\n' : '')
    + (seen.length ? 'ห้ามเสนอหัวข้อเหล่านี้ซ้ำ:\n' + seen.slice(0, 80).map(t => '- ' + t).join('\n') + '\n' : '')
    + (insights ? 'ข้อมูลผลงานเดิมเพื่อประกอบการเลือกมุมเล่า (ยังคงใช้หมวดที่ผู้ใช้กำหนด):\n' + insights + '\n' : '')
    + 'ตอบเฉพาะตาราง markdown นี้ ห้ามสร้างไฟล์หรือมีคำนำนอกตาราง:\n' + table
    + aiInstructionsRule(notes, 'กำหนดหมวดและเลือกหัวข้อ')
}
export function customScriptPrompt({ title, aiInstructions, languageName, lengthRule, personRule, engagementRule = '', readingsRule = '' }) {
  const notes = requiredNotes(aiInstructions)
  return customGenreRule() + '\n\nเขียนบทพากย์ฉบับเต็มสำหรับหัวข้อ:\n“' + title + '”\nภาษาของ narration: ' + languageName + ' — เขียนทั้งเรื่องเป็นภาษานี้ภาษาเดียว\n'
    + lengthRule + '\nเปิดเรื่องให้น่าสนใจ เนื้อหาตรงหมวดและคำแนะนำของผู้ใช้ เล่าจบครบถ้วน ไม่แต่งข้อเท็จจริงเป็นข้อมูลจริง\n'
    + 'ตอบเฉพาะบทพากย์พร้อมนำไปทำเสียง ห้ามมีหัวข้อ markdown ตาราง คำอธิบาย ฉาก ภาพ หรือ timecode\n1 บรรทัด = 1 ช่วงลมหายใจ ใช้ ... แทนช่วงพักสั้น เว้นบรรทัดว่างแทนขึ้นบทใหม่ ห้ามใส่ [pause]\n'
    + personRule + '\n' + engagementRule + '\n' + readingsRule
    + aiInstructionsRule(notes, 'กำหนดหมวดและเขียนบท')
}
/** Keep the notes field available for every category; custom mode only changes its guidance. */
export function bindCustomGenre({ select, hint, input, box, notesHint, notesLabel }) {
  function render() {
    const custom = select.value === 'custom'
    hint.textContent = custom ? 'ระบุหมวดและรายละเอียดที่ต้องการในช่องคำแนะนำเพิ่มเติมด้านล่าง แล้วกดบันทึกหรือเริ่มสร้างงาน' : 'กรอกคำแนะนำเพิ่มเติมให้ AI ได้ทุกหมวด แม้ไม่ได้เลือกกำหนดหมวดหมู่เอง'
    notesHint.textContent = custom ? 'ระบุหมวดที่ต้องการ เช่น ความรู้สุขภาพสัตว์เลี้ยง เล่าเข้าใจง่าย · บันทึกไว้ใช้ครั้งต่อไปได้' : 'ใช้กับ AI เลือกหัวข้อ เขียนบท และกำกับภาพ · กรอกได้ทุกหมวดและบันทึกไว้ใช้ครั้งต่อไป'
    notesLabel.textContent = custom ? 'คำแนะนำเพิ่มเติมที่ AI ต้องทำตาม · ระบุหมวดของคุณที่นี่' : 'คำแนะนำเพิ่มเติมที่ AI ต้องทำตาม'
    return custom
  }
  select.addEventListener('change', () => {
    if (render()) { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); input.focus({ preventScroll: true }) }
  })
  return { render }
}

/** Manual and automatic controls edit the same persisted category. */
export function bindGenreSelectors({ source, manual, onChange, onRender }) {
  for (const option of source.options) manual.append(option.cloneNode(true))
  function render(value, disabled) {
    for (const select of [source, manual]) { select.value = value; select.disabled = disabled }
    onRender()
  }
  for (const select of [source, manual]) select.addEventListener('change', async () => {
    const value = select.value
    render(value, select.disabled)
    await onChange(value)
  })
  return { render }
}
