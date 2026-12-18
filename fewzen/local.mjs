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
  const url=(await ask('Google Meet link: ')).split('?')[0]
  if(!/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(url))throw Error('Use a standard Meet URL')
  console.log(local?'Local transcript only.':'Private draft in '+clean(w.company+' / '+w.name))
  if(await ask('Confirm everyone agrees to AI and transcription. Type JOIN: ')!=='JOIN')return
  const s=session(w.id,w.version),file=join(dir,s.id+'.json')
  const persist=()=>save(file,s)
  persist()
  console.log('Recovery file:',file,'\nType leave and press Return to stop. Admit Fewzen AI in Meet.')
  const container='fewzen-'+s.id
  const child=spawn('docker',['run','--rm','--init','--name',container,'-i','--shm-size=1g',
    '--mount','type=bind,src='+process.cwd()+'/fewzen/room,dst=/room,readonly',
    '--entrypoint','/app/.venv/bin/python','ghcr.io/joinly-ai/joinly:v0.5.4','-u','/room/worker.py'],
    {stdio:['pipe','pipe','inherit']})
  const exit=new Promise(resolve=>{
    child.once('error',()=>console.error('Could not start Docker'))
    child.once('close',resolve)
  })
  child.stdin.on('error',()=>{})
  child.stdin.write(url+'\n')
  let closing=false, ready=false, busy=false, running, failed=false, count=0, debounce, killTimer
  const send=(type,text)=>{if(child.stdin.writable)child.stdin.write(JSON.stringify({type,text})+'\n')}
  const stop=()=>{
    if(closing)return
    closing=true
    clearTimeout(debounce)
    send('leave')
    killTimer=setTimeout(()=>spawn('docker',['stop','-t','2',container],{stdio:'ignore'}),6000)
  }
  input.on('line',line=>{if(line.trim().toLowerCase()==='leave')stop()})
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
    if(closing||busy)return
    busy=true;send('thinking')
    let text
    if(/sync status|transcript status/i.test(question)){
      text=local?'Local mode. No cloud sync.':'Fewzen has confirmed '+count+' entries.'+(failed?' A save is pending.':'')
    }else{
      try{text=await reply(question,s.lines)}
      catch(e){console.error(clean(e.message));text='I could not get a local response. Please try again.'}
    }
    if(!closing)send('say',text)
  }
  const timer=setInterval(sync,5000)
  let question=''
  try{
    for await(const raw of createInterface({input:child.stdout})){
      let e
      try{e=JSON.parse(raw)}catch{continue}
      if(e.event==='joining')console.log('Requesting admission…')
      if(e.event==='ready'&&!closing){
        ready=true;busy=true
        console.log('Admitted. Say “Fewzen” before a question.')
        send('say','Hello, I am Fewzen AI. This meeting is being transcribed. Say Fewzen before a question.')
      }
      if(e.event==='spoken')busy=false
      if(!['voice.text','user.message'].includes(e.event))continue
      e.timestamp='+'+Number(e.start).toFixed(3)+'s'
      if(!ingest(s,e))continue
      persist()
      console.log(clean(s.lines.at(-1)))
      if(e.event==='user.message'&&!busy&&(question||wake.test(e.text))){
        question+=' '+e.text
        clearTimeout(debounce)
        debounce=setTimeout(()=>{void answer(question);question=''},950)
      }
    }
  }finally{
    clearInterval(timer);clearTimeout(debounce)
    if(!child.stdout.readableEnded)stop()
    const code=await exit
    closing=true;clearTimeout(killTimer)
    if(running)await running
    s.ended=true;persist();await sync()
    if(failed)throw Error('Sync incomplete. Use recovery after fixing access.')
    if(code!==0||!ready)throw Error('Meeting stopped. Check Docker, guest admission and the errors above.')
    console.log('Finished. '+s.lines.length+' entries retained locally.')
  }
}
run().catch(e=>{console.error(clean(e.message));process.exitCode=1}).finally(()=>input.close())
