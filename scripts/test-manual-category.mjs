import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createAiInstructions, applyAiInstructions } from '../extension/ai-instructions.js'
import { bindGenreSelectors, bindCustomGenre } from '../extension/custom-category.js'
const notes = 'หมวดวิทยาศาสตร์สัตว์เลี้ยง เล่าเรื่องแมวเข้าใจง่าย'
function element() { const events = {}; return { value: '', disabled: false, readOnly: false, addEventListener: (key, fn) => { (events[key] ??= []).push(fn) }, fire: key => Promise.all((events[key] ?? []).map(fn => fn())) } }
function view() { const input=element(), saveButton=element(), clearButton=element(), statuses=[]; return { input, saveButton, clearButton, statuses, onStatus: (...args) => statuses.push(args) } }
function notesPanel({ read, write } = {}) {
  const auto=view(), manual=view(), writes=[], cached=[]
  const control=createAiInstructions({ ...auto, mirrors: [manual], read: read ?? (async () => ({text: 'เดิม'})), write: write ?? (async text => { writes.push(text); return {text} }), cache: value => cached.push(value) })
  return { auto, manual, writes, cached, ...control, type(target, text) { target.input.value=text; target.input.fire('input') } }
}
test('manual and automatic notes load, edit, save and clear as one shared draft', async () => {
  const p=notesPanel(); await p.load(); assert.equal(p.auto.input.value,'เดิม'); assert.equal(p.manual.input.value,'เดิม')
  p.type(p.manual,notes); assert.equal(p.auto.input.value,notes); assert.equal(p.cached.at(-1).text,notes)
  p.manual.saveButton.fire('click'); await p.flush(); assert.deepEqual(p.writes,[notes]); assert.deepEqual(p.manual.statuses.at(-1),p.auto.statuses.at(-1))
  p.type(p.auto,'อีกแนว'); assert.equal(p.manual.input.value,'อีกแนว')
  p.manual.clearButton.fire('click'); await p.flush(); assert.equal(p.auto.input.value,''); assert.equal(p.manual.input.value,''); assert.deepEqual(p.writes,[notes,''])
})
test('manual edits survive an in-flight server load and are used for generation', async () => {
  let finish; const wait=new Promise(resolve => {finish=resolve}), p=notesPanel({read:()=>wait})
  const loading=p.load({text:'ร่างเก่า',pending:true}); assert.equal(p.manual.input.value,'ร่างเก่า')
  p.type(p.manual,notes); finish({text:'เซิร์ฟเวอร์เก่า'}); await loading
  assert.equal(p.text(),notes); assert.equal(p.auto.input.value,notes)
  assert.ok(applyAiInstructions('คิดหัวข้อ',await p.flush()).includes(notes)); assert.deepEqual(p.writes,[notes])
})
test('a failed manual save preserves both drafts and permits retry', async () => {
  let fail=true; const p=notesPanel({write:async text=>{if(fail)throw Error('offline');return {text}}})
  await p.load(); p.type(p.manual,notes); await assert.rejects(p.flush(),/offline/)
  assert.equal(p.manual.input.value,notes); assert.equal(p.auto.input.value,notes); assert.equal(p.manual.input.readOnly,false)
  assert.match(p.manual.statuses.at(-1)[0],/บันทึกไม่สำเร็จ/); fail=false; assert.equal(await p.flush(),notes)
})
test('saving either view locks both and concurrent save only writes once', async () => {
  let finish,calls=0;const wait=new Promise(resolve=>{finish=resolve}),p=notesPanel({write:async text=>{calls++;await wait;return {text}}})
  await p.load();p.type(p.manual,notes);p.manual.saveButton.fire('click');const saved=p.flush();await Promise.resolve()
  for(const v of [p.auto,p.manual]){assert.equal(v.input.readOnly,true);assert.equal(v.saveButton.disabled,true);assert.equal(v.clearButton.disabled,true)}
  finish();await saved;assert.equal(calls,1);assert.equal(p.manual.input.readOnly,false)
})
function select() {
  const input=element();input.options=[];input.append=option=>input.options.push(option);return input
}
function option(value){return {value,textContent:value,cloneNode:()=>option(value)}}
test('category can be selected from manual and both controls persist the same value',async()=>{
  const source=select(),manual=select(),changes=[];source.options=['mix','ธรรมะ','custom'].map(option)
  const controls=bindGenreSelectors({source,manual,onChange:async value=>changes.push(value),onRender:()=>{}})
  assert.deepEqual(manual.options.map(o=>o.value),['mix','ธรรมะ','custom'])
  controls.render('mix',false);manual.value='custom';await manual.fire('change');assert.equal(source.value,'custom');assert.deepEqual(changes,['custom'])
  source.value='ธรรมะ';await source.fire('change');assert.equal(manual.value,'ธรรมะ');assert.deepEqual(changes,['custom','ธรรมะ'])
  controls.render('custom',true);assert.equal(source.disabled,true);assert.equal(manual.disabled,true)
})
test('choosing custom in manual focuses its own notes without jumping to automatic',async()=>{
  const source=select(),manual=select();source.options=['mix','custom'].map(option);let autoFocus=0,manualFocus=0
  const auto=bindCustomGenre({select:source,hint:{},input:{focus:()=>autoFocus++},box:{scrollIntoView:()=>{}},notesHint:{},notesLabel:{}})
  const local=bindCustomGenre({select:manual,hint:{},input:{focus:()=>manualFocus++},box:{scrollIntoView:()=>{}},notesHint:{},notesLabel:{}})
  const controls=bindGenreSelectors({source,manual,onChange:async()=>{},onRender:()=>{auto.render();local.render()}})
  controls.render('mix',false);manual.value='custom';await manual.fire('change')
  assert.equal(manualFocus,1);assert.equal(autoFocus,0);assert.equal(source.value,'custom')
  source.value='custom';await source.fire('change');assert.equal(autoFocus,1)
})
test('manual category and instructions are inside the manual topic section before its start button',()=>{
  const html=readFileSync(new URL('../extension/sidepanel.html',import.meta.url),'utf8'),start=html.indexOf('id="topicSection"'),end=html.indexOf('</section>',start),section=html.slice(start,end)
  assert.ok(section.includes('id="manualTopicGenre"'));assert.ok(section.includes('id="manualAiInstructions"'))
  assert.ok(section.indexOf('id="manualAiInstructions"')<section.indexOf('id="askTopics"'))
  const js=readFileSync(new URL('../extension/sidepanel.js',import.meta.url),'utf8')
  assert.match(js,/mirrors: \[\{ input: \$\('manualAiInstructions'\)/);assert.match(js,/genreSelectors.render\(/)
})
