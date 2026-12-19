import test from 'node:test'
import assert from 'node:assert/strict'
import {answer,connect,conversation,offline,taskView} from './workspace.mjs'

const tasks=[
  {name:'Review',status:'done',dueDate:'2026-12-12'},
  {name:'Demo',status:'in_progress',dueDate:'2026-12-14',description:'Private notes'},
  {name:'Pilot',status:'todo',dueDate:'2026-12-18'},
  {name:'Workshop',status:'todo',dueDate:null}
]
const snapshot={name:'Test',tasks,captured:'2026-12-18T12:00:00Z',clients:['Private client']}
const q='How many tasks are still open?'

test('live access binds one unambiguous workspace, reads afresh and removes private fields',async()=>{
  const calls=[]
  const api={async start(){calls.push('start')},async call(name,args){
    calls.push(name)
    if(name==='list_workspaces')return {workspaces:[{name:'Test',id:'a'},{name:'Other',id:'b'}]}
    assert.deepEqual(args,{workspaceId:'a'})
    return {id:'a',snapshot}
  }}
  const source=await connect(api,'Test')
  const first=await source.read()
  assert.equal(JSON.stringify(first).includes('Private'),false)
  assert.equal((await answer(source,q,[])).method,'Count')
  assert.deepEqual(calls,['start','list_workspaces','get_workspace','get_workspace'])
  api.call=async()=>({id:'b',snapshot})
  await assert.rejects(source.read())
  api.call=async()=>({workspaces:[{name:'Test',id:'a'},{name:'Test',id:'b'}]})
  await assert.rejects(connect(api,'Test'))
  await assert.rejects(connect(api,'Unknown'))
})

test('saved counts use the capture date, excluding completed, undated and due-today tasks from overdue',async()=>{
  const source=offline(snapshot)
  const a=await answer(source,q,[])
  assert.match(a.text,/3 tasks are still open/)
  assert.equal(a.mcpMs,null)
  const b=await answer(source,'How many of those are overdue?',[a.text])
  assert.equal(b.text,'1 task is overdue.')
  assert.throws(()=>taskView({name:'Test'}))
})

test('speech reads are single-use, tied to one turn, and cannot fall back to an earlier result',async()=>{
  const ticket='a'.repeat(36)
  let reads=0,failed=false
  const chat=conversation({info:{mode:'live',name:'Test'},read:async()=>{
    reads++
    if(failed)throw Error('access revoked')
    return {view:taskView(snapshot),mcpMs:1204}
  }})
  chat.prepare(ticket)
  assert.equal(reads,1)
  assert.equal((await chat.answer(q,[],ticket)).overlap,true)
  assert.equal(reads,1)
  assert.equal((await chat.answer(q,[],ticket)).overlap,false)
  chat.prepare(ticket)
  assert.equal((await chat.answer(q,[],'different')).overlap,false)
  assert.equal(reads,4)
  failed=true
  chat.prepare(ticket)
  await assert.rejects(chat.answer(q,[],ticket))
  await assert.rejects(chat.answer(q,[]))
})

test('free-form follow-ups send only projected tasks to local Qwen and speak calendar dates',async()=>{
  const chat=['Fewzen AI: Demo, then Pilot.']
  const a=await answer(offline(snapshot),'When is the second one due?',chat,async(url,options)=>{
    assert.equal(url,'http://127.0.0.1:11434/api/chat')
    assert.equal(options.redirect,'error')
    assert.ok(!options.body.includes('Private'))
    assert.ok(options.body.includes(chat[0]))
    assert.equal(JSON.parse(options.body).tools,undefined)
    return Response.json({message:{content:'It is due on 2026-12-18.'}})
  })
  assert.equal(a.text,'It is due on the 18th of December, 2026.')
})
