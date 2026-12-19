;(()=>{
  const match=location.hash.match(/^#fewzen=(\d{4,5})-([a-f0-9]{48})$/)
  if(!match)return
  const [,port,secret]=match
  const events=[]
  window.addEventListener('message',e=>{
    if(e.source===window && e.data?.fewzenToLocal )events.push(e.data.fewzenToLocal)
  })
  let first=true
  async function poll(){
    try{
      const commands=await chrome.runtime.sendMessage({port,secret,events:events.splice(0,30)})
      if(!commands)throw Error()
      if(first){
        const clock=chrome.runtime.connect({name:'audio-clock'})
        clock.onMessage.addListener(()=>window.postMessage({fewzenCommand:{event:'tick'}},location.origin))
        clock.onDisconnect.addListener(()=>window.postMessage({fewzenCommand:{event:'disconnected'}},location.origin))
        window.postMessage({fewzenCommand:{event:'connected'}},location.origin)
      }
      first=false
      for(const command of commands)window.postMessage({fewzenCommand:command},location.origin)
      setTimeout(poll,150)
    }catch{
      window.postMessage({fewzenCommand:{event:'disconnected'}},location.origin)
    }
  }
  poll()
})()
