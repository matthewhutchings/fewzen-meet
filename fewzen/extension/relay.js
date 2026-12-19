const host='http://127.0.0.1:47831/'
const hex=bytes=>Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')
const encode=s=>new TextEncoder().encode(s)
const post=(path,data)=>fetch(host+path,{
  method:'POST',redirect:'error',credentials:'omit',headers:{'Content-Type':'application/json'},
  body:JSON.stringify(data),signal:AbortSignal.timeout(5000)
})

// Only accept a link from the locally paired launcher, never from a web page.
async function pending(){
  const [win]=await chrome.windows.getAll({windowTypes:['normal']})
  if(!win)return
  const key=await (await fetch(chrome.runtime.getURL('pair.local.json'))).json()
  const hmac=await crypto.subtle.importKey('raw',encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const mac=async value=>hex(await crypto.subtle.sign('HMAC',hmac,encode(value)))
  const nonce=hex(crypto.getRandomValues(new Uint8Array(16)))
  const res=await post('pending',{nonce,proof:await mac(nonce)})
  if(res.status!==200)return
  const {target,signature}=await res.json()
  if(signature!==await mac(nonce+target) ||
     !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}#fewzen=47831-[a-f0-9]{48}$/.test(target))return
  const [previous]=await chrome.tabs.query({windowId:win.id,active:true})
  const tab=await chrome.tabs.create({windowId:win.id,active:false,url:'about:blank'})
  await chrome.storage.session.set({[tab.id]:target,['restore-'+tab.id]:previous?.id??null})
  await chrome.tabs.update(tab.id,{muted:true,autoDiscardable:false})
  await chrome.tabs.update(tab.id,{active:true,url:target})
}
function check(){pending().catch(()=>{})}
// A launcher tab wakes the worker without waiting for the next alarm.
// The page supplies no meeting data. pending() still verifies the signed offer.
chrome.tabs.onUpdated.addListener((_id,change)=>{
  if(change.url===host+'fewzen-start')check()
})
chrome.alarms.onAlarm.addListener(check)
chrome.runtime.onInstalled.addListener(()=>{chrome.alarms.create('fewzen',{periodInMinutes:0.5});check()})
chrome.runtime.onStartup.addListener(()=>{chrome.alarms.create('fewzen',{periodInMinutes:0.5});check()})
chrome.tabs.onRemoved.addListener(id=>chrome.storage.session.remove([String(id),'restore-'+id]))

async function relay(msg,sender){
  const id=sender.tab.id
  const target=(await chrome.storage.session.get(String(id)))[id]
  if(!target||target!==sender.url.split(/[?#]/)[0]+'#fewzen='+msg.port+'-'+msg.secret)return null
  if(msg.events.some(e=>e.type==='ready')){
    // Don't steal focus if the user switched tabs during admission.
    const key='restore-'+id
    const previous=(await chrome.storage.session.get(key))[key]
    await chrome.storage.session.remove(key)
    if(previous)try{
      const old=await chrome.tabs.get(previous)
      const current=await chrome.tabs.get(id)
      if(current.active && current.windowId===old.windowId)
        await chrome.tabs.update(old.id,{active:true})
    }catch{} // The prior tab may already be closed.
  }
  let commands
  try{
    const res=await post(msg.secret,{events:msg.events})
    if(res.ok)commands=await res.json()
  }finally{
    if(!commands||msg.events.some(e=>e.type==='leave')){
      const tab=await chrome.tabs.get(id)
      if(tab.url?.split(/[?#]/)[0]===target.split('#')[0])await chrome.tabs.remove(id)
    }
  }
  return commands
}
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if(sender.frameId!==0 || !sender.tab || !sender.url.startsWith('https://meet.google.com/'))return
  relay(msg,sender).then(respond,()=>respond(null))
  return true
})

// Use the extension worker clock because hidden tabs throttle page timers.
chrome.runtime.onConnect.addListener(port=>{
  if(port.name!=='audio-clock'||!port.sender.tab)return
  const timer=setInterval(()=>port.postMessage(1),20)
  port.onDisconnect.addListener(()=>clearInterval(timer))
})
