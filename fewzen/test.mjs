import test from 'node:test'
import assert from 'node:assert/strict'
import {mcp,flush,ingest,session} from './sync.mjs'
import {wake,reply} from './brain.mjs'
const sample={event:'user.message',speaker:'Alex',text:'Können Sie helfen?',timestamp:'2026-12-18T12:34:56Z'}
const start=()=>{const s=session('demo',4);ingest(s,sample);return s}
test('addressed questions use local inference only',async()=>{
 assert.ok(wake.test('Fewzen, hello'))
 assert.ok(wake.test('Fusing, what is 2 plus 2?'))
 assert.ok(wake.test('Matthew Hutchings Fuse and what is 2 + 2?'))
 assert.ok(!wake.test('Check the fuse and wiring.'))
 assert.ok(wake.test('Hey Fusen, can you hear me?'))
 assert.ok(wake.test('Fusing what have we discussed?'))
 assert.ok(!wake.test('We are fusing two components.'))
 assert.ok(!wake.test('Fusing two components is difficult.'))
 assert.ok(!wake.test('Just checking the numbers'))
 const answer=await reply('hello',[],async(url,opts)=>{
   assert.equal(url,'http://127.0.0.1:11434/api/chat')
   assert.equal(JSON.parse(opts.body).model,'qwen3:8b')
   return Response.json({message:{content:'Hi!'}})
 })
 assert.equal(answer,'Hi!')
})
test('MCP handshake, allowlist, scoped write and transcript replay',async()=>{
 const calls=[]
 const api=mcp('test',async(url,opts)=>{
   const {id,method,params}=JSON.parse(opts.body)
   calls.push({method,params})
   return Response.json({jsonrpc:'2.0',id,result:{protocolVersion:'2025-06-18',structuredContent:{version:5}}})
 })
 await api.start()
 await assert.rejects(api.call('publish_meeting'))
 const s=start()
 assert.equal(ingest(s,sample),false)
 assert.equal(ingest(s,{event:'agent.request',text:'delete'}),false)
 ingest(s,{event:'voice.text',text:'Ja!'})
 await flush(s,api,()=>{})
 await flush(s,api,()=>{})
 assert.equal(calls.length,3)
 const {name,arguments:a}=calls.at(-1).params
 assert.equal(name,'save_meeting')
 assert.equal(a.workspaceId,'demo')
 assert.match(a.data.transcript,/Alex: Können Sie helfen\?\n.*Fewzen AI: Ja!/)
})
test('uncertain write reuses request and preserves newer speech',async()=>{
 const s=start(),writes=[]
 const api={call:async(_,a)=>{writes.push(a);if(writes.length===1)throw Error('offline');return {version:a.expectedVersion+1}}}
 await assert.rejects(flush(s,api,()=>{}))
 ingest(s,{...sample,text:'next'})
 await flush(s,api,()=>{})
 assert.deepEqual(writes[0],writes[1])
 assert.equal(writes[2].expectedVersion,5)
 assert.match(writes[2].data.transcript,/next$/)
})
test('rebase workspace changes but never overwrite an edited draft',async()=>{
 const s=start()
 const api={call:async(name,a)=>{
  if(name==='get_workspace')return {version:8,snapshot:{meetings:s.previous?[{...s.previous,title:'Edited'}]:[]}}
  if(a.expectedVersion!==8)throw Error('conflict')
  return {version:9}
 }}
 await flush(s,api,()=>{})
 assert.equal(s.version,9)
 s.ended=true
 await assert.rejects(flush(s,api,()=>{}),/overwrite blocked/)
})
test('empty calls stay private and oversize transcripts fail explicitly',async()=>{
 const s=session('demo',1)
 await flush(s,{},()=>{})
 ingest(s,{...sample,text:'x'.repeat(100001)})
 await assert.rejects(flush(s,{},()=>{}),/limit/)
})
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
test('orb has distinct listening, thinking and speech states',()=>{
 const labels=[]
 const ctx=new Proxy({fillText:s=>labels.push(s),createRadialGradient:()=>({addColorStop(){}})},{get:(o,k)=>o[k]||(()=>{})})
 const box=vm.createContext({ctx})
 vm.runInContext(readFileSync('fewzen/room/orb.js','utf8'),box)
 for(const [level,status] of [[0,''],[0,'thinking'],[.5,'']])box.fewzenFrame(ctx,1280,720,1,level,status)
 assert.deepEqual(labels.filter(s=>s!=='Fewzen AI').map(s=>s.split(' ')[0]),['Listening','Thinking','Speaking'])
})

