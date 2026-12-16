/** Editable draft that survives refreshes and keeps failed saves recoverable. */
export function createScriptEditor({ input, saveButton, resetButton, continueButton = null, getSource, getKey, isBusy, onDraft, onSave, onContinue = null, onStatus }) {
  let owner = null, base = '', draft = '', saving = false, continuing = false
  const dirty = () => {
    const source = getSource()
    if (!source) return false
    if (getKey() !== owner) return source.draft !== undefined && source.draft !== source.text
    return draft !== base
  }
  function render() {
    const source = getSource()
    const key = getKey()
    if (key !== owner) {
      owner = key
      base = source?.text ?? ''
      draft = source?.draft ?? base
    } else if (!dirty() && !saving && source?.text !== base) {
      base = source?.text ?? ''
      draft = source?.draft ?? base
    }
    if (input.value !== draft) input.value = draft
    const blocked = saving || isBusy() || !source
    input.readOnly = saving || !source
    saveButton.disabled = blocked || !draft.trim()
    saveButton.textContent = saving ? 'กำลังบันทึก…' : 'บันทึกบท'
    saveButton.title = isBusy() ? 'หยุดงานหรือรอให้เสร็จก่อนบันทึกบท ร่างที่แก้ยังอยู่' : ''
    resetButton.disabled = saving || !source || !dirty()
    if (continueButton) {
      continueButton.disabled = blocked || !draft.trim() || !onContinue
      continueButton.textContent = saving && continuing ? 'กำลังบันทึกและเริ่มทำคลิป…' : '▶ ใช้บทนี้ทำคลิปอัตโนมัติ'
    }
  }
  input.addEventListener('input', () => {
    if (saving || !getSource()) return
    draft = input.value
    onDraft(draft)
    render()
    onStatus(dirty() ? (isBusy() ? 'เก็บร่างไว้แล้ว — หยุดงานหรือรอให้เสร็จก่อนบันทึกบท' : 'มีบทที่แก้ไข — กดบันทึกบทก่อนสร้างเสียง') : '')
  })
  resetButton.addEventListener('click', () => {
    if (saving || !getSource()) return
    base = getSource().text
    draft = base
    onDraft(draft)
    render()
    onStatus('คืนบทที่บันทึกไว้แล้ว', 'ok')
  })
  async function commit(continueAfter = false) {
    if (saving || isBusy() || !getSource() || !draft.trim()) return
    if (continueAfter && !onContinue) return
    const snapshot = { key: owner, text: draft, previous: base }
    let savedSuccessfully = false
    saving = true
    continuing = continueAfter
    render()
    onStatus(continueAfter ? 'กำลังบันทึกบทและเริ่มทำคลิปอัตโนมัติ…' : 'กำลังบันทึกบท…', 'busy')
    try {
      const saved = await onSave(snapshot)
      savedSuccessfully = true
      if (getKey() === snapshot.key) {
        base = saved ?? snapshot.text
        draft = base
        onDraft(draft)
        onStatus(base === snapshot.previous ? 'บันทึกบทแล้ว — ข้อความตรงกับฉบับที่บันทึกไว้' : 'บันทึกบทแล้ว — หากมีเสียงเดิม ให้สร้างเสียงใหม่ตามบทที่แก้', 'ok')
      }
      if (continueAfter) {
        if (getKey() !== snapshot.key) throw new Error('หัวข้อเปลี่ยนแล้ว — เลือกบทที่จะทำคลิปอีกครั้ง')
        await onContinue({ ...snapshot, text: saved ?? snapshot.text })
        onStatus('เริ่มทำคลิปอัตโนมัติจากบทนี้แล้ว', 'ok')
      }
    } catch (error) {
      onStatus(continueAfter && savedSuccessfully ? 'บันทึกบทแล้ว แต่เริ่มทำคลิปไม่ได้: ' + error.message : (error.message || 'บันทึกบทไม่สำเร็จ — ร่างที่แก้ยังอยู่'), 'error')
    } finally {
      saving = false
      continuing = false
      render()
    }
  }
  saveButton.addEventListener('click', () => commit(false))
  continueButton?.addEventListener('click', () => commit(true))
  return { render, reload: () => { owner = null; render() }, dirty, text: () => getKey() === owner ? draft : (getSource()?.draft ?? getSource()?.text ?? ''), saving: () => saving }
}
