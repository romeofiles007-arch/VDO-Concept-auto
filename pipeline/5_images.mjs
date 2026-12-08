#!/usr/bin/env node
/**
 * ขั้นที่ 5 — gen ภาพด้วย Google Flow Agent (ข้อ 5-7 ของสเปก)
 *
 * extension จะ: new project → เลือกโหมด agent → วาง prompt → รอ gen
 * → ดึงภาพตามลำดับ shot แล้วเซฟเป็นชื่อ timecode ผ่าน bridge
 *
 *   node pipeline/5_images.mjs <slug>
 *   node pipeline/5_images.mjs <slug> --rename   สั่ง agent เปลี่ยนชื่อ shot ก่อนโหลดด้วย
 */
import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig, projectDir } from './lib/config.mjs'
import { requireBridge, runJob } from './lib/bridge.mjs'
import { flowPrompt, flowStyleNote, aspectOf, stripSafeArea, tagNames, untagShotPrompt, recolorBrief, recolorShotPrompt } from './lib/prompts.mjs'
import { artStyleOf, artIsPhoto } from './lib/art_style.mjs'
import { characterAttachments } from './lib/character.mjs'
import { coverShot, coverBriefLines, hasCover, COVER_NAME } from './lib/cover.mjs'
import { probeSize } from './lib/ffmpeg.mjs'
import { collectImages } from './lib/shotfile.mjs'
import { trimFrames } from './lib/trim_frame.mjs'

const slug = process.argv[2]
if (!slug) {
  console.error('ใช้: node pipeline/5_images.mjs <slug> [--rename]')
  process.exit(1)
}

const config = loadConfig()
if (config.images.provider !== 'google-flow') {
  console.error(`ขั้นนี้รองรับเฉพาะ google-flow — ตอนนี้ config ตั้งเป็น ${config.images.provider}`)
  process.exit(1)
}

const shotDir = projectDir(slug, 'shotlist')
const briefFile = join(shotDir, 'agent_brief.txt')
if (!existsSync(briefFile)) {
  console.error('ไม่พบ agent_brief.txt — รันขั้นที่ 4 ก่อน')
  process.exit(1)
}

const allShots = JSON.parse(readFileSync(join(shotDir, 'shots.json'), 'utf8'))
  .filter((s) => s.prompt)
  .map((s) => ({ ...s, prompt: stripSafeArea(s.prompt).trim() })) // ไม่ให้ Flow เว้นแถบว่างในภาพ
const imagesDir = projectDir(slug, 'images')

const existing = collectImages(imagesDir).images
// --missing: สร้างเฉพาะช็อตที่ยังไม่มีภาพ (เช่น เติม prompt ที่ขาดทีหลัง หรือ Flow ทำไม่ครบรอบก่อน)
// --cover-only: สร้างแค่ภาพปกคลิป (project เก่าที่ยังไม่มีปก)
const onlyMissing = process.argv.includes('--missing')
const coverOnly = process.argv.includes('--cover-only')
const have = new Set(existing.map((i) => i.name))
if (hasCover(slug)) have.add(COVER_NAME)
const titleFile = join(projectDir(slug, 'script'), 'title.txt')
const title = existsSync(titleFile) ? readFileSync(titleFile, 'utf8').trim() : slug
// ปกคลิปเป็นภาพสุดท้ายเสมอ — มีอยู่แล้วก็ไม่สร้างซ้ำ (ยกเว้นสั่ง --cover-only)
const cover = coverOnly || !have.has(COVER_NAME) ? coverShot(slug, title) : null
const timeline = coverOnly ? [] : onlyMissing ? allShots.filter((s) => !have.has(s.filename)) : allShots
const shots = [...timeline, ...(cover ? [cover] : [])]
if (coverOnly) console.log('สร้างภาพปกคลิป')
if (onlyMissing) console.log(`มีภาพแล้ว ${existing.length} ใบ · สร้างเฉพาะที่ขาด ${shots.length} ช็อต`)
else if (existing.length && !coverOnly) console.log(`มีภาพอยู่แล้ว ${existing.length} ใบใน ${imagesDir} — จะถูกเขียนทับถ้าชื่อซ้ำ`)
if (!shots.length) {
  console.log('ทุกช็อตมีภาพครบแล้ว')
  process.exit(0)
}

