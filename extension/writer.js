// ใช้ร่วมกันระหว่างแผงข้าง, bridge และงานผลิตอัตโนมัติ เฉพาะหัวข้อและบทพากย์
export const WRITERS = {
  chatgpt: { id: 'chatgpt', agent: 'chatgpt', label: 'ChatGPT' },
  gemini: { id: 'gemini', agent: 'gemini-api', label: 'Gemini API' },
  'gemini-web': { id: 'gemini-web', agent: 'gemini', label: 'Gemini เว็บ' },
}

export function writerOf(id) {
  return Object.hasOwn(WRITERS, id) ? WRITERS[id] : WRITERS.chatgpt
}

// ข้อความที่ content-chatgpt.js ส่งกลับ ไม่ส่งงานข้ามบริการเพราะเครือข่ายช้าหรือกดหยุด
export const chatQuotaReached = message => /ChatGPT แจ้งว่าใช้เกินโควตา/.test(String(message))
