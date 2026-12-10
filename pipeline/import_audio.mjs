#!/usr/bin/env node
/**
 * นำเข้าเสียงพากย์ที่ทำจากที่อื่น (ElevenLabs, อัดเอง ฯลฯ) — แทนขั้นที่ 2 (TTS)
 *
 *   node pipeline/import_audio.mjs <slug> <ไฟล์เสียง> [--language th]
 *
 * 1. แปลงเป็น 02_audio/voiceover.wav (24kHz mono) ให้ขั้นตัดต่อใช้ไฟล์เดียวกับเสียงที่ระบบสร้างเอง
 * 2. ถอดเสียงด้วย Whisper ในเครื่อง → ประโยคพร้อมเวลา (แบบ SayToWords)
 * 3. เขียน 02_audio/asr_timeline.json — ขั้นที่ 3 จะใช้เวลาจริงจากไฟล์นี้แทนการวัดความยาวไฟล์ TTS
 * 4. ยังไม่มีบทของ project นี้ → สร้างบทจากข้อความที่ถอดได้
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { loadConfig, projectDir, ROOT, ttsPython } from './lib/config.mjs'
import { run, probeDuration } from './lib/ffmpeg.mjs'
import { hhmmss } from './lib/timecode.mjs'
import { writeAsrTimeline } from './lib/asr.mjs'
import { edgePython } from './lib/cloud_tts.mjs'

const [slug, source, ...rest] = process.argv.slice(2)
if (!slug || !source) {
  console.error('ใช้: node pipeline/import_audio.mjs <slug> <ไฟล์เสียง> [--language th]')
  process.exit(1)
}
if (!existsSync(source)) {
  console.error(`ไม่พบไฟล์เสียง: ${source}`)
  process.exit(1)
}
const langArg = rest.indexOf('--language')
const language = langArg >= 0 ? rest[langArg + 1] : 'th'
const config = loadConfig()

const audioDir = projectDir(slug, 'audio')
const voiceover = join(audioDir, 'voiceover.wav')
console.log('แปลงไฟล์เสียงเป็น voiceover.wav (24kHz mono)…')
await run('ffmpeg', ['-y', '-v', 'error', '-i', source, '-ar', String(config.tts.sampleRate ?? 24000), '-ac', '1', voiceover])
const duration = await probeDuration(voiceover)
console.log(`ความยาว ${hhmmss(duration)}`)

const env = { ...process.env, KMP_DUPLICATE_LIB_OK: 'TRUE', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }
delete env.PYTHONHOME
delete env.PYTHONPATH

// ถอดเสียงต้องใช้ faster-whisper — เครื่องลูกค้ามีแค่ Python + edge-tts ใน runtime/python (ไม่มีระบบเสียงเต็ม tts/.venv)
// เจอจริง ธ.ค. 2026: ลูกค้านำเข้าเสียง 1.5 นาทีไม่ได้ เพราะ error บอกให้รัน setup-tts.ps1 ซึ่งลูกค้าทำเองไม่ได้
// → ลง faster-whisper ลง Python ตัวเดียวกับเสียง Edge ให้เองครั้งแรก (~150 MB ไม่ต้องใช้การ์ดจอ)
const hasWhisper = (py) => existsSync(py) && spawnSync(py, ['-c', 'import faster_whisper'], { env, windowsHide: true, timeout: 120_000 }).status === 0
let python = [ttsPython(config), edgePython()].find(hasWhisper)
if (!python) {
  python = edgePython()
  if (!existsSync(python)) {
    console.error('ไม่พบ Python ของโปรแกรม — ดับเบิลคลิก "ติดตั้งครั้งแรก" อีกครั้งโดยต่ออินเทอร์เน็ต แล้วนำเข้าเสียงใหม่')
    process.exit(1)
  }
  console.log('ครั้งแรก: กำลังติดตั้งตัวถอดเสียง Whisper (~150 MB อาจใช้ 2–10 นาที)…')
  const pip = await new Promise((resolve) => {
    const args = ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', '--no-warn-script-location', 'faster-whisper==1.2.1']
    const proc = spawn(python, args, { cwd: ROOT, env, windowsHide: true })
    let stderr = ''
    proc.stderr.on('data', (d) => (stderr = (stderr + d).slice(-2000)))
    proc.on('error', (err) => resolve({ code: 1, stderr: err.message }))
    proc.on('close', (code) => resolve({ code, stderr }))
  })
  if (pip.code !== 0 || !hasWhisper(python)) {
    const why = pip.stderr.trim().split(/\r?\n/).filter(Boolean).pop() ?? ''
    console.error(`ติดตั้งตัวถอดเสียง Whisper ไม่สำเร็จ${why ? ` (${why})` : ''} — ตรวจอินเทอร์เน็ต ปิด VPN/โปรแกรมกันไวรัสที่บล็อกการดาวน์โหลด แล้วนำเข้าเสียงอีกครั้ง`)
    process.exit(1)
  }
  console.log('ติดตั้งตัวถอดเสียงเสร็จแล้ว')
}

const transcript = join(audioDir, 'transcript.json')
const code = await new Promise((resolve) => {
  const proc = spawn(python, [join(ROOT, 'tts/asr/transcribe.py'), voiceover, transcript, '--language', language], { cwd: ROOT, env, windowsHide: true })
  createInterface({ input: proc.stdout }).on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.event === 'loading') console.log(`กำลังโหลด ${msg.engine}…`)
    if (msg.event === 'loaded') console.log(`โหลดเสร็จใน ${msg.seconds} วิ — เริ่มถอดเสียง`)
    if (msg.event === 'warning') console.log(msg.message)
    if (msg.event === 'progress') process.stdout.write(`\r  ถอดเสียงแล้ว ${hhmmss(msg.seconds)} / ${hhmmss(msg.total)}`)
    if (msg.event === 'error') console.error(`\nถอดเสียงไม่สำเร็จ: ${msg.message}`)
    if (msg.event === 'done') console.log(`\nได้ ${msg.segments} ประโยค ใน ${msg.seconds} วิ`)
  })
  let stderr = ''
  proc.stderr.on('data', (d) => (stderr = (stderr + d).slice(-3000)))
  proc.on('close', (c) => {
    if (c !== 0 && stderr) console.error(stderr)
    resolve(c)
  })
})
if (code !== 0) process.exit(code || 1)

const { segments } = JSON.parse(readFileSync(transcript, 'utf8'))
const timeline = writeAsrTimeline(slug, segments, { duration, language })

// project ที่ยังไม่มีบท (นำเข้าเสียงอย่างเดียว) → ใช้ข้อความที่ถอดได้เป็นบท
const scriptDir = projectDir(slug, 'script')
if (!readdirSync(scriptDir).some((f) => /^script_.*\.txt$/.test(f))) {
  const text = timeline.entries.map((e) => e.text + (e.isParagraphEnd ? '\n' : '')).join('\n').trim() + '\n'
  writeFileSync(join(scriptDir, `script_${slug}.txt`), text, 'utf8')
  const metaFile = join(scriptDir, 'meta.json')
  const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : {}
  writeFileSync(metaFile, JSON.stringify({ ...meta, slug, language, source: 'imported-audio' }, null, 2))
  console.log('สร้างบทจากข้อความที่ถอดได้แล้ว')
}

console.log(`เขียนแล้ว: voiceover.wav · transcript.json · asr_timeline.json (${timeline.entries.length} ประโยค)`)

// ทำ Timecode ต่อทันที → ได้ subtitle.srt / segments.txt ให้ดาวน์โหลดตั้งแต่ขั้นนี้
{
  const { execFileSync } = await import('node:child_process')
  try {
    const out = execFileSync(process.execPath, [join(ROOT, 'pipeline', '3_timecode.mjs'), slug], { cwd: ROOT, encoding: 'utf8' })
    console.log(out.trim().split(/\r?\n/).slice(0, -1).join('\n')) // ตัดบรรทัด "ขั้นต่อไป: ..." ของสคริปต์ออก
  } catch (err) {
    console.warn(`ทำ Timecode ไม่สำเร็จ: ${String(err.stderr || err.message).trim()}`)
  }
}
console.log('ตรวจแก้ข้อความที่ถอดผิดได้ในแผงข้าง แล้วไปทำ prompt ภาพต่อ')
