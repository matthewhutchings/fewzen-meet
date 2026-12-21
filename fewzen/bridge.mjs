import {createServer} from 'node:http'
import {createHmac,randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {startupPage,wakeProfile} from './wake.mjs'
import {pairing} from './pair.mjs'

export function portError(err){
  if(err.code!=='EADDRINUSE')return err
  return Error('Chrome launcher port 47831 is busy. In the previous Fewzen terminal type leave. If suspended, run fg first. Wait for saving to finish before retrying.',{cause:err})
}

// Probe before starting a speech container or creating a recovery file.
// The real listener must also handle another launch racing this check.
export async function checkChromePort(port=47831){
  const probe=createServer()
  probe.listen(port,'127.0.0.1')
  try{await once(probe,'listening')}catch(err){throw portError(err)}
  await new Promise(resolve=>probe.close(resolve))
}

export async function bridge(url,send,port=47831,onMedia=()=>{}){
  const secret=randomBytes(24).toString('hex')
  const mac=value=>createHmac('sha256',pairing()).update(value).digest('hex')
  let offered=false,wakeTimer
  let last=Date.now(),connected=false,closing=false,queue=[]
  const server=createServer(async(req,res)=>{
    if(port===47831&&startupPage(req,res))return
    const fail=()=>{res.writeHead(403);res.end()}
    if(req.method!=='POST'||
       req.headers.origin!=='chrome-extension://gooldmjkhheedbfhdbfihnlhmombkogl')return fail()
    try{
      let raw=''
      for await(const chunk of req){
        raw+=chunk
        if(raw.length>10000000)return fail()
      }
      if(req.url==='/pending'){
        const {nonce,proof}=JSON.parse(raw)
        if(!/^[a-f0-9]{32}$/.test(nonce)||proof!==mac(nonce))return fail()
        if(offered||closing){res.writeHead(204);res.end();return}
        clearTimeout(wakeTimer)
        offered=true
        console.log('Chrome extension verified. Opening Meet for automatic admission…')
        const target=url+'#fewzen='+server.address().port+'-'+secret
        res.end(JSON.stringify({target,signature:mac(nonce+target)}))
        return
      }
      if(req.url!=='/'+secret||!offered)return fail()
      const {events}=JSON.parse(raw)
      if(!Array.isArray(events)||events.length>40)return fail()
      last=Date.now()
      if(!connected)console.log('Fewzen connected in a background tab.')
      connected=true
      for(const e of events){
        onMedia(e)
        if(e.type==='caption'&&typeof e.audio==='string'&&e.audio.length<=1500)
          send('caption',e.audio.replace(/[\u0000-\u001f\u007f-\u009f]/g,' '))
        if(e.type==='captionEdit'&&typeof e.audio?.before==='string'&&typeof e.audio.after==='string'&&
          e.audio.before.length>0&&e.audio.before.length<=360&&e.audio.after.length<=1500&&
          !/[\x00-\x1f\x7f-\x9f]/.test(e.audio.before+e.audio.after))
          send('caption',e.audio.after,e.audio.before)
        if(['ready','played','leave','clicked','waiting','blocked'].includes(e.type))send(e.type)
        if(e.type==='pcm' && typeof e.audio==='string' && e.audio.length<=24000)send('pcm',undefined,e.audio)
      }
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify(queue.splice(0)))
      // The tab confirms leave after flushing the final recording chunk.
    }catch{fail()}
  })
  server.listen(port,'127.0.0.1')
  try{await once(server,'listening')}catch(err){throw portError(err)}
  last=Date.now()
  console.log('Waiting for Fewzen Meet Local in the fewzen.com Chrome profile…')
  if(port===47831)wakeTimer=setTimeout(()=>{if(!offered&&!closing)wakeProfile()},2500)
  const timer=setInterval(()=>{
    if(Date.now()-last>(connected?20000:60000)){
      console.error(connected?'Lost the Meet extension. Close the Fewzen tab.':offered?'Chrome received the link but the Meet tab did not connect. Check sign-in and extension site access.':'Chrome pairing timed out. Reload Fewzen Meet Local in chrome://extensions and run ./Fewzen.command --check.')
      send('leave')
      clearInterval(timer)
    }
  },1000)
  return {
    port:server.address().port,
    push(event){queue.push(event)},
    leave(){closing=true;queue=[{event:'leave'}];if(!connected)send('leave')},
    close(){clearTimeout(wakeTimer);clearInterval(timer);server.close();server.closeAllConnections()}
  }
}
