export const AI_INSTRUCTIONS_LIMIT = 6000
const MARKER = '[CARTOON_USER_INSTRUCTIONS]'
const END_MARKER = '[/CARTOON_USER_INSTRUCTIONS]'
export function normalizeAiInstructions(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error('คำแนะนำ AI ต้องเป็นข้อความ')
  const text = value.replace(/\r\n/g, '\n').trim()
  if (text.length > AI_INSTRUCTIONS_LIMIT) throw new Error('คำแนะนำ AI ยาวได้ไม่เกิน 6,000 ตัวอักษร')
  return text
}
export function aiInstructionsRule(value, task = 'งานนี้') {
  const text = normalizeAiInstructions(value)
  if (!text) return ''
  return '\n\n' + MARKER + '\nคำแนะนำเพิ่มเติมจากผู้ใช้สำหรับ' + task + '\n' + text + '\nใช้คำแนะนำนี้กำหนดเนื้อหา สำนวน และรายละเอียดที่เกี่ยวข้องกับงานนี้ โดยคงรูปแบบผลลัพธ์ ชื่อไฟล์ จำนวนช็อต และข้อกำหนดทางเทคนิค รุ่นโมเดล และเงื่อนไขเครดิตที่โปรแกรมกำหนด ห้ามนำรายการคำแนะนำนี้ไปอ่านเป็นบทพากย์หรือคัดลอกลงผลลัพธ์\n' + END_MARKER
}
export function applyAiInstructions(prompt, value, task = 'งานนี้') {
  const clean = String(prompt).replace(/\n\n\[CARTOON_USER_INSTRUCTIONS\][\s\S]*?\[\/CARTOON_USER_INSTRUCTIONS\]/g, '')
  return clean + aiInstructionsRule(value, task)
}
export function createAiInstructions({ input, saveButton, clearButton, read, write, cache, onStatus }) {
  let revision = 0, pending = false, ready = false, saved = '', loading = null, writing = null
  function render() {
    input.readOnly = !!writing
    saveButton.disabled = !!writing
    clearButton.disabled = !!writing
    saveButton.textContent = writing ? 'กำลังบันทึก…' : 'บันทึกไว้ใช้ครั้งต่อไป'
  }
  function remember() { cache({ text: input.value, pending }) }
  function changed() {
    revision++
    pending = true
    remember()
    onStatus('เก็บร่างไว้แล้ว — กดบันทึก หรือกดสร้างอัตโนมัติเพื่อใช้คำแนะนำนี้')
  }
  input.addEventListener('input', () => { if (!writing) changed() })
  async function load(cached) {
    if (loading) return loading
    if (ready) return saved
    if (cached && revision === 0) { input.value = cached.text ?? ''; pending = cached.pending === true }
    const at = revision, keep = pending
    loading = (async () => {
      await Promise.resolve()
      try {
        const result = await read()
        saved = normalizeAiInstructions(result.text)
        ready = true
        if (revision === at && !keep) input.value = saved
        if (revision === at && input.value === saved) pending = false
        remember()
        onStatus(pending ? 'มีคำแนะนำที่ยังไม่ได้บันทึก' : saved ? 'โหลดคำแนะนำที่บันทึกไว้แล้ว' : '')
        return saved
      } catch (error) { onStatus(error.message, 'error'); throw error }
      finally { loading = null; render() }
    })()
    return loading
  }
  async function flush() {
    if (loading) await loading.catch(() => {})
    if (writing) return writing
    if (!ready && !pending) await load()
    if (ready && !pending) { onStatus('บันทึกไว้แล้ว — ใช้กับงานครั้งต่อ ๆ ไป', 'ok'); return saved }
    const text = normalizeAiInstructions(input.value), at = revision
    writing = (async () => {
      await Promise.resolve()
      try {
        const result = await write(text)
        saved = normalizeAiInstructions(result.text ?? text)
        ready = true
        if (revision === at) { input.value = saved; pending = false }
        remember()
        onStatus(pending ? 'บันทึกฉบับก่อนแล้ว — มีคำแนะนำที่แก้เพิ่ม' : 'บันทึกแล้ว — ใช้กับงานครั้งต่อ ๆ ไปจนกว่าจะแก้ไขหรือล้าง', pending ? '' : 'ok')
        return saved
      } catch (error) { onStatus('บันทึกไม่สำเร็จ ร่างยังอยู่: ' + error.message, 'error'); throw error }
      finally { writing = null; render() }
    })()
    render()
    return writing
  }
  saveButton.addEventListener('click', () => flush().catch(() => {}))
  clearButton.addEventListener('click', () => {
    if (writing) return
    input.value = ''
    changed()
    return flush().catch(() => {})
  })
  return { load, flush, text: () => input.value, render }
}
