/**
 * ซับไตเติลฝังในวิดีโอ — พื้นทึบหลังตัวอักษร อ่านง่ายทุกภาพ
 *
 * ใช้ไฟล์ ASS (libass ของ ffmpeg) แทน SRT เพราะกำหนดกล่องพื้นทึบ ขนาด และตำแหน่งตามแนวภาพได้
 * BorderStyle 4 = กล่องเดียวครอบทั้งข้อความ (แบบ 3 วาดกล่องแยกทีละส่วน ทำให้มีเหลี่ยมดำโผล่เหนือสระบน/วรรณยุกต์)
 * ภาษาไทยไม่มีช่องว่างระหว่างคำ libass ตัดบรรทัดเองไม่ได้ → ตัดคำด้วย Intl.Segmenter แล้วขึ้นบรรทัดเอง
 *
 * แบบ Active (คาราโอเกะ): ตัวหนาขอบดำ ไม่มีกล่อง คำที่กำลังพูดเปลี่ยนสีทีละคำ + เด้งตอนขึ้นจอ
 * เวลาของแต่ละคำประมาณจากความยาวคำในประโยค (TTS พูดสม่ำเสมอ) — ไม่ต้องถอดเสียงซ้ำ
 *
 * แบบไล่สี (fill): ตัวใหญ่บรรทัดเดียว คำที่พูดไปแล้วกลายเป็นสีส้มไล่เฉดทีละคำ คำที่ยังไม่พูดเป็นสีขาว ขอบเข้มหนา
 * (ผู้ใช้ส่งภาพตัวอย่าง 10 ธ.ค. 2026) — libass ไล่เฉดสีในตัวอักษรไม่ได้ → วาดซ้อน 3 ชั้น แต่ละชั้นตัด (\clip) เป็นแถบ
 * เหลือง/ส้ม/ส้มเข้ม จากบนลงล่าง · คำที่พูดใช้ \kf (ไล่สีจากซ้ายไปขวาตามเวลาพูด)
 */

export const SUBTITLE_STYLES = {
  off: { label: 'ไม่ใส่' },
  black: { label: 'พื้นดำ ตัวขาว', text: 'FFFFFF', box: '000000' },
  white: { label: 'พื้นขาว ตัวดำ', text: '111111', box: 'FFFFFF' },
  yellow: { label: 'พื้นเหลือง ตัวดำ', text: '111111', box: 'FFD400' },
  'active-yellow': { label: 'Active · ขาว ไฮไลต์เหลือง', active: true, text: 'FFFFFF', hi: 'FFD21F', outline: '111111' },
  'active-red': { label: 'Active · ขาว ไฮไลต์แดง', active: true, text: 'FFFFFF', hi: 'FF3B3B', outline: '111111' },
  'active-cyan': { label: 'Active · ฟ้านีออน', active: true, text: 'E8FBFF', hi: '37C6FF', outline: '0A1C26' },
  'active-pop': { label: 'Active · เหลืองป๊อป ไฮไลต์ส้ม', active: true, text: 'FFE14D', hi: 'FF7A1A', outline: '111111' },
  'active-purple': { label: 'Active · ม่วงคาราโอเกะ', active: true, text: 'F4EEFF', hi: 'B964FF', outline: '1E0E30' },
  'active-green': { label: 'Active · เขียวเกม', active: true, text: '8CFF7A', hi: 'F4FF4D', outline: '0E2A12' },
  // ไล่สีตามเสียง — ตัวใหญ่บรรทัดเดียว คำที่พูดแล้วเปลี่ยนเป็นสีที่เลือก (ไล่เฉด บน→ล่าง) · ผู้ใช้ขอให้เปลี่ยนสีได้ (10 ธ.ค. 2026)
  ...fillStyles({
    orange: ['ส้ม', ['FFC21F', 'FF9A0D', 'FF6A00'], '2A1405'],
    yellow: ['เหลือง', ['FFF27A', 'FFE11F', 'FFC400'], '2A2205'],
    gold: ['ทอง', ['FFE9A0', 'F2C14E', 'C98A12'], '2A1A05'],
    red: ['แดง', ['FF8A7A', 'FF4A3D', 'E01E1E'], '2A0505'],
    pink: ['ชมพู', ['FFB3E0', 'FF6FC0', 'F0369E'], '2E0620'],
    purple: ['ม่วง', ['E0B8FF', 'B97BFF', '8A3DF0'], '1A0630'],
    blue: ['ฟ้า', ['A8F2FF', '4FD2FF', '1A9BFF'], '051A2E'],
    green: ['เขียว', ['C8FF8A', '7EEB4A', '2FBF2F'], '062A0A'],
  }),
}

