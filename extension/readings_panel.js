/**
 * กล่อง "คำที่อ่านผิดบ่อย" ในหัวข้อเสียงพากย์ — ประโยคที่เครื่องพากย์ฟังแล้วยังไม่ตรงบท (พากย์ใหม่ 2 รอบแล้ว)
 * + ช่องแก้คำอ่านเอง (config/readings.json ชนะคำอ่านอื่นทั้งหมด · ใช้ตั้งแต่คลิปถัดไป หรือกดทำเสียงใหม่)
 * สร้างกล่องเองใน #voiceSettingsBox ไม่ต้องแก้ sidepanel.html — ไฟล์นี้ใช้ร่วมกันทุกโปรแกรม (China / พุทธ / ๑บาท)
 */
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props)
  for (const k of kids) if (k != null) n.append(k)
  return n
}

export function initReadingsPanel({ api, localApp }) {
  const host = document.getElementById('voiceSettingsBox')
  if (!host || document.getElementById('readingsBox')) return
  const badge = el('span', { className: 'hint' })
  const box = el('details', { id: 'readingsBox', className: 'readingsBox' }, el('summary', {}, 'คำที่อ่านผิดบ่อย / คำอ่าน ', badge))
  box.style.cssText = 'margin-top:10px;border-top:1px solid rgba(127,127,127,.25);padding-top:8px'
  const hint = el('p', { className: 'hint', textContent: 'เครื่องพากย์ฟังเสียงซ้ำทุกประโยค ประโยคที่ไม่ตรงบทจะพากย์ใหม่เอง 2 รอบ — ที่ยังไม่ตรงอยู่ด้านล่าง ถ้าเป็นคำยาก ใส่คำอ่านแล้วกดทำเสียงใหม่' })
  hint.style.margin = '6px 0'
  const list = el('div')
  const word = el('input', { type: 'text', placeholder: 'คำในบท เช่น ปฏิจจสมุปบาท', maxLength: 40 })
  const reading = el('input', { type: 'text', placeholder: 'คำอ่าน เช่น ปะ-ติด-จะ-สะ-หมุบ-ปะ-บาด', maxLength: 80 })
  for (const i of [word, reading]) i.style.cssText = 'width:100%;box-sizing:border-box;margin:3px 0'
  const save = el('button', { type: 'button', textContent: 'บันทึกคำอ่าน' })
  const status = el('div', { className: 'status', role: 'status' })
  const mine = el('div')
  box.append(hint, list, el('div', {}, word, reading, save), status, mine)
  host.append(box)

  const setStatus = (text, kind = '') => {
    status.textContent = text
    status.className = `status ${kind}`
  }

  function render(data) {
    const items = data.misread.flatMap((c) => c.items.map((m) => ({ ...m, slug: c.slug })))
    badge.textContent = items.length ? `(${items.length} ประโยค)` : ''
    list.replaceChildren(
      items.length
        ? el('ul', { style: 'margin:4px 0;padding-left:18px' }, ...items.slice(0, 20).map((m) =>
            el('li', { style: 'margin:3px 0' },
              el('div', { textContent: `${m.slug} · ประโยค ${m.index + 1}: "${m.text}"` }),
              el('div', { className: 'hint', textContent: `ได้ยิน: "${m.heard}"` }))))
        : el('p', { className: 'hint', textContent: 'ยังไม่มีประโยคที่ฟังไม่ตรงบท' }),
    )
    mine.replaceChildren(
      el('p', { className: 'hint', style: 'margin:8px 0 2px', textContent: `คำอ่านที่แก้เอง ${data.user.length} คำ · คำธรรมะติดโปรแกรม ${data.seed} คำ` }),
      ...data.user.map((r) => {
        const del = el('button', { type: 'button', textContent: '✕', title: 'ลบคำอ่านนี้' })
        del.style.cssText = 'margin-left:6px;padding:0 6px'
        del.addEventListener('click', () => send({ word: r.word, remove: true }, `ลบ "${r.word}" แล้ว`))
        return el('div', { style: 'margin:2px 0' }, `${r.word} → ${r.reading || '(อ่านตามตัวสะกด)'}`, del)
      }),
    )
  }

  async function send(body, done) {
    try {
      const app = await localApp()
      render(await api(app, '/api/readings', body))
      if (done) setStatus(done, 'ok')
    } catch (err) {
      setStatus(err.message, 'error')
    }
  }

  box.addEventListener('toggle', () => box.open && send())
  save.addEventListener('click', () => {
    const w = word.value.trim()
    if (!w) return setStatus('ใส่คำในบทก่อน', 'error')
    send({ word: w, reading: reading.value.trim() }, `บันทึกแล้ว: ${w} → ${reading.value.trim() || '(อ่านตามตัวสะกด)'} · ใช้ตั้งแต่เสียงพากย์ครั้งถัดไป`).then(() => {
      if (status.className.includes('ok')) word.value = reading.value = ''
    })
  })
}
