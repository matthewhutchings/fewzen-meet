import {recording} from './recording.mjs'
import {cameraCommand,cameras} from './avatar/camera.mjs'
import {bridge,checkChromePort} from './bridge.mjs'
import {signedIn,profileArgs} from './account.mjs'
import {createInterface} from 'node:readline/promises'
import {spawn} from 'node:child_process'
import {mkdirSync,readFileSync,readdirSync,lstatSync} from 'node:fs'
import {parseEnv} from 'node:util'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mcp,save,session,ingest,flush} from './sync.mjs'
import {mingAudio} from './meet-voice.mjs'

const input=createInterface({input:process.stdin,output:process.stdout})
const ask=async q=>(await input.question(q)).trim()
const clean=v=>String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')
const dir=join(homedir(),'Library','Application Support','Fewzen Meet Local')
const local=process.argv.includes('--local')
const managed=process.argv.includes('--managed')&&!!process.send
let listenOnly=process.argv.includes('--listen-only')
const manual=process.argv.includes('--manual')
const report=data=>{if(managed&&process.connected)process.send(data,()=>{})}
let cancelled=false
if(managed){
  process.on('disconnect',()=>input.close())
  input.on('close',()=>{cancelled=true})
}
function meetingKey(){
  if(process.env.FEWZEN_MCP_KEY||(!listenOnly&&!managed))return process.env.FEWZEN_MCP_KEY
  const path=new URL('../.env',import.meta.url)
  const stat=lstatSync(path,{throwIfNoEntry:false})
  if(stat?.isFile()&&stat.uid===process.getuid())return parseEnv(readFileSync(path,'utf8')).FEWZEN_MCP_KEY
}
const api=local?null:mcp(meetingKey())
delete process.env.FEWZEN_MCP_KEY
const recover=process.argv.includes('--recover')
import {wake,checkModel,reply} from './brain.mjs'
async function run(){
  const chrome=process.argv.includes('--chrome')
  if(listenOnly&&!chrome)throw Error('Listen-only requires Chrome mode')
  if(chrome)await checkChromePort()
  if(!recover&&!listenOnly&&!manual)await checkModel()
  mkdirSync(dir,{recursive:true,mode:0o700})
  let w={id:null,version:0}
  if(api){
    await api.start()
    const {workspaces}=await api.call('list_workspaces')
    const choices=workspaces.filter(w=>w.role==='staff' && w.capabilities?.canWrite!==false)
    if(!choices.length)throw Error('No writable staff workspace')
    if(recover){
      const files=readdirSync(dir).filter(f=>/^meet-[0-9a-f-]+\.json$/.test(f))
      files.forEach((f,i)=>console.log(i+1,f))
      const name=files[Number(await ask('Recovery file number: '))-1]
      if(!name)throw Error('No session selected')
      const file=join(dir,name), s=JSON.parse(readFileSync(file))
      const w=choices.find(w=>w.id===s.workspaceId)
      if(!w || name!==s.id+'.json')throw Error('Workspace mismatch')
      if(await ask('Re-sync closed call into '+clean(w.company+' / '+w.name)+'? Type SYNC: ')!=='SYNC')return
      s.ended=true
      await flush(s,api,()=>save(file,s))
      console.log('Recovery complete.');return
    }
    if(listenOnly||managed){
      const target=process.env.FEWZEN_MEET_WORKSPACE?.trim()
      const matches=choices.filter(x=>target&&(x.id===target||x.company===target))
      if(matches.length!==1)throw Error('Specify one writable Fewzen company or workspace ID')
      w=matches[0]
      const fresh=await api.call('get_workspace',{workspaceId:w.id})
      w.version=fresh.version
    }else{
      choices.forEach((w,i)=>console.log(i+1,clean(w.company+' / '+w.name)))
      w=choices[Number(await ask('Select the destination workspace number: '))-1]
    }
    if(!w)throw Error('No workspace selected')
  
  }
  let camera=process.env.FEWZEN_CAMERA||(listenOnly?'business':'orb')
  let initialCamera=chrome?await cameraCommand(camera):null
  if(listenOnly)initialCamera.listenOnly=true
  const profile=!chrome && signedIn() && process.env.FEWZEN_GUEST!=='1'
  console.log(chrome?'Using paired Chrome. Keep the Meet tab visible so live captions can update.':profile?'Using saved Google profile. Meet displays its Google name.':'Joining as a guest. Choose 6 to sign in.')
  console.log(local?'Local transcript only.':'Private draft in '+clean(w.company+' / '+w.name))
  if(chrome)console.log('Recording audio, video and transcript locally. No automatic announcement. Tell everyone about the AI and get recording consent before joining.')
  else console.log('Pressing Return requests admission immediately. Get everyone’s consent to AI transcription first.')
  const url=(process.env.FEWZEN_MEET_URL || await ask('Google Meet link: ')).trim().split('?')[0].replace(/^meet\.google\.com\//,'https://meet.google.com/')
  if(!/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url))throw Error('Use a standard Meet URL')
  const s=session(w.id,w.version),file=join(dir,s.id+'.json')
  if((listenOnly||managed)&&api)s.title=clean(process.env.FEWZEN_MEET_TITLE||'').trim()||'Google Meet · '+s.date
  if(cancelled)return
  const persist=()=>save(file,s)
  persist()
  report({recordId:s.id,workspaceId:w.id})
  console.log('Recovery file:',file,'\nType leave and press Return to stop.')
  const help=listenOnly?'Listening only · camera <name> | nod | leave':'camera orb/business/studio/relaxed  |  nod  |  say <text>  |  speech on/off  |  leave'
  if(chrome)console.log('Camera:',camera,listenOnly?'· Speech locked off.':manual?'· Manual speech only.':'· Automatic replies on. Reload the extension after updates.','\n'+help)
  const container='fewzen-'+s.id
  const child=spawn('docker',['run','--rm','--init','--name',container,'-i','--shm-size=1g',
    ...(chrome?['--network','none']:profile?profileArgs:[]),
    '--mount','type=bind,src='+process.cwd()+'/fewzen/room,dst=/room,readonly',
    '--entrypoint','/app/.venv/bin/python','ghcr.io/joinly-ai/joinly:v0.5.4','-u',chrome?'/room/chrome_audio.py':'/room/worker.py',
    ...(listenOnly?['--listen-only']:[])],
    {stdio:['pipe','pipe','inherit']})
  const exit=new Promise(resolve=>{
    child.once('error',()=>console.error('Could not start Docker'))
    child.once('close',resolve)
  })
  child.stdin.on('error',()=>{})
  const media=chrome?recording(join(dir,s.id),()=>report({recordingError:true})):null
  let link
  if(!chrome)child.stdin.write(url+'\n')
  let closing=false, ready=false, busy=false, running, failed=false, count=0, debounce, killTimer
  const voice=new AbortController()
  async function speak(text){
    if(!chrome)return send('say',text)
    if(listenOnly||closing)return
    report({speech:'generating'})
    const line=text.trim().slice(0,210)
    try{
      const chunks=await mingAudio(line,voice.signal)
      if(closing||listenOnly)return
      send('playback',line)
      for(const audio of chunks)link.push({event:'audio',audio})
      link.push({event:'audioEnd'})
      report({speech:'playing'})
    }catch{
      busy=false
      link?.push({event:'idle'})
      report({speech:'failed'})
      console.error('Ming Tuned speech failed. No fallback voice used.')
    }
  }
  const send=(type,text,audio)=>{
    if(type==='thinking'&&chrome)return link?.push({event:'thinking'})
    if(child.stdin.writable)child.stdin.write(JSON.stringify({type,text,audio})+'\n')}
  const stop=()=>{
    if(closing)return
    closing=true
    voice.abort()
    report({status:'ending'})
    clearTimeout(debounce)
    if(link)link.leave()
    else send('leave')
    killTimer=setTimeout(()=>spawn('docker',['stop','-t','2',container],{stdio:'ignore'}),chrome?20000:6000)
  }
  let autoSpeak=!listenOnly&&!manual,selection=0,nextNod=Date.now()+12000
  input.on('line',async line=>{
    const text=line.trim(),cmd=text.toLowerCase()
    if(cmd==='leave')return stop()
    if(!chrome||closing)return
    if(listenOnly&&cmd!=='nod'&&!cmd.startsWith('camera '))return console.log(help)
    if(managed&&cmd==='speech lock'){
      listenOnly=true
      autoSpeak=false
      clearTimeout(debounce);question=''
      voice.abort()
      link?.push({event:'silent'})
      report({mode:'silent',speech:'disabled'})
      return
    }
    if(cmd==='speech off'||cmd==='speech on'){
      autoSpeak=cmd==='speech on'
      if(!autoSpeak){clearTimeout(debounce);question=''}
      report({mode:autoSpeak?'wake':'manual'})
      console.log('Automatic replies',autoSpeak?'on':'off','· Recording and transcription continue.')
      return
    }
    if(cmd.startsWith('camera ')){
      const name=cmd.slice(7).trim()
      if(!cameras.includes(name))return console.log(help)
      const request=++selection
      try{
        const change=await cameraCommand(name)
        if(closing||request!==selection)return
        if(listenOnly)change.listenOnly=true
        camera=name
        if(link)link.push(change)
        else initialCamera=change
        report({camera:name,cameraError:false})
        console.log('Requested camera',name)
      }catch(err){report({cameraError:true});console.error('Camera unchanged:',clean(err.message))}
      return
    }
    if(cmd==='nod'){
      if(!link||camera==='orb')return console.log('Choose a portrait and wait for Chrome to connect.')
      return link.push({event:'nod'})
    }
    if(cmd.startsWith('say ')){
      if(!ready||busy){report({speechRejected:true});return console.log('Wait for admission and the current reply to finish.')}
      if(text.length>214)return console.log('Maximum 210 characters.')
      clearTimeout(debounce);question=''
      busy=true
      void speak(text.slice(4).trim())
      return
    }
    console.log(help)
  })
  // A suspended terminal keeps the bridge bound and prevents the encoder
  // from finishing. Keep the launcher in the foreground on Ctrl+Z.
  if(chrome)input.on('SIGTSTP',()=>console.log('Fewzen is still running. Type leave to save and exit.'))
  input.on('SIGINT',stop);input.on('close',stop)
  process.on('SIGINT',stop);process.on('SIGTERM',stop)
  function sync(){
    if(!api||running)return running
    const first=!s.previous
    running=flush(s,api,persist).then(()=>{
      if(first&&s.previous)console.log('Private draft: https://fewzen.com/admin/workspaces/'+s.workspaceId+'/meetings/'+s.id)
      if(s.previous && (count!==s.lines.length||s.previous.transcript!==lastSaved)){
        lastSaved=s.previous.transcript
        count=lastSaved?.split('\n').length??0
        console.log('Fewzen saved',count,'entries ·',lastSaved?.length??0,'characters ·',new Date().toLocaleTimeString())
        report({lastSavedAt:Date.now(),savedCharacters:lastSaved?.length??0})
      }
      failed=false
      if(s.previous)report({sync:'saved',savedEntries:s.previous.transcript?.split('\n').length??0})
    }).catch(e=>{failed=true;report({sync:'retrying'});console.error('Sync pending:',clean(e.message))}).finally(()=>{running=null})
    return running
  }
  async function answer(question){
    if(closing||busy||!autoSpeak)return
    console.log('Question received. Preparing a reply…')
    busy=true;send('thinking')
    report({speech:'thinking'})
    let text
    if(/sync status|transcript status/i.test(question)){
      text=local?'Local mode. No cloud sync.':'Fewzen has confirmed '+count+' entries.'+(failed?' A save is pending.':'')
    }else{
      try{text=await reply(question,s.lines)}
      catch(e){console.error(clean(e.message));text='I could not get a local response. Please try again.'}
    }
    if(!closing&&autoSpeak)void speak(text)
    else{
      busy=false
      if(!listenOnly)report({speech:'idle'})
      link?.push({event:'idle'})
    }
  }
  let blocked=false,sessionError,lastSaved
  const timer=setInterval(sync,5000)
  let question=''
  try{
    for await(const raw of createInterface({input:child.stdout})){
      let e
      try{e=JSON.parse(raw)}catch{continue}
      if(chrome && e.event==='loaded' && !closing){
        try{
          report({status:'joining'})
          link=await bridge(url,send,47831,event=>{
            media.event(event)
            if(event.type==='record'&&event.audio?.seq===0)report({recording:true})
            if(event.type==='recordError')report({recordingError:true})
            if(event.type==='diagnostic'){
              if(event.audio==='Incoming audio detected')report({heardAudio:true})
              if(event.audio==='Outgoing video packets detected')report({sendingVideo:true})
              if(event.audio==='Live captions available for silent audio')report({captions:true})
              if(event.audio==='Portrait failed. Using orb.')report({camera:'orb',cameraError:true})
            }
          })
          link.push(initialCamera)
          initialCamera=null
        }catch(err){stop();throw err}
      }
      if(e.event==='audio'||e.event==='audioEnd')continue
      if(e.event==='waiting')report({status:'waiting'})
      if(e.event==='joining')console.log('Opening Google Meet…')
      if(e.event==='loginRequired')console.error('Google sign-in required. Run option 6 again. No request sent.')
      if(e.event==='blocked'){
        blocked=true
        console.error('Google Meet says “You can’t join this video call.” No request was sent.')
      }
      if(e.event==='clicked')console.log('Clicked Join. Checking Google Meet’s response…')
      if(e.event==='waiting')console.log('Waiting for the host to admit Fewzen AI.')
      if(e.event==='ready'&&!closing){
        ready=true
        report({status:'connected'})
        if((listenOnly||managed)&&api){s.admitted=true;persist();void sync()}
        console.log(listenOnly||manual?'Admitted silently. Listening and recording locally.':'Admitted silently. Say “Fewzen” before a question.')
      }
      if(e.event==='spoken'){busy=false;report({speech:listenOnly?'disabled':'idle'})}
      if(!['voice.text','user.message'].includes(e.event))continue
      if(chrome&&e.speaker==='Meet captions')e.text=e.text.replace(/summarize_auto_2\s+Summarize captions\s+close\s+Close/gi,'')
      e.timestamp='+'+Number(e.start).toFixed(3)+'s'
      if(!ingest(s,e))continue
      persist()
      report({entries:s.lines.length,lastTranscriptAt:Date.now()})
      if(listenOnly||managed){
        if(ready&&!closing&&!busy&&camera!=='orb'&&Date.now()>=nextNod){
          link?.push({event:'nod'})
          nextNod=Date.now()+22000+Math.random()*23000
        }
        if(listenOnly)continue
      }
      console.log(clean(s.lines.at(-1)))
      if(e.event==='user.message'&&autoSpeak&&!busy&&(question||wake.test(e.text))){
        question+=' '+e.text
        clearTimeout(debounce)
        debounce=setTimeout(()=>{void answer(question);question=''},950)
      }
    }
  }catch(err){
    sessionError=err
    stop()
  }finally{
    clearInterval(timer);clearTimeout(debounce)
    if(!child.stdout.readableEnded)stop()
    const code=await exit
    link?.close()
    voice.abort()
    report({status:'ending',recording:false})
    closing=true;clearTimeout(killTimer)
    if(media&&ready)await media.finish()
    if(running)await running
    s.ended=true;persist();await sync()
    if(sessionError)throw sessionError
    if(failed)throw Error('Sync incomplete. Use recovery after fixing access.')
    if(blocked)throw Error((profile||chrome)?'Check that the saved Google account is invited and permitted to join.':'Check guest access under Host controls → Meeting access. Fewzen joins signed out.')
    if(chrome&&link&&!ready)throw Error('Chrome session ended before admission. Run ./Fewzen.command --check to verify the extension.')
    if(code!==0||!ready)throw Error('Meeting stopped. Check Docker, guest admission and the errors above.')
    console.log('Finished. '+s.lines.length+' entries retained locally.')
  }
}
run().catch(e=>{
  const known=/^(Specify one writable|No writable staff|Chrome launcher port|Ollama needs|Meeting stopped|Chrome session ended|Sync incomplete|Check that the saved Google|MCP HTTP)/
  report({error:known.test(e.message)?clean(e.message):'Meet worker failed. Check pairing, speech services and workspace access.'})
  console.error(clean(e.message));process.exitCode=1
}).finally(()=>{input.close();if(managed&&process.connected)process.disconnect()})