import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('listen-only creates a private draft on admission, ignores speech commands and syncs one record',async t=>{
 const root=mkdtempSync(join(tmpdir(),'fewzen-listen-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 writeFileSync(join(root,'docker'),`#!/usr/bin/env node
 if(process.env.FEWZEN_MCP_KEY||!process.argv.includes('--listen-only'))process.exit(4)
 const emit=(event,extra={})=>console.log(JSON.stringify({event,...extra}))
 require('node:readline').createInterface({input:process.stdin}).on('line',s=>{
   if(JSON.parse(s).type==='leave')process.exit(0)
   process.exit(5)
 })
 emit('ready')
 emit('user.message',{text:'summarize_auto_2 Summarize captions close Close',speaker:'Meet captions',start:0})
 emit('user.message',{text:'Fewzen, what is next?',speaker:'Meeting',start:1})
 `,{mode:0o700})
 const shim=join(root,'mock.mjs')
 writeFileSync(shim,`import {appendFileSync} from 'node:fs'
 import {registerHooks} from 'node:module'
 registerHooks({load(url,ctx,next){
   if(url.endsWith('/fewzen/bridge.mjs'))return {format:'module',shortCircuit:true,source:'export async function checkChromePort(){}; export function bridge(){throw Error("Unexpected join")}'}
   return next(url,ctx)
 }})
 let version=4
 globalThis.fetch=async(url,opts)=>{
   const {id,params:p}=JSON.parse(opts.body)
   let data={workspaces:[{role:'staff',company:'Demo',id:'w',name:'Demo project'}],version}
   if(p.name==='save_meeting'){
     if(p.arguments.expectedVersion!==version||p.arguments.workspaceId!=='w')throw Error('Wrong destination')
     appendFileSync(process.env.HOME+'/events',JSON.stringify(p.arguments.data)+'\\n')
     data={version:++version}
   }
   return Response.json({id,result:{protocolVersion:'2025-06-18',structuredContent:data}})
 }`)
 const child=spawn(process.execPath,['--import',shim,'fewzen/local.mjs','--chrome','--listen-only'],{
  env:{HOME:root,PATH:root+':'+process.env.PATH,FEWZEN_MCP_KEY:'fake',FEWZEN_CAMERA:'orb',
   FEWZEN_MEET_WORKSPACE:'Demo',FEWZEN_MEET_TITLE:'Demo call',FEWZEN_MEET_URL:'meet.google.com/abc-defg-hij'},
  timeout:14000,killSignal:'SIGKILL'})
 let log=''
 child.stdout.on('data',b=>{
  log+=b
  if(b.includes('Private draft:'))child.stdin.write('speech on\nsay test\n')
  if(b.includes('Fewzen saved'))child.stdin.write('leave\n')
 })
 child.stderr.on('data',b=>log+=b)
 const [code]=await once(child,'close')
 assert.equal(code,0,log)
 const [initial,live,final]=readFileSync(join(root,'events'),'utf8').trim().split('\n').map(JSON.parse)
 assert.equal(initial.title,'Demo call')
 assert.equal(initial.transcript,undefined)
 assert.equal(live.transcript,'[+1.000s] Meeting: Fewzen, what is next?')
 assert.equal(initial.id,live.id)
 assert.equal(live.id,final.id)
 assert.match(final.summary,/Session closed/)
})

test('simulated meeting joins silently, answers a question, saves live and closes',async t=>{
 const root=mkdtempSync(join(tmpdir(),'fewzen-demo-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 writeFileSync(join(root,'docker'),`#!/usr/bin/env node
 if(process.env.FEWZEN_MCP_KEY)process.exit(4)
 const emit=(event,extra={})=>console.log(JSON.stringify({event,...extra}))
 let n=0
 require('node:readline').createInterface({input:process.stdin}).on('line',s=>{
  if(s.startsWith('https://meet.google.com/')){
   emit('ready')
   setTimeout(()=>emit('user.message',{text:'Fewzen, what is next?',start:n++}),150)
   return
  }
  const cmd=JSON.parse(s)
  if(cmd.type==='leave')process.exit(0)
  if(cmd.type==='say'){
   emit('voice.text',{start:n++,text:cmd.text})
   emit('spoken')

  }
 })`,{mode:0o700})
 const shim=join(root,'mock.mjs')
 writeFileSync(shim,`import {appendFileSync} from 'node:fs'
 let v=1
 globalThis.fetch=async(url,opts)=>{
  if(url.endsWith('/tags'))return Response.json({models:[{name:'qwen3:8b'}]})
  if(url.endsWith('/chat'))return Response.json({message:{content:'Check delivery.'}})
  const {id,params:p}=JSON.parse(opts.body)
  let data={workspaces:[{role:'staff',name:'demo',id:'w',version:v}]}
  if(p.name==='save_meeting'){
   if(p.arguments.expectedVersion!==v)throw Error('Incorrect version')
   appendFileSync(process.env.HOME+'/events',JSON.stringify(p.arguments.data)+'\\n')
   data={version:++v}
  }
  return Response.json({id,result:{protocolVersion:'2025-06-18',structuredContent:data}})
 }`)
 const child=spawn(process.execPath,['--import',shim,'fewzen/local.mjs'],{
  env:{HOME:root,PATH:root+':'+process.env.PATH,FEWZEN_MCP_KEY:'fake'},timeout:14000,killSignal:'SIGKILL'})
 let log=''
 child.stdout.on('data',b=>{
  log+=b
  if(b.includes('workspace number:'))child.stdin.write('1\n')
  if(b.includes('Meet link:'))child.stdin.write('https://meet.google.com/abc-defg-hij\n')
  if(b.includes('Fewzen saved'))child.stdin.write('leave\n')
 })
 child.stderr.on('data',b=>log+=b)
 const [code]=await once(child,'close')
 assert.equal(code,0,log)
 assert.doesNotMatch(log,/Type JOIN/i)
 const [live,final]=readFileSync(join(root,'events'),'utf8').trim().split('\n').map(JSON.parse)
 assert.equal(live.transcript.split('\n').length,2)
 assert.match(live.transcript.split('\n')[0],/Fewzen, what is next/)
 assert.match(live.transcript.split('\n')[1],/Fewzen AI: Check delivery/)
 assert.match(final.summary,/Session closed/)
 assert.equal(live.id,final.id)
})

import {profileDirectory} from './chrome.mjs'
test('Chrome uses only an unambiguous fewzen.com profile',()=>{
  assert.equal(profileDirectory({Default:{name:'Personal'},'Profile 2':{name:'fewzen.com'}}),'Profile 2')
  assert.throws(()=>profileDirectory({Default:{name:'Personal'}}))
  assert.throws(()=>profileDirectory({Default:{name:'fewzen.com'},'Profile 3':{name:'fewzen.com'}}))
})

test('Meet caption controls alone never trigger a transcript or nod',()=>{
  const events=[]
  let text='summarize_auto_2\nSummarize captions\nclose\nClose'
  const context=vm.createContext({document:{querySelector:()=>({innerText:text})}})
  vm.runInContext(readFileSync('fewzen/extension/captions.js','utf8'),context)
  const captions=context.fewzenCaptions((type,s)=>{if(type==='caption')events.push(s)},()=>null)
  captions.poll(100,false)
  captions.poll(1100,false)
  assert.deepEqual(events,[])
  text+='\nSpeaker\nGood morning.'
  captions.poll(1300,false)
  captions.poll(2300,false)
  assert.deepEqual(events,['Speaker Good morning.'])
})

test('silent audio uses stable captions once and ignores bot speech',()=>{
  const events=[]
  let text='Matthew Hutchings\nFuse and what is 2 + 2?'
  const context=vm.createContext({document:{querySelector:()=>({innerText:text})}})
  vm.runInContext(readFileSync('fewzen/extension/captions.js','utf8'),context)
  const captions=context.fewzenCaptions((type,s)=>{if(type==='caption')events.push(s)},()=>null)
  captions.poll(100,false)
  captions.poll(1100,false)
  captions.poll(2200,false)
  assert.equal(events.length,1)
  assert.ok(wake.test(events[0]))
  text+='\nFewzen AI: The answer is four.'
  captions.poll(2300,true)
  captions.poll(3300,false)
  captions.poll(4500,false)
  assert.equal(events.length,1)
})

function captionHarness(){
 const s=session('demo',4)
 let text='',index=0
 const ctx=vm.createContext({document:{querySelectorAll:()=>[{innerText:''},{innerText:text}]}})
 vm.runInContext(readFileSync('fewzen/extension/captions.js','utf8'),ctx)
 const captions=ctx.fewzenCaptions((kind,payload)=>{
  if(kind==='diagnostic')return
  const {before,after}=kind==='captionEdit'?payload:{after:payload}
  assert.ok(after.length<=1500)
  ingest(s,{event:'user.message',speaker:'Meet captions',timestamp:'+'+(++index)+'s',text:after,replace:before})
 },()=>null)
 return {s,poll(value,now,ignore=false){text=value;captions.poll(now,ignore)},flush:captions.flush,
   content:()=>s.lines.map(l=>l.split('Meet captions: ')[1]).join(' ')}
}
test('continuous Meet captions reach the draft without silence and include the last words on stop',()=>{
 const h=captionHarness()
 const words=['Alex','Hello','this','is','a','long','continuous','sentence','without','a','pause']
 for(let i=0;i<words.length;i++)h.poll(words.slice(0,i+1).join(' '),i*400)
 assert.ok(h.s.lines.length>0)
 h.flush()
 assert.equal(h.content(),words.join(' '))
})
test('revisions in a moving caption window change the last words in place and sync even with equal line counts',async()=>{
 const h=captionHarness()
 const writes=[]
 const api={call:async(_,a)=>{writes.push(a.data);return {version:a.expectedVersion+1}}}
 const intro='Alex joined the call. '
 const repeated='Jamie We will review the design at the meeting on '
 h.poll(intro+repeated+'Thursday',0)
 h.poll(intro+repeated+'Thursday',1000)
 await flush(h.s,api,()=>{})
 h.poll(repeated+'Friday.',2000)
 h.poll(repeated+'Friday.',3000)
 await flush(h.s,api,()=>{})
 assert.equal(h.content(),intro+repeated+'Friday.')
 assert.equal(writes.length,2)
 assert.match(writes[1].transcript,/Friday\.$/)
 assert.doesNotMatch(writes[1].transcript,/Thursday/)
 h.poll(repeated+'Friday. Jamie Thank you',4000)
 h.flush()
 assert.equal(h.content(),intro+repeated+'Friday. Jamie Thank you')
})
test('long caption catch-up preserves the beginning and does not repeat the last 1500 characters',()=>{
 const h=captionHarness()
 const long=Array.from({length:800},(_,i)=>'turn'+i).join(' ')
 h.poll(long,0);h.flush()
 assert.equal(h.content(),long)
 const next=long.slice(250)+' corrected'
 h.poll(next,2000);h.flush()
 assert.equal(h.content(),long+' corrected')
 const old=session('demo',4)
 const post=(text,n)=>ingest(old,{event:'user.message',speaker:'Meet captions',text,timestamp:'+'+n})
 post(long.slice(-1500),1)
 post((long+' extras').slice(-1500),2)
 post('?',3)
 assert.equal(old.lines.length,1)
 assert.equal(old.lines[0].split('Meet captions: ')[1],long.slice(-1500)+' extras?')
})
test('caption edits cannot replace unrelated microphone or assistant entries',()=>{
 const s=start()
 const first=s.lines[0]
 ingest(s,{event:'user.message',speaker:'Meet captions',replace:sample.text,text:'Corrected'})
 assert.equal(s.lines[0],first)
})