/** { 'fill-orange': {...}, ... } — คำที่ยังไม่พูดเป็นสีขาวทุกแบบ */
function fillStyles(colors) {
  return Object.fromEntries(
    Object.entries(colors).map(([id, [name, bands, outline]]) => [`fill-${id}`, { label: `ไล่สีตามเสียง · ${name} (ตัวใหญ่บรรทัดเดียว)`, fill: true, text: 'FFFFFF', bands, outline }]),
  )
}

// สระบน/ล่าง วรรณยุกต์ ไม่กินความกว้าง
const COMBINING = /[ัิ-ฺ็-๎]/g
// อักษรจีนกว้างเกือบ 2 เท่าของตัวไทย/อังกฤษ
const HAN = /[\u3000-\u9fff\uff00-\uffef]/g
const width = (s) => s.replace(COMBINING, '').length + 0.8 * (s.match(HAN)?.length ?? 0)
/** Leelawadee UI ไม่มีอักษรจีน — คลิปพากย์จีนใช้ Microsoft YaHei */
const fontFor = (entries) => (entries.some((e) => /[\u3400-\u9fff]/.test(e.text ?? '')) ? 'Microsoft YaHei' : 'Leelawadee UI')

const segmenter = new Intl.Segmenter('th', { granularity: 'word' })

/** ตัดข้อความเป็นบรรทัดยาวไม่เกิน maxChars โดยไม่ตัดกลางคำ */
export function wrapText(text, maxChars) {
  const clean = text.replace(/\s+/g, ' ').trim()
  // เฉลี่ยความยาวทุกบรรทัดให้ใกล้กัน — กันบรรทัดสุดท้ายเหลือคำเดียว
  const target = Math.ceil(width(clean) / Math.ceil(width(clean) / maxChars))
  const lines = []
  let cur = ''
  for (const { segment, isWordLike } of segmenter.segment(clean)) {
    // เครื่องหมาย (... , !) ติดท้ายบรรทัดเดิมเสมอ ไม่ขึ้นต้นบรรทัดใหม่
    const punctuation = !isWordLike && segment.trim()
    if (!punctuation && width(cur + segment) > target + 2 && cur.trim()) {
      lines.push(cur.trim())
      cur = segment.trimStart()
    } else {
      cur += segment
    }
  }
  if (cur.trim()) lines.push(cur.trim())
  // คำสุดท้ายเหลือบรรทัดเดียวสั้นๆ → รวมกับบรรทัดก่อนถ้ายังไม่ยาวเกินไป
  if (lines.length > 1 && width(lines.at(-1)) < target * 0.35 && width(lines.at(-2) + lines.at(-1)) <= maxChars + 4) {
    lines.splice(-2, 2, lines.at(-2) + lines.at(-1))
  }
  return lines
}

