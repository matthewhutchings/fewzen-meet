import {randomUUID} from 'node:crypto'
import {writeFileSync, renameSync} from 'node:fs'

export function mcp(key, request=fetch) {
  return transport(key,request,'fewzen-meet',['get_workspace_guide','list_workspaces','get_workspace','save_meeting'])
}

// Film production has its own read-only MCP transport. The meeting assistant
// never gets access to the service catalogue or any new methods.
export async function serviceLibrary(key, request=fetch) {
  const api=transport(key,request,'fewzen-film',['get_workspace_guide','get_service_library'])
  await api.start()
  return api.call('get_service_library')
}

function transport(key,request,client,allowed) {
  let protocol='2025-06-18', seq=0
  async function rpc(method,params) {
    const id=++seq
    const res=await request('https://fewzen.com/api/mcp',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(18000),
      headers:{Authorization:'Bearer '+key,Accept:'application/json, text/event-stream',
        'Content-Type':'application/json','MCP-Protocol-Version':protocol},
      body:JSON.stringify({jsonrpc:'2.0',id,method,params})
    })
    if (!res.ok) throw Error('MCP HTTP '+res.status)
    const body=await res.json()
    if(body.id!==id || body.error || !body.result) throw Error('Invalid MCP response')
    if(body.result.isError) throw Error(body.result._meta?.['fewzen/failure_category']||'tool failure')
    return body.result
  }
  return {
    async start(){
      const init=await rpc('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:client,version:'0.1.0'}})
      protocol=init.protocolVersion
      await this.call('get_workspace_guide')
    },
    async call(name,args={}){
      if(!allowed.includes(name)) throw Error('Denied tool')
      return (await rpc('tools/call',{name,arguments:args})).structuredContent
    }
  }
}

export function save(file,state){
  writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600})
  renameSync(file+'.tmp',file)
}

export function session(workspaceId,version){
  const now=new Date()
  return {workspaceId,version,id:'meet-'+randomUUID(),date:now.toLocaleDateString('sv-SE',{timeZone:'Europe/London'}),
    lines:[],ended:false,previous:null,pending:null}
}
// A revision may replace only the exact tail of consecutive Meet captions.
// It cannot edit a Whisper segment, an AI reply or another session.
function reviseCaption(lines,event){
  const prefix=/^\[[^\]]+\] Meet captions: /
  const after=event.text
  let tail=''
  for(let i=lines.length-1;i>=0&&tail.length<4000;i--){
    const tag=lines[i].match(prefix)?.[0]
    if(!tag)break
    const body=lines[i].slice(tag.length)
    tail=body+(tail?' '+tail:'')
    let next
    if(event.replace&&tail.endsWith(event.replace)){
      next=tail.slice(0,-event.replace.length)+after
    }else if(!event.replace&&after.length>=1400){
      // Older extensions replay a 1,500-character window after corrections.
      // Only rebase when most of that window has a unique, exact overlap.
      const anchor=after.slice(0,800)
      const at=tail.lastIndexOf(anchor)
      if(at<0||tail.indexOf(anchor)!==at||tail.length-at>after.length+150)continue
      next=tail.slice(0,at)+after
    }else continue
    if(!next.trim()||next===tail)return false
    let common=0
    while(common<tail.length&&tail[common]===next[common])common++
    event.text=next.slice(common).trim()
    lines.splice(i,lines.length-i,tag+next.trim())
    return true
  }
}
export function ingest(state,event){
  if(!['user.message','voice.text'].includes(event.event)||typeof event.text!=='string')return false
  if(event.event==='user.message'&&event.speaker==='Meet captions'){
    if(event.replace||event.text.length>=1400){
      const changed=reviseCaption(state.lines,event)
      if(changed!==undefined)return changed
    }
    if(/^[,.?!:]+$/.test(event.text.trim())){
      const last=state.lines.at(-1)
      if(!/^\[[^\]]+\] Meet captions: /.test(last)||last.endsWith(event.text.trim()))return false
      state.lines[state.lines.length-1]+=event.text.trim()
      return true
    }
  }
  if(!event.text.trim())return false
  const who=event.event==='voice.text'?'Fewzen AI':event.speaker||'Guest'
  const time=event.timestamp||new Date().toISOString()
  const line='['+time+'] '+who+': '+event.text.trim()
  if(event.timestamp && state.lines.includes(line))return false
  state.lines.push(line)
  return true
}
function draft(s){
  if(s.admitted)return {id:s.id,title:s.title,date:s.date,
    summary:(s.ended?'Session closed':'Live transcription')+' · '+(s.lines.length?s.lines.length+' unverified transcript entries.':s.ended?'No speech captured.':'Waiting for speech.'),
    nextStep:'Check the transcript against the recording and confirm any agreed actions.',
    ...(s.lines.length?{transcript:s.lines.join('\n')}:{})}
  return {id:s.id,title:'Fewzen AI · Google Meet · '+s.date,date:s.date,
    summary:(s.ended?'Session closed':'Live transcription')+' · '+s.lines.length+' entries. Unverified speech recognition and AI responses.',
    nextStep:'Review transcript and confirm actions before sharing.', transcript:s.lines.join('\n')}
}
export async function flush(s,api,persist){
  if(!s.lines.length&&!s.admitted)return
  for(let attempts=0; attempts<4; attempts++){
    if(!s.pending){
      const data=draft(s)
      if(data.transcript?.length>100000)throw Error('Transcript exceeds Fewzen limit. Full copy retained locally.')
      if(s.previous?.summary===data.summary && s.previous.transcript===data.transcript)return
      s.pending={data,workspaceId:s.workspaceId,expectedVersion:s.version,requestId:randomUUID()}
      persist()
    }
    try{
      const result=await api.call('save_meeting',s.pending)
      if(!Number.isInteger(result.version))throw Error('Missing saved version')
      s.version=result.version
      s.previous=s.pending.data
      s.pending=null
      persist()
    }catch(e){
      if(e.message!=='conflict')throw e
      const fresh=await api.call('get_workspace',{workspaceId:s.workspaceId})
      const current=fresh.snapshot.meetings?.find(m=>m.id===s.id)
      if(s.previous ? !current || Object.entries(s.previous).some(([k,v])=>current[k]!==v) ||
        (current.transcript??'')!==(s.previous.transcript??'') || (current.publication&&current.publication!=='draft') : current)
        throw Error('Meeting edited remotely. Automatic overwrite blocked.')
      s.version=fresh.version
      s.pending=null
      persist()
    }
  }
  if(s.pending || s.previous?.summary!==draft(s).summary)throw Error('Sync still pending')
}
