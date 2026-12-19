import {recording} from './recording.mjs'
import {cameraCommand,cameras} from './avatar/camera.mjs'
import {bridge,checkChromePort} from './bridge.mjs'
import {signedIn,profileArgs} from './account.mjs'
import {createInterface} from 'node:readline/promises'
import {spawn} from 'node:child_process'
import {mkdirSync,readFileSync,readdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {mcp,save,session,ingest,flush} from './sync.mjs'

const input=createInterface({input:process.stdin,output:process.stdout})
const ask=async q=>(await input.question(q)).trim()
const clean=v=>String(v).replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')
const dir=join(homedir(),'Library','Application Support','Fewzen Meet Local')
const local=process.argv.includes('--local')
const api=local?null:mcp(process.env.FEWZEN_MCP_KEY)
delete process.env.FEWZEN_MCP_KEY
const recover=process.argv.includes('--recover')
import {wake,checkModel,reply} from './brain.mjs'
async function run(){
  const chrome=process.argv.includes('--chrome')
  if(chrome)await checkChromePort()
  if(!recover)await checkModel()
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
    choices.forEach((w,i)=>console.log(i+1,clean(w.company+' / '+w.name)))
    w=choices[Number(await ask('Select the destination workspace number: '))-1]
    if(!w)throw Error('No workspace selected')
  
  }
  let camera=process.env.FEWZEN_CAMERA||'orb'
  let initialCamera=chrome?await cameraCommand(camera):null
  const profile=!chrome && signedIn() && process.env.FEWZEN_GUEST!=='1'
  console.log(chrome?'Using paired Chrome. Meet opens briefly for automatic joining.':profile?'Using saved Google profile. Meet displays its Google name.':'Joining as a guest. Choose 6 to sign in.')
  console.log(local?'Local transcript only.':'Private draft in '+clean(w.company+' / '+w.name))
  if(chrome)console.log('Recording audio, video and transcript locally. No automatic announcement. Tell everyone about the AI and get recording consent before joining.')
  else console.log('Pressing Return requests admission immediately. Get everyone’s consent to AI transcription first.')
  const url=(process.env.FEWZEN_MEET_URL || await ask('Google Meet link: ')).split('?')[0]
  if(!/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url))throw Error('Use a standard Meet URL')
  const s=session(w.id,w.version),file=join(dir,s.id+'.json')
  const persist=()=>save(file,s)
  persist()
  console.log('Recovery file:',file,'\nType leave and press Return to stop.')
  const help='camera orb/business/studio/relaxed  |  nod  |  say <text>  |  speech on/off  |  leave'
  if(chrome)console.log('Camera:',camera,'· Automatic replies on. Reload the extension after updates.\n'+help)
  const container='fewzen-'+s.id
  const child=spawn('docker',['run','--rm','--init','--name',container,'-i','--shm-size=1g',
    ...(chrome?['--network','none']:profile?profileArgs:[]),
    '--mount','type=bind,src='+process.cwd()+'/fewzen/room,dst=/room,readonly',
    '--entrypoint','/app/.venv/bin/python','ghcr.io/joinly-ai/joinly:v0.5.4','-u',chrome?'/room/chrome_audio.py':'/room/worker.py'],
    {stdio:['pipe','pipe','inherit']})
  const exit=new Promise(resolve=>{
    child.once('error',()=>console.error('Could not start Docker'))
    child.once('close',resolve)
  })
  child.stdin.on('error',()=>{})
  const media=chrome?recording(join(dir,s.id)):null
  let link
  if(!chrome)child.stdin.write(url+'\n')
  let closing=false, ready=false, busy=false, running, failed=false, count=0, debounce, killTimer
  const send=(type,text,audio)=>{
    if(type==='thinking'&&chrome)return link?.push({event:'thinking'})
    if(child.stdin.writable)child.stdin.write(JSON.stringify({type,text,audio})+'\n')}
  const stop=()=>{
    if(closing)return
    closing=true
    clearTimeout(debounce)
    if(link)link.leave()
    else send('leave')
    killTimer=setTimeout(()=>spawn('docker',['stop','-t','2',container],{stdio:'ignore'}),chrome?20000:6000)
  }
  let autoSpeak=true,selection=0
  input.on('line',async line=>{
    const text=line.trim(),cmd=text.toLowerCase()
    if(cmd==='leave')return stop()
    if(!chrome||closing)return
    if(cmd==='speech off'||cmd==='speech on'){
      autoSpeak=cmd==='speech on'
      if(!autoSpeak){clearTimeout(debounce);question=''}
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
        camera=name
        if(link)link.push(change)
        else initialCamera=change
        console.log('Requested camera',name)
      }catch(err){console.error('Camera unchanged:',clean(err.message))}
      return
    }
    if(cmd==='nod'){
      if(!link||camera==='orb')return console.log('Choose a portrait and wait for Chrome to connect.')
      return link.push({event:'nod'})
    }
    if(cmd.startsWith('say ')){
      if(!ready||busy)return console.log('Wait for admission and the current reply to finish.')
      if(text.length>604)return console.log('Maximum 600 characters.')
      clearTimeout(debounce);question=''
      busy=true
      send('say',text.slice(4).trim())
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
    running=flush(s,api,persist).then(()=>{
      if(s.previous && count!==s.lines.length){
        count=s.lines.length;console.log('Fewzen saved',count,'entries')
      }
      failed=false
    }).catch(e=>{failed=true;console.error('Sync pending:',clean(e.message))}).finally(()=>{running=null})
    return running
  }
  async function answer(question){
    if(closing||busy||!autoSpeak)return
    console.log('Question received. Preparing a reply…')
    busy=true;send('thinking')
    let text
    if(/sync status|transcript status/i.test(question)){
      text=local?'Local mode. No cloud sync.':'Fewzen has confirmed '+count+' entries.'+(failed?' A save is pending.':'')
    }else{
      try{text=await reply(question,s.lines)}
      catch(e){console.error(clean(e.message));text='I could not get a local response. Please try again.'}
    }
    if(!closing&&autoSpeak)send('say',text)
    else{
      busy=false
      link?.push({event:'idle'})
    }
  }
  let blocked=false,sessionError
  const timer=setInterval(sync,5000)
  let question=''
  try{
    for await(const raw of createInterface({input:child.stdout})){
      let e
      try{e=JSON.parse(raw)}catch{continue}
      if(chrome && e.event==='loaded' && !closing){
        try{
          link=await bridge(url,send,47831,media.event)
          link.push(initialCamera)
          initialCamera=null
        }catch(err){stop();throw err}
      }
      if(e.event==='audio'||e.event==='audioEnd'){link?.push(e);continue}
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
        console.log('Admitted silently. Say “Fewzen” before a question.')
      }
      if(e.event==='spoken')busy=false
      if(!['voice.text','user.message'].includes(e.event))continue
      e.timestamp='+'+Number(e.start).toFixed(3)+'s'
      if(!ingest(s,e))continue
      persist()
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
run().catch(e=>{console.error(clean(e.message));process.exitCode=1}).finally(()=>input.close())
