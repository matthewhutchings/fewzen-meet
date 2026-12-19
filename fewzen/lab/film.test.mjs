import test from 'node:test'
import assert from 'node:assert/strict'
import {serviceLibrary,mcp} from '../sync.mjs'
import {catalogue,scriptFor,draftScript,filmSettings} from './film.mjs'

const raw={version:3,private:'hidden',services:[
  {id:'fz-01',title:'Review',outcome:'Map a process.',feePence:874012,requires:'hidden'},
  {id:'fz-05',title:'Workflow automation',outcome:'Automate a repeat task.'}
]}
const draft={title:'Test',lines:Array.from({length:6},(_,i)=>({
  line:i===0?'Where do your notes end up?':'We can help you map the process.',
  cue:i===0?'question':'explain',services:i===0?[]:['fz-01']
}))}

test('film transport reads only guide and services, without changing the meeting scope',async()=>{
  const calls=[]
  async function mock(url,opts){
    assert.equal(opts.redirect,'error')
    const {method,params,id}=JSON.parse(opts.body)
    calls.push(params.name??method)
    return Response.json({id,result:{protocolVersion:'2025-06-18',structuredContent:raw}})
  }
  assert.deepEqual(await serviceLibrary('key',mock),raw)
  await assert.rejects(mcp('key',mock).call('get_service_library'),/Denied/)
  assert.deepEqual(calls,['initialize','get_workspace_guide','get_service_library'])
})

test('private fields stay out of drafting and only cited services are retained',async()=>{
  const result=await draftScript(raw,'Talk about reviews',async(url,opts)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/chat')
    assert.equal(opts.redirect,'error')
    assert.doesNotMatch(opts.body,/hidden|874012/)
    assert.equal(JSON.parse(opts.body).tools,undefined)
    return Response.json({message:{content:JSON.stringify(draft)}})
  })
  assert.equal(result.source.version,3)
  assert.deepEqual(result.source.services,[{id:'fz-01',title:'Review',outcome:'Map a process.'}])
  assert.equal(result.lines[0].cue,'question')
  assert.equal(result.lines.at(-1).pause,700)
})

test('reject invalid, invented and duplicate sources and speech with directions',()=>{
  const src=catalogue(raw)
  assert.throws(()=>catalogue({...raw,services:[...raw.services,raw.services[0]]}))
  for(const change of [{services:['fz-99']},{cue:'bad'},{line:'[invite] Hello.'},{line:'Email me@example.com'}]){
    const s=structuredClone(draft)
    Object.assign(s.lines[1],change)
    assert.throws(()=>scriptFor(s,src))
  }
  assert.throws(()=>scriptFor({...draft,lines:draft.lines.map(l=>({...l,services:[]}))},src))
})

test('saved film choices survive a render, flags override just one run',()=>{
  const local={voice:'matthew',mouth:'restrained',portrait:'business',engine:'detail'}
  const fresh=scriptFor(draft,catalogue(raw))
  const chosen=filmSettings(fresh,{},local)
  assert.equal(chosen.voice,'matthew')
  assert.equal(chosen.mouth,'restrained')
  assert.equal(chosen.engine,'detail')
  const studio=filmSettings(chosen,{portrait:'studio'},local)
  assert.equal(filmSettings(studio,{},local).portrait,'studio')
  assert.equal(filmSettings(studio,{mouth:'stable'},local).mouth,'stable')
  assert.equal(studio.mouth,'restrained')
  assert.equal(chosen.portrait,'business')
  assert.equal(filmSettings({...fresh,voice:'fable'},{},local).voice,'fable')
  assert.equal(filmSettings(fresh).voice,'fable')
  assert.equal(filmSettings(fresh).mouth,'restrained')
  assert.deepEqual(fresh.lines,studio.lines)
})

test('film configuration rejects unknown models and unsafe output names',()=>{
  for(const key of ['mouth','portrait','engine','voice']){
    const invalid={[key]:'../invalid'}
    assert.throws(()=>filmSettings(invalid))
    assert.throws(()=>filmSettings({},invalid))
    assert.throws(()=>filmSettings({}, {},invalid))
  }
})

test('film drafts keep emotion changes separate from spoken lines',()=>{
  const copy=structuredClone(draft)
  copy.lines[0].emotion='curiosity'
  copy.lines[2].emotion='neutral'
  const {lines}=scriptFor(copy,catalogue(raw))
  assert.equal(lines[0].emotion,'curiosity')
  assert.equal(lines[0].line,draft.lines[0].line)
  assert.equal(lines[1].emotion,undefined)
  assert.equal(lines[2].emotion,'neutral')
  copy.lines[1].emotion='unknown'
  assert.throws(()=>scriptFor(copy,catalogue(raw)),/emotion/)
})
