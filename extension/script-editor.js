/** Editable draft that survives refreshes and keeps failed saves recoverable. */
export function createScriptEditor({ input, saveButton, resetButton, getSource, getKey, isBusy, onDraft, onSave, onStatus }) {
  let owner = null, base = '', draft = '', saving = false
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
  saveButton.addEventListener('click', async () => {
    if (saving || isBusy() || !getSource() || !draft.trim()) return
    const snapshot = { key: owner, text: draft, previous: base }
    saving = true
    render()
    onStatus('กำลังบันทึกบท…', 'busy')
    try {
      const saved = await onSave(snapshot)
      if (getKey() === snapshot.key) {
        base = saved ?? snapshot.text
        draft = base
        onDraft(draft)
        onStatus(base === snapshot.previous ? 'บันทึกบทแล้ว — ข้อความตรงกับฉบับที่บันทึกไว้' : 'บันทึกบทแล้ว — หากมีเสียงเดิม ให้สร้างเสียงใหม่ตามบทที่แก้', 'ok')
      }
    } catch (error) {
      onStatus(error.message || 'บันทึกบทไม่สำเร็จ — ร่างที่แก้ยังอยู่', 'error')
    } finally {
      saving = false
      render()
    }
  })
  return { render, reload: () => { owner = null; render() }, dirty, text: () => getKey() === owner ? draft : (getSource()?.draft ?? getSource()?.text ?? ''), saving: () => saving }
}
