import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pairing} from './pair.mjs'
import {createHash,createHmac} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {bridge} from './bridge.mjs'

test('only the paired extension can exchange audio and leave',async t=>{
  const calls=[]
  const link=await bridge('https://meet.google.com/abc-defg-hij',(...a)=>calls.push(a),0)
  t.after(()=>link.close())
  const {port}=link
  const {key}=JSON.parse(readFileSync(new URL('extension/manifest.json',import.meta.url)))
  const id=createHash('sha256').update(Buffer.from(key,'base64')).digest('hex').slice(0,32)
    .replace(/./g,s=>String.fromCharCode(97+parseInt(s,16)))
  const origin='chrome-extension://'+id
  const post=(token,from,events=[])=>fetch('http://127.0.0.1:'+port+'/'+token,{
    method:'POST',headers:{origin:from},body:JSON.stringify({events})})
  const nonce='a'.repeat(32)
  const mac=value=>createHmac('sha256',pairing()).update(value).digest('hex')
  const pending=proof=>fetch('http://127.0.0.1:'+port+'/pending',{method:'POST',headers:{origin},body:JSON.stringify({nonce,proof})})
  assert.equal((await pending('invalid')).status,403)
  const {target,signature}=await (await pending(mac(nonce))).json()
  assert.equal(signature,mac(nonce+target))
  assert.equal((await pending(mac(nonce))).status,204)
  const secret=target.split('#fewzen=')[1].split('-')[1]
  assert.equal((await post('wrong',origin)).status,403)
  assert.equal((await post(secret,'https://meet.google.com')).status,403)
  link.push({event:'audio',audio:'test'})
  const res=await post(secret,origin,[{type:'ready'},{type:'pcm',audio:'fake'},{type:'say'}])
  assert.deepEqual(await res.json(),[{event:'audio',audio:'test'}])
  assert.deepEqual(calls,[['ready'],['pcm',undefined,'fake']])
  link.leave()
  assert.deepEqual(await (await post(secret,origin)).json(),[{event:'leave'}])
  await post(secret,origin,[{type:'leave'}])
  assert.deepEqual(calls.at(-1),['leave'])
})

test('a busy Chrome port fails before recording and is reusable after closing',async t=>{
  const {checkChromePort}=await import('./bridge.mjs')
  const first=await bridge('https://meet.google.com/abc-defg-hij',()=>{},0)
  const port=first.port
  try{
    await assert.rejects(checkChromePort(port),/port 47831 is busy/)
    await assert.rejects(bridge('https://meet.google.com/abc-defg-hij',()=>{},port),/port 47831 is busy/)
  }finally{first.close()}
  await checkChromePort(port)
})
