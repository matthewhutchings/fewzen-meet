import {createServer} from 'node:http'
import {createHmac} from 'node:crypto'
import {pairing} from './pair.mjs'

import {portError} from './bridge.mjs'
import {startupPage,wakeProfile} from './wake.mjs'

const key=pairing()
const server=createServer(async(req,res)=>{
  if(startupPage(req,res))return
  if(req.method!=='POST'||req.url!=='/pending'||req.headers.origin!=='chrome-extension://gooldmjkhheedbfhdbfihnlhmombkogl'){
    res.writeHead(403);res.end();return
  }
  try{
    let body=''
    for await(const chunk of req){
      body+=chunk
      if(body.length>512)throw Error()
    }
    const {nonce,proof}=JSON.parse(body)
    if(!/^[a-f0-9]{32}$/.test(nonce)||proof!==createHmac('sha256',key).update(nonce).digest('hex'))throw Error()
    res.writeHead(204,{Connection:'close'});res.end()
    console.log('Verified Chrome extension pairing. No meeting link sent.')
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
  }catch{res.writeHead(403);res.end()}
})
const timer=setTimeout(()=>{
  console.error('No paired Chrome profile responded.')
  server.close()
  server.closeAllConnections()
  process.exitCode=1
},65000)
server.on('error',err=>{clearTimeout(timer);console.error(portError(err).message);process.exitCode=1})
server.listen(47831,'127.0.0.1',wakeProfile)
