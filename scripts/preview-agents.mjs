// แผงจริงกับข้อมูลจำลอง ไม่มีการอ่าน .env หรือสั่งงาน bridge
import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'
import { ROOT } from '../pipeline/lib/config.mjs'
import { elapsed, HANDOFF } from '../extension/agents.js'
import assert from 'node:assert/strict'

assert.equal(elapsed(1_000, 126_000), '2:05')
assert.equal(elapsed(200_000, 126_000), '0:00')
assert.equal(elapsed('invalid', 126_000), '')
assert.deepEqual(HANDOFF.map(s => s.id), ['chatgpt', 'voice', 'chatgpt', 'flow', 'meta', 'edit'])
console.log('ผ่าน: เวลาใช้งานและลำดับส่งต่องาน')
if (process.argv.includes('--check')) process.exit(0)

const base = resolve(ROOT, 'extension')
const version = JSON.parse(readFileSync(resolve(base, 'manifest.json'), 'utf8')).version
const fixtureSince = Date.now()
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain' }
const stub = `
const params = new URLSearchParams(location.search)
let simulateHidden = false
Object.defineProperty(document, 'hidden', { configurable: true, get: () => simulateHidden })
const storage = { get: async () => ({}), set: async () => {} }
window.chrome = {
  storage: { local: storage, session: storage },
  runtime: { getManifest: () => ({version:${JSON.stringify(version)}}), getURL: path => new URL(path, location.href).href,
    sendMessage: async () => ({ok:true,url:location.origin+'/',token:'fixture-only'}) },
  tabs: { query: async () => [], onUpdated:{addListener(){},removeListener(){}} }
}
window.agentTestStats = {requests:0,changes:0,stable:true,hiddenRequests:null}
const originalFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href)
  if (url.pathname === '/api/agents') {
    window.agentTestStats.requests++
    return originalFetch('/fixture-agents?'+params)
  }
  if (url.pathname.startsWith('/api/')) {
    // หยุดทุกอย่าง: จำค่าที่กด (?halt=on เริ่มแบบหยุดอยู่) · เครดิต: ?eleven=error = key ไม่มีสิทธิ์อ่าน
    let sent = {}
    try { sent = JSON.parse(init?.body || '{}') } catch {}
    if (url.pathname === '/api/gemini-key' && sent.key) window.fixtureWriterKey = true
    if (url.pathname === '/api/clip-settings' && sent.writer) window.fixtureWriter = sent.writer
    if (url.pathname === '/api/halt' && 'on' in sent) window.fixtureHalt = !!sent.on
    const haltOn = window.fixtureHalt ?? params.get('halt') === 'on'
    const payload = url.pathname === '/api/halt' ? {halted: haltOn, at: haltOn ? Date.now() - 600000 : null, run: null, production: false}
      : url.pathname === '/api/credits' ? {at: Date.now(), services: [
        params.get('eleven') === 'error' ? {id:'elevenlabs', label:'ElevenLabs', unit:'เครดิต', error:'key นี้ไม่มีสิทธิ์อ่านเครดิต — สร้าง key ใหม่ที่เปิด "User: Read" ด้วย', short:'key ไม่มีสิทธิ์อ่าน'}
          : {id:'elevenlabs', label:'ElevenLabs', unit:'เครดิต', used: 27450, limit: 30000, remaining: 2550, tier:'starter', resetAt: Date.now() + 26 * 86400000},
        {id:'kie', label:'Kie', unit:'เครดิต', remaining: 1240}]}
      : url.pathname === '/api/voices' ? {voices:[],selected:null,choice:null}
      : url.pathname === '/api/character' ? {images:[],description:''}
      : url.pathname === '/api/autopilot' ? (params.get('log')==='on' ? (() => {
          // ?log=on — คลิปที่ติดปัญหาพร้อม log จำลอง สำหรับดูหน้าต่าง terminal
          const t0 = Date.now() - 20 * 60_000, at = (m) => t0 + m * 60_000
          return { slug: 'demo', status: { status: 'failed', title: 'เรื่องที่ไม่ค่อยมีใครเล่าของโพโมโดโร', slug: 'demo', current: 'clips', error: 'แผนกทำแอนิเมชัน: Kie ปฏิเสธภาพเล็กเกินไป', departments: { script: { status: 'done', detail: 'ได้บท ~1.2 นาที' }, voice: { status: 'done', detail: 'ได้เสียงพากย์ + timecode' }, art: { status: 'done', detail: 'prompt ภาพครบ 21 ช็อต' }, images: { status: 'done', detail: 'ภาพ 21/21 ใบ + ปกคลิป' }, clips: { status: 'failed', detail: 'คลิปขยับ 0/9 ฉาก' }, edit: { status: 'waiting' } } }, run: null, progress: { percent: 85, departments: { clips: 0 } }, cost: { kie: { credits: 78.75, clips: 9, unknown: 0 }, usd: 0.3937, thb: 13.17, fx: { rate: 33.45, date: '2026-09-25' }, chatgpt: { calls: 6, tokens: 41250 } },
            log: [
              { at: at(0), src: 'run', text: '🎬 ทำคลิปอัตโนมัติ: เรื่องที่ไม่ค่อยมีใครเล่าของโพโมโดโร' },
              { at: at(0.1), src: 'run', text: '▶ แผนกเขียนบท' },
              { at: at(0.2), src: 'bridge', text: 'ส่งงาน prompt (a477eab4) ให้ chatgpt' },
              { at: at(1.5), src: 'bridge', text: 'เสร็จ prompt (a477eab4) · 11002 ตัวอักษร' },
              { at: at(3), src: 'run', text: '▶ แผนกวาดภาพ' },
              { at: at(4), src: 'run', text: '  ได้ 12/21 ใบ', progress: true },
              { at: at(6), src: 'bridge', text: 'งาน generate-images (0da818e3) เงียบเกินเวลา → ส่งใหม่ครั้งที่ 2' },
              { at: at(9), src: 'bridge', text: 'เสร็จ generate-images (e9830939) · 22 ไฟล์' },
              { at: at(10), src: 'run', text: '▶ แผนกทำแอนิเมชัน' },
              { at: at(14), src: 'bridge', text: 'ยกเลิก prompt (8f9c74d7): งาน prompt ไม่เสร็จภายใน 4 นาที' },
              { at: at(14.1), src: 'run', text: 'ChatGPT เลือกไม่สำเร็จ — ใช้ท่าขยับมาตรฐานแทน' },
              { at: at(15), src: 'run', text: '  ไม่สำเร็จ: Kie สร้างคลิปไม่สำเร็จ: expected the width to be at least 300px' },
              { at: at(15.2), src: 'run', text: '❌ หยุดที่แผนกทำแอนิเมชัน — ล้มเหลวติดกัน 2 ช็อต' },
            ] }
        })() : params.get('auto')==='prod'
          // ?auto=prod — ตั้งเวลาผลิตกำลังทำคลิป 5/5 อยู่ (ป้าย "คลิปนี้มาจากตั้งเวลาผลิต")
          ? { slug: 'p', status: { status: 'running', title: 'What if ม้าไม้เมืองทรอยไม่ได้ผล', slug: 'p', current: 'images', startedAt: Date.now() - 600e3, departments: { script: { status: 'done' }, voice: { status: 'done' }, art: { status: 'done' }, images: { status: 'working', detail: 'ภาพ 8/21' } } }, run: { status: 'running', step: 'autopilot', slug: 'p' }, production: { n: 5, count: 5, genre: 'ประวัติศาสตร์โลก' }, progress: { percent: 55, departments: {} } }
          : {status:null,run:null})
      : url.pathname.startsWith('/api/posting') ? {settings:{enabledAt:1,autoCheck:false,autoApprove:false,slots:['12:00','19:00'],google:{clientId:'',clientSecret:'',ready:false},driveClient:{clientId:'',clientSecret:'',ready:false},drive:{connected:false}},facebook:[{id:'a',name:'ใจใส ใจสบาย วันหยุด',pageId:'0',token:'••••ESNB'},{id:'b',name:'รู้มั้ย เป็นใคร',pageId:'0',token:'••••5t2K',slots:['09:00','21:00']}],youtube:[],queue:[{id:'q1',slug:'c1',file:'c1.mp4',title:'แมวกับปลาทู',status:'review',targets:['fb:a'],addedAt:Date.now(),post:{title:'แมวกับปลาทู',description:''},postedOn:{fb:{key:'fb:old',name:'เพจเก่า'}},history:[]},{id:'q2',slug:'c2',file:'c2.mp4',title:'หมาเฝ้าบ้าน',status:'scheduled',scheduleAt:Date.now()+3600e3,targets:['fb:b'],addedAt:Date.now(),post:{title:'หมาเฝ้าบ้าน'},history:[]}],library:[],statusLabels:{review:'รอตรวจ',scheduled:'ตั้งเวลาแล้ว',posting:'กำลังโพสต์',posted:'โพสต์แล้ว',failed:'โพสต์ไม่สำเร็จ',rejected:'ตีกลับ'},categories:[],nextSlot:null}
      : url.pathname.startsWith('/api/production') ? {settings:{count:params.get('prodstate')?5:1,start:params.get('prod')==='daily'?'daily':'now',time:'22:00',delayMin:20,delayMax:40,random:{genre:true,art:true,narration:true,language:false},languages:['th'],autoPost:'ai'},state:params.get('prodstate')==='wait' ? {active:true,made:2,failed:0,run:null,nextAt:Date.now()+(3*60+12)*60e3,history:[]}
          : params.get('prodstate')==='run' ? {active:true,made:1,failed:0,run:{startedAt:Date.now()-300e3,language:'th'},nextAt:null,history:[{ok:true,title:'คลิปก่อนหน้า',slug:'c0',startedAt:Date.now()-3600e3,endedAt:Date.now()-2100e3}]}
          : {active:false,made:0,failed:0,run:null,nextAt:null,history:[]},postTargets:0,languages:['th','zh','en']}
      : url.pathname === '/api/clip-settings' ? {writerHasKey:!!window.fixtureWriterKey,writer:window.fixtureWriter || params.get('writer') || 'chatgpt',orientation:'landscape',subtitles:'none',pause:'natural',motion:'gentle',engage:'on',aiCoverage:params.get('kie')==='on'?'20':'off',music:params.get('music')==='off'?undefined:{mode:params.get('music')==='random'?'random':'one',file:'เพลงทะเลสงบ - Ocean Calm Background.mp3',volume:'normal',maxMb:40,tracks:[{name:'เพลงทะเลสงบ - Ocean Calm Background.mp3',mb:3.4,url:'/x.mp3?v=1'},{name:'happy-ukulele.m4a',mb:2.1,url:'/y.m4a?v=1'}],options:{mode:[{id:'off',label:'ไม่มี'},{id:'one',label:'เพลงที่เลือก'},{id:'random',label:'🎲 สุ่มทีละคลิป'}],volume:[{id:'soft',label:'เบา'},{id:'normal',label:'กลาง'},{id:'loud',label:'ดัง'}]}},kieTier:'cheap',kie:{hasKey:false,label:'ถูก',name:'Seedance 1.5 Pro',credits:8.75,detail:'480p · 5 วิ'},options:{subtitles:[{id:'none',label:'ไม่ใส่'}],pause:[{id:'natural',label:'ปกติ'}],motion:[{id:'gentle',label:'ซูมช้า'}],engage:[{id:'on',label:'ชวนคุย'},{id:'off',label:'ไม่ชวน'}],aiCoverage:[{id:'off',label:'ปิด'},{id:'20',label:'20%'},{id:'60',label:'60%'},{id:'80',label:'80%'},{id:'100',label:'100%'}],kieTier:[{id:'cheap',label:'ถูก',name:'Seedance 1.5 Pro',credits:8.75,detail:'480p · 5 วิ'},{id:'mid',label:'พอใช้',name:'Hailuo 2.3',credits:30,detail:'768p · 6 วิ'},{id:'pro',label:'เก่ง',name:'Kling 2.6',credits:55,detail:'คมชัด · 5 วิ'}]}} : {}
    return new Response(JSON.stringify(payload), {headers:{'content-type':'application/json'}})
  }
  return originalFetch(input, init)
}
addEventListener('DOMContentLoaded', () => {
  const bar = document.getElementById('agentBar') ?? document.getElementById('studioHero')
  if (!bar) return
  if (bar.tagName === 'DETAILS') bar.open = params.get('fold') !== '1'
  const first = [...bar.querySelectorAll(bar.id === 'studioHero' ? '.heroCrew .sea-portrait' : '.sea-portrait')]
  window.agentTestStats.nodes = first.length
  let key = ''
  const observer = new MutationObserver(() => {
    const stats = window.agentTestStats
    stats.stable &&= first.every(n => n.isConnected)
    const rows = [...bar.querySelectorAll('.agent, .heroCrew button')]
    const newKey = rows.map(e => e.dataset.state).join(',')
    if (newKey !== key) {stats.changes++; key = newKey}
  })
  observer.observe(bar, {subtree:true,childList:true,attributes:true})
  // ปุ่มทดสอบใช้ได้เฉพาะหน้า preview
  const controls = document.createElement('div')
  controls.innerHTML = '<button id="testHidden">จำลองซ่อนแผง</button><button id="testVisible">จำลองเปิดแผง</button><button id="testNext">ทดสอบส่งต่อขั้นถัดไป</button>'
  controls.style.cssText = 'margin:12px;font-size:12px;display:flex;flex-wrap:wrap;gap:6px'
  document.body.append(controls)
  const output = document.createElement('output')
  output.id = 'agentTestReport'
  output.style.cssText = 'flex-basis:100%;min-width:0;max-width:100%;overflow-wrap:anywhere'
  controls.append(output)
  const report = () => { output.textContent = JSON.stringify(window.agentTestStats) }
  setInterval(report, 1000)
  report()
  document.getElementById('testHidden').onclick = () => {
    simulateHidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    const before = window.agentTestStats.requests
    setTimeout(() => { window.agentTestStats.hiddenRequests = window.agentTestStats.requests - before }, 6500)
  }
  document.getElementById('testVisible').onclick = () => {
    simulateHidden = false
    document.dispatchEvent(new Event('visibilitychange'))
  }
  document.getElementById('testNext').onclick = () => {
    const stages = ['script','voice','art','images','clips','edit']
    params.set('auto', stages[(stages.indexOf(params.get('auto'))+1)%stages.length])
    document.dispatchEvent(new Event('visibilitychange'))
  }
})
`

createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:18768')
  const reply = (type, value) => { res.writeHead(200, {'content-type':type,'cache-control':'no-store'}); res.end(value) }
  if (url.pathname === '/fixture-stub.js') return reply('text/javascript', stub)
  if (url.pathname === '/fixture-agents') {
    const mode = url.searchParams.get('case') ?? 'mixed'
    const ids = ['chatgpt', 'flow', 'meta', 'voice', 'edit']
    const names = ['ChatGPT','Google Flow','Kie API','เสียงพากย์','ตัดต่อ']
    const work = ['เขียนบทเรื่องความกลัวให้เล่าเข้าใจง่าย','วาดภาพช็อตที่ 12 จาก 24','ขยับภาพฉากสำคัญด้วย Kie','สร้างเสียงพากย์ภาษาไทย','ตัดต่อภาพและเสียงเป็นวิดีโอ']
    const states = ['working','waiting','working','idle','offline']
    const auto = url.searchParams.get('auto')
    const failed = mode === 'failed'
    const autoState = failed ? 'failed' : mode === 'done' ? 'done' : 'running'
    return reply('application/json', JSON.stringify({
      agents: ids.map((id,i) => ({id,name:names[i],state:mode === 'mixed' ? states[i] : ['working','waiting','idle','offline'].includes(mode) ? mode : 'idle',
        doing:mode === 'mixed' ? [work[0],'รอบทและคำกำกับภาพ',work[2],'พร้อมรับงาน','ส่วนขยายยังไม่ได้ต่อ'][i] : work[i],since:fixtureSince-((i+1)*63_000),queued:mode==='waiting'?2:0,attempt:1})),
      autopilot: auto ? {title:'ทำไมเราถึงกลัวความมืด',current:auto,status:autoState,startedAt:Date.now()-300_000,
        departments:failed ? {[auto]:{status:'failed',detail:'ทดสอบงานไม่สำเร็จ'}} : null} : null, at:Date.now()
    }))
  }
  const file = resolve(base, '.' + (url.pathname === '/' ? '/sidepanel.html' : url.pathname.replaceAll('%20', ' ')))
  if (!file.startsWith(base + sep) || !types[extname(file)] || !existsSync(file)) {res.writeHead(404);return res.end()}
  let content = readFileSync(file)
  if (extname(file) === '.html') {
    content = content.toString().replace('<title>Cartoon Auto</title>', '<title>ตัวอย่างสถานะแผนก AI</title><script src="/fixture-stub.js"></script>')
    // ใช้กฎธีมจริง โดยบังคับเงื่อนไขในหน้า fixture เท่านั้น
    content = content.replace('@media (prefers-color-scheme: dark)', url.searchParams.get('theme') === 'light' ? '@media not all' : '@media all')
  }
  if (extname(file) === '.css' && req.headers.referer) {
    const params = new URL(req.headers.referer).searchParams
    content = content.toString().replaceAll('@media (prefers-color-scheme: dark)', params.get('theme') === 'light' ? '@media not all' : '@media all')
    if (params.get('motion') === 'reduce') content = content.toString().replaceAll('@media (prefers-reduced-motion: reduce)', '@media all')
  }
  reply(types[extname(file)], content)
}).listen(18768, '127.0.0.1', () => console.log('ตัวอย่างข้อมูลจำลอง: http://127.0.0.1:18768/?case=mixed&auto=art&theme=light'))
