// ส่งข้อความจาก bridge เท่านั้น ห้ามใส่ key ลงในคิว, URL หรือข้อความแจ้งข้อผิดพลาด
const API = 'https://generativelanguage.googleapis.com/v1beta/models'

export function textModel(models) {
  const choices = []
  for (const m of models ?? []) {
    if (!m.supportedGenerationMethods?.includes('generateContent')) continue
    const match = /^models\/(gemini-(\d+(?:\.\d+)?)-(flash|pro)(-preview(?:-[\d-]+)?)?)$/.exec(m.name)
    if (match) choices.push({ name: match[1], version: Number(match[2]), pro: match[3] === 'pro', preview: !!match[4] })
  }
  // เลือก Flash รุ่นเสถียรก่อน ไม่เปลี่ยนรุ่นหรือส่งคำขอซ้ำโดยอัตโนมัติเมื่อ API แจ้งข้อผิดพลาด
  choices.sort((a, b) => a.preview - b.preview || a.pro - b.pro || b.version - a.version)
  if (!choices.length) throw new Error('ไม่พบโมเดล Gemini สำหรับเขียนข้อความที่ใช้กับคีย์นี้ได้')
  return choices[0].name
}

export async function generateText(prompt, { key, model, signal, request = fetch }) {
  if (!key) throw new Error('ยังไม่ได้ใส่ Gemini API key ในเมนูหัวข้อและบท')
  if (!prompt?.trim()) throw new Error('ไม่มีคำสั่งสำหรับ Gemini API')
  const headers = { 'x-goog-api-key': key, 'content-type': 'application/json' }
  async function send(url, body) {
    const res = await request(url, { headers, signal, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    if (res.ok) return data
    if (res.status === 429) throw new Error('Gemini API เกินโควตา ลองภายหลังหรือเลือก Gemini เว็บ')
    if ([400, 401, 403].includes(res.status)) throw new Error('Gemini API ปฏิเสธคำขอ ตรวจสอบคีย์ สิทธิ์ และการเรียกเก็บเงิน (HTTP ' + res.status + ')')
    throw new Error('เรียก Gemini API ไม่สำเร็จ (HTTP ' + res.status + ')')
  }
  model ||= textModel((await send(API + '?pageSize=200')).models)
  if (!/^gemini-[a-z0-9.-]+$/i.test(model)) throw new Error('ชื่อโมเดล Gemini ไม่ถูกต้อง')
  signal?.throwIfAborted()
  const data = await send(API + '/' + model + ':generateContent', {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
  })
  const candidate = data.candidates?.[0]
  if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
    throw new Error('Gemini API ตอบไม่จบ (' + candidate.finishReason + ')')
  }
  const text = (candidate?.content?.parts ?? []).filter(part => !part.thought).map(part => part.text || '').join('').trim()
  if (!text) throw new Error('Gemini API ไม่ได้ส่งข้อความกลับมา')
  return { text, files: [], meta: { model } }
}
