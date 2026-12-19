import test from 'node:test'
import assert from 'node:assert/strict'
import {meetingSession} from './scope.mjs'

const workspaces=['a','b'].map(id=>({id,name:id.toUpperCase(),private:'hidden',clients:[{email:id+'@example.org'},{email:'both@example.org'}]}))
const api={call:async name=>{
  assert.equal(name,'list_workspaces')
  return {workspaces}
}}
const verified=email=>({verified:true,email:email+'@example.org'})
const roster=(...users)=>({complete:true,external:users})

test('no private tools on unknown, incomplete, ambiguous or mixed calls',async()=>{
  for(const r of [null,roster(),roster(verified('both')),roster(verified('unknown')),
    roster(verified('a'),verified('b')),roster({email:'a@example.org'}),
    {...roster(verified('a')),complete:false},roster(verified('a'),{})]){
    const s=await meetingSession(api,()=>r)
    assert.equal(s.portrait,'business')
    assert.equal(s.call,undefined)
  }
  const offline=await meetingSession({call(){throw Error()}},()=>roster(verified('a')))
  assert.equal(offline.workspaceId,null)
})
test('studio binds one workspace, filters output and revokes after a roster change',async()=>{
  let r=roster(verified('A'))
  const s=await meetingSession(api,()=>r)
  assert.equal(s.portrait,'studio')
  assert.equal(await s.call('workspaceName'),'A')
  await assert.rejects(s.call('workspaceName',{workspaceId:'b'}))
  await assert.rejects(s.call('list_workspaces'))
  r=roster(verified('b'))
  await assert.rejects(s.call('workspaceName'))
  r=roster(verified('a'))
  await assert.rejects(s.call('workspaceName'))
})
test('a guest joining during directory lookup prevents client selection',async()=>{
  let guests=roster(verified('a'))
  const s=await meetingSession({async call(){
    guests=roster(verified('a'),{})
    return {workspaces}
  }},()=>guests)
  assert.equal(s.portrait,'business')
})