const assTime = (sec) => {
  const cs = Math.max(0, Math.round(sec * 100))
  const h = Math.floor(cs / 360000)
  const m = Math.floor(cs / 6000) % 60
  const s = Math.floor(cs / 100) % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`
}

/** สี ASS = &HAABBGGRR (alpha 00 = ทึบ) */
const assColor = (hex, alpha = '00') => `&H${alpha}${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}`.toUpperCase()

const escapeAss = (s) => s.replace(/\\/g, '\\\\').replace(/[{}]/g, (c) => (c === '{' ? '(' : ')'))

/**
 * timeline (timecode.json) → เนื้อหาไฟล์ .ass
 * ประโยคยาวเกิน 2 บรรทัด → แบ่งเป็นหลายจอ เวลาแบ่งตามความยาวข้อความ
 */
export function buildAss(entries, { width: W, height: H, style = 'black' }) {
  const st = SUBTITLE_STYLES[style] ?? SUBTITLE_STYLES.black
  if (st.active) return buildActiveAss(entries, { W, H, st })
  if (st.fill) return buildFillAss(entries, { W, H, st })
  const portrait = H > W
  const fontSize = portrait ? 66 : 54
  const maxChars = portrait ? 18 : 40
  const marginV = portrait ? Math.round(H * 0.2) : Math.round(H * 0.06) // แนวตั้งยกสูงพ้นปุ่มของ Shorts/Reels
  const pad = Math.round(fontSize * 0.28)

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontFor(entries)},${fontSize},${assColor(st.text)},${assColor(st.text)},${assColor(st.box)},${assColor(st.box)},-1,0,0,0,100,100,0,0,4,${pad},0,2,60,60,${marginV},222

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
  const events = []
  entries.forEach((e, i) => {
    const text = String(e.text ?? '').trim()
    if (!text) return
    // ค้างไว้ถึงประโยคถัดไปถ้าช่วงเงียบสั้น — ไม่กะพริบ
    const next = entries[i + 1]?.start
    const end = next != null && next - e.end < 0.6 ? next : e.end + 0.15
    const lines = wrapText(text, maxChars)
    const pages = []
    for (let p = 0; p < lines.length; p += 2) pages.push(lines.slice(p, p + 2))
    const total = pages.reduce((n, pg) => n + width(pg.join('')), 0) || 1
    let t = e.start
    pages.forEach((pg, p) => {
      const pageEnd = p === pages.length - 1 ? end : t + (end - e.start) * (width(pg.join('')) / total)
      events.push(`Dialogue: 0,${assTime(t)},${assTime(pageEnd)},Default,,0,0,0,,${pg.map(escapeAss).join('\\N')}`)
      t = pageEnd
    })
  })
  return header + events.join('\n') + '\n'
}

/** ช่วงเวลาที่ประโยคค้างบนจอ — ค้างถึงประโยคถัดไปถ้าเงียบสั้น ไม่กะพริบ */
const holdEnd = (entries, i) => {
  const next = entries[i + 1]?.start
  return next != null && next - entries[i].end < 0.6 ? next : entries[i].end + 0.15
}

/** น้ำหนักเวลาของคำ = ความยาวที่อ่านออกเสียง (ไม่นับสระบน/ล่าง วรรณยุกต์) */
const wordWeight = (seg) => Math.max(1, width(seg.replace(/[^\p{L}\p{N}]/gu, '')))

/**
 * ซับแบบ Active — แต่ละคำเป็นหนึ่ง event ที่แสดงทั้งหน้าจอเดิม แต่ระบายสีเฉพาะคำที่กำลังพูด
 * ขึ้นหน้าใหม่ = เด้งจาก 80% → 100% ใน 0.12 วิ
 */
function buildActiveAss(entries, { W, H, st }) {
  const portrait = H > W
  const fontSize = portrait ? 92 : 70
  const maxChars = portrait ? 14 : 28
  const marginV = portrait ? Math.round(H * 0.22) : Math.round(H * 0.08)
  const outline = portrait ? 7 : 6
  const base = assColor(st.text)
  const hi = assColor(st.hi)

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontFor(entries)},${fontSize},${base},${base},${assColor(st.outline)},&H80000000,-1,0,0,0,100,100,0,0,1,${outline},3,2,50,50,${marginV},222

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
  const events = []
  entries.forEach((e, i) => {
    const text = String(e.text ?? '').trim()
    if (!text) return
    const end = holdEnd(entries, i)
    const lines = wrapText(text, maxChars)
    const pages = []
    for (let p = 0; p < lines.length; p += 2) pages.push(lines.slice(p, p + 2))
    // คำทั้งประโยค (พร้อมบรรทัดและหน้าที่อยู่) — แบ่งเวลาพูดตามน้ำหนักคำ
    const words = []
    pages.forEach((pg, p) => pg.forEach((line, l) => {
      for (const { segment, isWordLike } of segmenter.segment(line)) {
        // เฉพาะคำที่อ่านออกเสียงได้ไฮไลต์ · จุด/... เป็นช่วงหยุด ให้คำก่อนหน้าค้างสีไว้
        words.push({ page: p, line: l, text: segment, w: isWordLike ? wordWeight(segment) : 0, pause: /[.…]/.test(segment) ? 1 : 0 })
      }
    }))
    const totalW = words.reduce((n, w) => n + w.w + w.pause, 0) || 1
    const speak = Math.max(0.3, e.end - e.start)
    let t = e.start
    for (const w of words) {
      w.start = t
      t += speak * ((w.w + w.pause) / totalW)
    }
    pages.forEach((pg, p) => {
      const pageWords = words.filter((w) => w.page === p)
      const spoken = pageWords.filter((w) => w.w > 0)
      const pageEnd = p === pages.length - 1 ? end : words.find((w) => w.page === p + 1)?.start ?? end
      spoken.forEach((cur, k) => {
        const from = k === 0 ? pageWords[0].start : cur.start
        const to = k === spoken.length - 1 ? pageEnd : spoken[k + 1].start
        if (to - from < 0.01) return
        const body = pg
          .map((_, l) =>
            pageWords
              .filter((w) => w.line === l)
              .map((w) => (w === cur ? `{\\1c${hi}}${escapeAss(w.text)}{\\1c${base}}` : escapeAss(w.text)))
              .join(''),
          )
          .join('\\N')
        const pop = k === 0 ? '{\\fscx82\\fscy82\\t(0,120,\\fscx100\\fscy100)}' : ''
        events.push(`Dialogue: 0,${assTime(from)},${assTime(to)},Default,,0,0,0,,${pop}${body}`)
      })
    })
  })
  return header + events.join('\n') + '\n'
}

/**
 * ซับแบบไล่สี — 1 หน้าจอ = 1 บรรทัดสั้น คำที่พูดแล้วเป็นสีส้ม (ไล่เฉดบน→ล่าง) คำที่ยังไม่พูดสีขาว
 * ชั้น 0 = ตัวเต็มพร้อมขอบ/เงา สีส้มเข้ม · ชั้น 1, 2 = ไม่มีขอบ ตัดเหลือแถบบน สีอ่อนลง → ดูเป็นไล่เฉด
 */
function buildFillAss(entries, { W, H, st }) {
  const portrait = H > W
  const fontSize = portrait ? 152 : 100
  const maxChars = portrait ? 11 : 22
  const outline = portrait ? 11 : 8
  const shadow = portrait ? 7 : 5
  const base = portrait ? Math.round(H * 0.73) : Math.round(H * 0.9) // เส้นล่างของบรรทัด (\an2 + \pos)
  const white = assColor(st.text)
  const [top, mid, bottom] = st.bands.map((c) => assColor(c))
  // ช่วงตัวอักษรไทยจริง (ไม่นับสระล่าง/บน): ประมาณ 0.3–0.95 ของขนาดฟอนต์เหนือเส้นล่างของกล่องข้อความ
  const glyphBottom = base - Math.round(fontSize * 0.3)
  const glyphTop = base - Math.round(fontSize * 0.95)
  const cut1 = Math.round(glyphTop + (glyphBottom - glyphTop) * 0.38)
  const cut2 = Math.round(glyphTop + (glyphBottom - glyphTop) * 0.72)

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontFor(entries)},${fontSize},${bottom},${white},${assColor(st.outline)},&H70000000,-1,0,0,0,100,100,0,0,1,${outline},${shadow},2,40,40,0,222

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
  // คำที่ห้ามขึ้นบรรทัดกลางคำ (โปรแกรม China/พุทธ/๑บาท ใช้คำในพจนานุกรมคำอ่าน — โปรแกรมนี้ยังไม่มี)
  const hard = []
  const events = []
  entries.forEach((e, i) => {
    const text = String(e.text ?? '').trim()
    if (!text) return
    const end = holdEnd(entries, i)
    const flat = text.replace(/\s+/g, ' ')
    const spans = []
    for (const w of hard) for (let k = flat.indexOf(w); k >= 0; k = flat.indexOf(w, k + w.length)) spans.push([k, k + w.length])
    // คำที่แสดง — จุด/... ไม่แสดง (แบบในภาพตัวอย่าง) แต่เป็นช่วงหยุด ให้สีค้างที่คำก่อนหน้า · ช่องว่างเก็บไว้เป็นช่องว่างในบรรทัด
    const words = []
    for (const { segment, index, isWordLike } of segmenter.segment(flat)) {
      const bare = segment.trim()
      const prev = words.at(-1)
      if (bare && prev && !prev.space && !prev.pause && spans.some(([a, b]) => index > a && index < b && prev.index >= a)) {
        prev.text += bare
        prev.w += wordWeight(bare)
        continue
      }
      if (!bare || /^[.…,]+$/.test(bare)) {
        if (words.length) {
          words.at(-1).pause += /[.…]/.test(segment) ? 1 : 0
          words.at(-1).space ||= /\s/.test(segment)
        }
        continue
      }
      words.push({ text: bare, index, w: isWordLike ? wordWeight(bare) : 0.5, pause: 0, space: false })
    }
    if (!words.length) return
    // แบ่งบรรทัดจากคำ ให้ยาวใกล้กันทุกบรรทัด (ไม่นับจุดที่ไม่แสดง) · บรรทัดท้ายสั้นมากรวมกับบรรทัดก่อน
    const total = words.reduce((n, w) => n + width(w.text), 0)
    const target = total / Math.max(1, Math.ceil(total / maxChars))
    const lines = [[]]
    let cur = 0
    for (const w of words) {
      // ขึ้นบรรทัดใหม่เมื่อยาวเกินเป้า หรือเจอช่องว่างในบท (จบวลี) หลังได้ความยาวพอสมควรแล้ว
      const prev = lines.at(-1).at(-1)
      if (cur > 0 && (cur + width(w.text) > target + 1.5 || (prev?.space && cur >= target * 0.6))) {
        lines.push([])
        cur = 0
      }
      lines.at(-1).push(w)
      cur += width(w.text)
    }
    const lineWidth = (ws) => ws.reduce((n, w) => n + width(w.text), 0)
    if (lines.length > 1 && lineWidth(lines.at(-1)) < target * 0.4 && lineWidth(lines.at(-2)) + lineWidth(lines.at(-1)) <= maxChars + 3) {
      lines.splice(-2, 2, [...lines.at(-2), ...lines.at(-1)])
    }
    // เวลาพูดแบ่งตามน้ำหนักคำ (เหมือนแบบ Active) — เวลาหยุดหลังคำนับรวมในคำนั้น
    const totalW = words.reduce((n, w) => n + w.w + w.pause, 0) || 1
    const speak = Math.max(0.3, e.end - e.start)
    let t = e.start
    for (const w of words) {
      w.start = t
      t += speak * ((w.w + w.pause) / totalW)
      w.end = t
    }
    lines.forEach((shown, l) => {
      const from = shown[0].start
      const to = l === lines.length - 1 ? end : lines[l + 1][0].start
      if (to - from < 0.01) return
      // \kf = เวลาไล่สีของคำ (หน่วย 1/100 วิ) นับต่อกันจากเวลาเริ่มของบรรทัด
      const body = shown.map((w, k) => `{\\kf${Math.max(0, Math.round((w.end - w.start) * 100))}}${escapeAss(w.text)}${w.space && k < shown.length - 1 ? ' ' : ''}`).join('')
      // คำเดียวยาวเกินจอ (ชื่อบาลียาวๆ) → บีบแนวนอน ไม่บีบแนวตั้ง แถบสีไล่เฉดจะได้ตรงตัวอักษร
      const sx = Math.min(100, Math.round(((maxChars + 3) / lineWidth(shown)) * 100))
      const at = `\\an2\\pos(${Math.round(W / 2)},${base})`
      const pop = `\\fscx${Math.round(sx * 0.86)}\\fscy86\\t(0,110,\\fscx${sx}\\fscy100)`
      const layer = (n, extra) => `Dialogue: ${n},${assTime(from)},${assTime(to)},Default,,0,0,0,,{${at}${pop}${extra}}${body}`
      events.push(layer(0, ''))
      events.push(layer(1, `\\bord0\\shad0\\1c${mid}\\clip(0,0,${W},${cut2})`))
      events.push(layer(2, `\\bord0\\shad0\\1c${top}\\clip(0,0,${W},${cut1})`))
    })
  })
  return header + events.join('\n') + '\n'
}