// brief = Style + Character Bible เดิม + เฉพาะ shot ที่จะสร้าง
// ลายเส้นภาพถ่าย (ภาพเสมือนจริง / แบบหนัง): โทนหม่น เงาเข้ม และเกรดสีคือตัวงาน ห้ามเขียนทับเป็นสีสด
const photoStyle = artIsPhoto(artStyleOf(slug, config))
const recolorIfDrawn = (t) => (photoStyle ? t : recolorBrief(t))
const briefHead = recolorIfDrawn(stripSafeArea(readFileSync(briefFile, 'utf8').split(/^=== SHOT LIST ===$/m)[0]).trim()) // ห้ามโทนเทา/ขาวดำ
// แนวภาพของปก/ช็อตใหม่: ถ้ามีภาพของคลิปนี้แล้ว ใช้แนวเดียวกับภาพที่มี (คลิปเก่าแนวนอนได้ปกแนวนอน)
let aspect = aspectOf(config)
if (existing.length) {
  const { width, height } = await probeSize(existing[0].file).catch(() => ({}))
  if (width && height) aspect = height > width ? '9:16' : '16:9'
}
const names = tagNames(briefHead)
const untag = (s) => {
  const p = untagShotPrompt(stripSafeArea(s.prompt).trim(), names)
  return { ...s, prompt: photoStyle ? p : recolorShotPrompt(p) }
}
// Flow Agent รับคำสั่งได้ครั้งละไม่เกิน 24 ภาพ — เกินนั้นมันไม่สร้าง แต่ตอบกลับมาว่า
// "กรุณาเลือกชุดช็อตไม่เกิน 24 ภาพเพื่อเริ่มสร้างก่อน" (เจอจริง 8 ธ.ค. 2026 คลิป 33 ช็อต + ปก)
// → แบ่งส่งเป็นชุดละไม่เกิน FLOW_BATCH ช็อตใน project เดียวกัน ชุดสุดท้ายมีภาพปก
const FLOW_BATCH = 20
const chunks = []
for (let i = 0; i < timeline.length; i += FLOW_BATCH) chunks.push(timeline.slice(i, i + FLOW_BATCH))
if (!chunks.length) chunks.push([])
const briefOf = (chunk, withCover) => {
  const lines = chunk.map(untag).map((s) => `${s.filename} ${s.prompt}`)
  return [
    briefHead,
    ...(lines.length ? ['=== SHOT LIST ===', ...lines] : []),
    ...(withCover ? coverBriefLines(untag(cover), aspect === '9:16') : []),
  ].join('\n\n')
}

// project ใน Flow ของคลิปนี้ — ลองซ้ำ/ทำต่อจะกลับไป project เดิม (--new-project = เปิดใหม่)
const projectFile = join(imagesDir, '_flow_project.json')
let savedProject = !process.argv.includes('--new-project') && existsSync(projectFile) ? JSON.parse(readFileSync(projectFile, 'utf8')) : null
if (savedProject?.url) console.log(`ใช้ project เดิมใน Flow: ${savedProject.url}`)

await requireBridge()
console.log(`ส่ง ${coverOnly ? 'ภาพปก' : `${shots.length} ช็อต`}ให้ Google Flow${chunks.length > 1 ? ` แบ่งเป็น ${chunks.length} ชุด (ชุดละไม่เกิน ${FLOW_BATCH})` : ''} — เปิดดูเบราว์เซอร์ได้ ห้ามปิดแท็บระหว่างรอ`)
if (!coverOnly) console.log('งาน batch ขนาดนี้ปกติใช้เวลา 10-40 นาที')

const total = shots.length
let savedFiles = 0
let doneBefore = 0 // ภาพที่ได้จากชุดก่อนๆ — นับรวมให้ autopilot เห็นความคืบหน้าของทั้งคลิป
for (let c = 0; c < chunks.length; c++) {
  const last = c === chunks.length - 1
  const batch = [...chunks[c], ...(last && cover ? [cover] : [])]
  if (!batch.length) continue
  if (chunks.length > 1) console.log(`\nชุดที่ ${c + 1}/${chunks.length}: ${batch.length} ช็อต`)
  const result = await runJob({
    agent: 'flow',
    kind: 'generate-images',
    payload: {
      prompt: flowPrompt(briefOf(chunks[c], last && !!cover), undefined, slug),
      styleNote: flowStyleNote(config, slug), // ย้ำลายเส้นทุกคำสั่งรอบถัดไป — กันภาพถ่ายสมจริงปนการ์ตูนกลางคลิป
      shots: batch.map(untag).map((s) => ({ filename: s.filename, shot: s.shot, prompt: s.prompt })), // คำสั่งซ้ำ/ขอช็อตที่ขาดก็ไม่มี @TAG ในคำบรรยาย
      model: 'Nano Banana 2 Lite', // ใช้ 0 credits — extension ตรวจตัวเลข credit ก่อนสั่ง agent ทุกครั้ง
      aspect, // 16:9 แนวนอน | 9:16 แนวตั้ง
      projectTitle: title, // ตั้งชื่อ project ใน Flow เป็นชื่อเรื่อง แทนชื่อวันที่ของ Flow
      attachments: c === 0 ? characterAttachments() : [], // รูปตัวละครของฉัน (ถ้ามี) — แนบกับ prompt แรกของรอบนี้ ชุดถัดไปอยู่ใน project เดิมแล้ว
      outDir: imagesDir,
      newProject: !savedProject?.url,
      projectUrl: savedProject?.url ?? null,
      agentMode: true,
      askAgentToRename: process.argv.includes('--rename'),
    },
    timeoutMs: 100 * 60_000, // เผื่อรอ Flow คิวเต็มได้ถึง 40 นาที
    onProgress: (p) => {
      if (p.stage === 'project') {
        if (p.projectUrl && p.projectUrl !== savedProject?.url) {
          savedProject = { url: p.projectUrl, at: Date.now() } // ชุดถัดไปกลับมา project นี้
          writeFileSync(projectFile, JSON.stringify(savedProject, null, 2))
          console.log(`project ใน Flow: ${p.projectUrl}`)
        }
        return
      }
      const done = doneBefore + (p.done ?? 0)
      if (p.stage === 'busy') {
        const min = Math.max(0, Math.ceil((p.retryAt - Date.now()) / 60_000))
        return process.stdout.write(`\r  Flow คิวเต็ม (high demand) — รออีก ~${min} นาทีแล้วสั่งใหม่ · ได้ ${done}/${total} ใบ   `)
      }
      if (p.stage === 'retry') {
        const f = p.failed ?? {}
        const why = [f.images && `ภาพ Failed ${f.images} ใบ`, f.agent && `Agent failed ${f.agent} ครั้ง`].filter(Boolean).join(' · ')
        return console.log(`\n  ได้ ${done}/${total} ใบ${why ? ` (${why})` : ''} — สั่งช็อตที่ขาดซ้ำ`)
      }
      process.stdout.write(`\r  ${{ generate: 'Flow สร้างภาพ', rename: 'Agent ตั้งชื่อภาพ', save: 'บันทึกภาพ' }[p.stage] ?? 'ได้ภาพ'} ${done}/${total} ใบ   `)
    },
  })
  savedFiles += result.files.length
  if (result.meta && result.meta.generated !== result.meta.expected) {
    console.warn(`\nเตือน: Flow gen มา ${result.meta.generated} ใบ แต่สั่งไป ${result.meta.expected} ช็อต`)
  }
  doneBefore += result.meta?.named ?? batch.length
}

console.log(`\nเซฟแล้ว ${savedFiles} ไฟล์`)

// กฎ "ห้ามมีกรอบ" ในคำสั่งกันได้ไม่ครบ — ภาพที่ยังมีขอบกระดาษ/เส้นกรอบรอบภาพ ตัดออกตรงนี้ (ก่อนส่งไป Kie และตัดต่อ)
if (config.images.trimFrame !== false) {
  const trimmed = await trimFrames(imagesDir)
  if (trimmed.length) console.log(`ตัดกรอบออกจากภาพ ${trimmed.length} ใบ (ต้นฉบับเก็บไว้ที่ 05_images/_original)`)
}

const { images } = collectImages(imagesDir)
const got = new Set(images.map((i) => i.name))
if (hasCover(slug)) got.add(COVER_NAME)
if (cover) console.log(hasCover(slug) ? 'ได้ภาพปกคลิปแล้ว: 05_images/cover.png' : 'ยังไม่ได้ภาพปกคลิป')
const missing = shots.filter((s) => !got.has(s.filename))
if (missing.length) {
  console.warn(`ยังขาด ${missing.length} ใบ: ${missing.slice(0, 5).map((s) => s.filename).join(', ')}`)
  console.warn('สั่งขั้นนี้ใหม่ หรือ gen เฉพาะช็อตที่ขาดใน Flow แล้วเซฟชื่อให้ตรงเอง')
} else {
  console.log(`ครบทุกช็อต · ขั้นต่อไป: node pipeline/6_render.mjs ${slug}`)
}
