import {createServer} from 'node:http'
import {randomBytes} from 'node:crypto'
import {recording} from '../lab/video.mjs'
import {worker} from '../lab/runs.mjs'
import {spawn} from 'node:child_process'
import {readFile,access,writeFile,rename} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {checkModel,reply} from '../brain.mjs'

const local = fileURLToPath(new URL('../../.fewzen-avatar/',import.meta.url))
const orb = await readFile(new URL('../room/orb.js',import.meta.url))
const page = await readFile(new URL('index.html',import.meta.url))
const host = '127.0.0.1'
let origin, working=false, workspace, token, clip
const framing=process.argv.includes('--body')?'body':'close'
const continuous=framing==='body'||process.argv.includes('--continuous')

const lab=local+'lab/'
const hear=worker(local+'env/bin/python','recognise.py')
const kokoro=worker(lab+'venv/bin/python','voices.py')
let qwen
const ready=await Promise.all(['performance-ready','oral-v1.npz'].map(f=>access(lab+f))).then(()=>true,()=>false)
const learned=ready&&await access(lab+'mouth-model/materials.npz').then(()=>true,()=>false)
const engines=new Map([['performance','live']])
if(learned){
  engines.set('trained','trained mouth')
  engines.set('adaptive','adaptive mouth')
  if(await access(lab+'mouth-model/restoration.pt').then(()=>true,()=>false)){
    engines.set('stable','stable detail')
    engines.set('restore','restored detail')
  }
}
const selected=process.env.FEWZEN_TRAINED_MOUTH==='1'?'trained':process.env.FEWZEN_TRAINED_MOUTH
const defaultMouth=engines.has(selected)?selected:'performance'
const perform=ready?worker(local+'env/bin/python','live_portrait.py'):null
const initial=['business','studio','relaxed'].includes(process.env.FEWZEN_CAMERA)?process.env.FEWZEN_CAMERA:'relaxed'
if(perform){
  const warm=continuous?{name:'relaxed',warm:true,mouth:'continuous',framing,phase:'wait',age:0,step:0,view:'warm'}:
    {name:initial,warm:true,mouth:defaultMouth}
  void perform(warm,()=>{}).catch(()=>console.warn('Portrait warm-up failed.'))
}
void kokoro({text:'Ready.',voice:'fable',speed:1},()=>{}).catch(()=>console.warn('Voice warm-up failed.'))

async function optionalReport(name){
  try{return JSON.parse(await readFile(lab+name+'.json','utf8'))}
  catch(e){if(e.code==='ENOENT')return {};throw e}
}
let writing=Promise.resolve()
function rate(key,value){
  const save=writing.then(async()=>{
    const ratings=await optionalReport('ratings')
    if(value===null)delete ratings[key]
    else ratings[key]=value
    await writeFile(lab+'ratings.tmp',JSON.stringify(ratings),{mode:0o600})
    await rename(lab+'ratings.tmp',lab+'ratings.json')
  })
  writing=save.catch(()=>{})
  return save
}

const files=new Map(['motion.js','player.js','workspace.js','scene.js'].map(name=>['/'+name,new URL('../lab/'+name,import.meta.url)]))

const server=createServer(async(req,res)=>{
  function send(code,data,type='text/plain'){
    res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; object-src 'none'",
      'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'})
    res.end(data)
  }
  if('http://'+req.headers.host!==origin) return send(403,'Forbidden')
  if(workspace&&req.method==='POST'&&req.headers.authorization!=='Bearer '+token)return send(403,'Open the private link from Terminal.')
  if(req.method==='GET'){
    try{
      if(files.has(req.url))return send(200,await readFile(files.get(req.url)),'text/javascript')
      if(req.url==='/evaluation')return send(200,await readFile(lab+'mouth-model/theval/index.html'),'text/html; charset=utf-8')
      if(ready&&/^\/(business|studio|relaxed)-source\.png$/.test(req.url))
        return send(200,await readFile(lab+req.url.slice(1)),'image/png')
      if(['/business-daniel-1-neural.mp4','/rehearsal.mp4','/mouth-review.mp4','/fable-rehearsal.mp4',
        '/flashhead-comparison.mp4','/trained-review.mp4','/trained-pro.mp4','/trained-rehearsal.mp4',
        '/stable-review.mp4','/stable-rehearsal.mp4','/restore-review.mp4','/restore-rehearsal.mp4',
        '/chuckle-review.mp4','/chuckle-rehearsal.mp4',
        '/adaptive-review.mp4','/adaptive-pro.mp4','/adaptive-rehearsal.mp4','/adaptive-blind.mp4'].includes(req.url))
        return send(200,await readFile(lab+req.url.slice(1)),'video/mp4')
      if(req.url==='/results.json'){
        const [report,ratings,quality]=await Promise.all(['results','ratings','speech_quality'].map(optionalReport))
        return send(200,JSON.stringify({...report,ratings,quality}),'application/json')
      }
      if(/^\/(business|studio|relaxed)(-base)?\.jpg$/.test(req.url))return send(200,await readFile(lab+req.url.slice(1)),'image/jpeg')
      if(/^\/samples\/(mac|meet|george|daniel|lewis|fable|ryan|aiden)-[012]\.wav$/.test(req.url))
        return send(200,await readFile(lab+req.url.slice(1)),'audio/wav')
    }catch{return send(404,'Lab assets unavailable')}
  }
  if(req.method==='GET' && req.url==='/orb.js')return send(200,orb,'text/javascript')
  if(req.url==="/favicon.ico")return send(204,"")
  if(req.method==='GET' && req.url==='/'){
    let html=page.toString()
    if(workspace)html=html.replace('<html lang="en">','<html lang="en" class="workspace">')
      .replace('<!-- workspace -->',(continuous?'<script src="/scene.js"></script>':'')+'<script src="/workspace.js"></script>')
    for(const file of ['fable-rehearsal.mp4','rehearsal.mp4','business-daniel-1-neural.mp4']){
      if(await access(lab+file).then(()=>true,()=>false)){
        html=html.replace('id="neural" hidden','id="neural"').replace('/demo.mp4','/'+file)
        break
      }
    }
    if(await access(lab+'mouth-review.mp4').then(()=>true,()=>false))
      html=html.replace('id="review" hidden','id="review"')
    if(await access(lab+'flashhead-comparison.mp4').then(()=>true,()=>false))
      html=html.replace('id="flashReview" hidden','id="flashReview"')
    if(await access(lab+'trained-review.mp4').then(()=>true,()=>false))
      html=html.replace('id="trainedReview" hidden','id="trainedReview"')
    if(await Promise.all(['adaptive-review.mp4','adaptive-blind.mp4'].map(path=>access(lab+path))).then(()=>true,()=>false))
      html=html.replace('id="adaptiveReview" hidden','id="adaptiveReview"')
    if(await access(lab+'restore-review.mp4').then(()=>true,()=>false))
      html=html.replace('id="restoreReview" hidden','id="restoreReview"')
    if(await Promise.all(['stable-review.mp4','stable-rehearsal.mp4'].map(path=>access(lab+path))).then(()=>true,()=>false))
      html=html.replace('id="stableReview" hidden','id="stableReview"')
    if(await Promise.all(['chuckle-review.mp4','chuckle-rehearsal.mp4'].map(path=>access(lab+path))).then(()=>true,()=>false))
      html=html.replace('id="chuckleReview" hidden','id="chuckleReview"')
    if(await access(lab+'mouth-model/theval/index.html').then(()=>true,()=>false))
      html=html.replace('id="evaluation" hidden','id="evaluation"').replace('id="stableResults" hidden','id="stableResults"')
    if(ready){
      const choices=[...engines].map(([key,label])=>'<option value="'+key+'"'+(defaultMouth===key?' selected':'')+'>Neural · '+label+'</option>')
      html=html.replace('<!-- live -->',choices.join(''))
    }
    return send(200,html,'text/html; charset=utf-8')
  }
  if(req.method==='GET' && /^\/(business|studio|relaxed)-(idle|nod)\.mp4$/.test(req.url)){
    try{return send(200,await readFile(local+'wide/'+req.url.slice(1)),'video/mp4')}
    catch{return send(404,'Render this clip first')}
  }
  const portrait=perform&&/^\/perform\/(business|studio|relaxed)$/.exec(req.url)
  const paths=workspace?['/ask','/listen','/speak','/info','/prepare','/video']:['/ask','/listen','/speak','/rate']
  if(req.method!=='POST'||req.headers.origin!==origin||(!portrait&&!paths.includes(req.url)))
    return send(403,'Forbidden')
  if(workspace&&portrait&&portrait[1]!=='relaxed')return send(403,'Private practice uses Relaxed.')
  const conversation=['/ask','/listen'].includes(req.url)
  if(conversation&&working)return send(429,'Finish the current turn first.')
  if(conversation)working=true
  try{
    const chunks=[]
    let size=0
    for await(const chunk of req){
      size+=chunk.length
      if(size>4000000)return send(413,'Recording too long.')
      chunks.push(chunk)
    }
    let body=Buffer.concat(chunks)
    if(workspace&&req.url==='/info')return send(200,JSON.stringify(continuous?{...workspace.info,framing,study:true}:workspace.info),'application/json')
    if(workspace&&req.url==='/prepare'){
      workspace.prepare(body.toString())
      return send(204,'')
    }
    if(workspace&&req.url==='/video'){
      if(!clip||clip.id!==body.toString())return send(409,'This clip has expired.')
      const current=clip
      clip=null
      return send(200,await current.encode(),'video/mp4')
    }
    if(req.url==='/rate'){
      const {key,value}=JSON.parse(body)
      if(typeof key!=='string'||!/^([012]-(mac|meet|george|daniel|lewis|fable|ryan|aiden)|mouth-(old|rig|live|flashhead|control|trained|fixed|adaptive)-(lips|teeth|tongue))$/.test(key)||
        ![null,1,2,3,4,5].includes(value))return send(400,'Invalid rating')
      await rate(key,value)
      return send(200,'Saved')
    }
    if(portrait){
      const scene=continuous&&workspace
      const step=Number(req.headers['x-fewzen-step'])
      const age=Number(req.headers['x-fewzen-age'])
      const view=req.headers['x-fewzen-view']
      const phase=req.headers['x-fewzen-phase']
      const shot=req.headers['x-fewzen-framing']??framing
      if(scene&&(!['close','body','warm'].includes(shot)||!['wait','listen','think','nod','ack','speak'].includes(phase)||
        ![step,age].every(n=>Number.isSafeInteger(n)&&n>=0&&n<100000000)||
        !/^[a-f0-9-]{36}$/.test(view)))return send(400,'Invalid camera control')
      const listening=scene&&phase!=='speak'
      let phones=[]
      if(req.headers['content-type']==='application/x-fewzen-pcm'){
        if(body.length<4)return send(400,'Missing timing data')
        const length=body.readUInt32LE()
        if(length>80000||length+4>body.length)return send(400,'Invalid timing data')
        phones=JSON.parse(body.subarray(4,length+4))
        body=body.subarray(length+4)
        if(!Array.isArray(phones)||phones.length>1600||phones.some(p=>!Array.isArray(p)||p.length!==2||
          typeof p[0]!=='string'||!Number.isFinite(p[1])))return send(400,'Invalid sounds')
      }
      if(listening?body.length!==0:!body.length||body.length%4)return send(400,'Invalid PCM audio')
      const mouth=req.headers['x-fewzen-mouth']||'performance'
      if(!engines.has(mouth))return send(400,'Unknown mouth setting')
      const capture=workspace&&!listening&&clip&&clip.id===req.headers['x-fewzen-reply']?clip:null
      if(workspace&&!listening&&!capture)return send(409,'This reply has expired.')
      capture?.begin(body)
      const cancel=new AbortController()
      res.on('close',()=>cancel.abort())
      res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'})
      const motion=scene?{step,age,view,phase,count:60,mouth:'continuous',framing:shot}:{mouth}
      await perform({name:portrait[1],audio:body.toString('base64'),phones,...motion},data=>{
        capture?.append(data.frame)
        if(!res.destroyed)res.write(JSON.stringify(data)+'\n')
      },cancel.signal)
      return res.end()
    }
    if(req.url==='/listen'){
      let words=''
      await hear({audio:body.toString('base64')},data=>words=data.text)
      return words?send(200,words):send(422,'No speech detected. Try again.')
    }
    if(req.url==='/speak'){
      const {text,voice,speed}=JSON.parse(body)
      if(!['george','daniel','lewis','fable','aiden'].includes(voice)||typeof text!=='string'||
         !text.trim()||text.length>550||!Number.isFinite(speed)||speed<.8||speed>1.2)return send(400,'Invalid speech settings')
      const engine=voice==='aiden'?(qwen??=worker(lab+'venv/bin/python','aiden.py')):
        kokoro
      res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'})
      await engine({text,voice,speed},data=>res.write(JSON.stringify(data)+'\n'))
      return res.end()
    }
    const {question,history,ticket}=JSON.parse(body)
    if(typeof question!=='string'||!question.trim()||!Array.isArray(history)||history.some(x=>typeof x!=='string'))
      return send(400,'Invalid turn')
    if(workspace){
      clip=null
      const result=await workspace.answer(question,history,ticket)
      clip=recording(continuous)
      return send(200,JSON.stringify({...result,id:clip.id}),'application/json')
    }
    // The ordinary rehearsal has no workspace or tools.
    send(200,await reply(question,history))
  }catch(e){
    if(res.headersSent)return res.end('{"error":true}\n')
    if(workspace&&req.url==='/ask')return send(502,'Cannot answer. Check workspace access and local Qwen, or try a task count.')
    if(workspace&&req.url==='/video')return send(500,'Video export failed. Check FFmpeg.')
    send(500,req.url==='/listen'?'Could not transcribe. Try typing.':'Check Ollama and qwen3:8b, then try again.')
  }finally{if(conversation)working=false}
})
export function startPreview(session){
  if(server.listening)throw Error('Preview already started')
  workspace=session
  token=session?randomBytes(24).toString('hex'):null
  server.listen(session?0:Number(process.env.FEWZEN_LAB_PORT || 0),host,()=>{
    origin='http://'+host+':'+server.address().port
    const url=origin+'/#'+(token||process.env.FEWZEN_CAMERA||'relaxed')
    console.log('Fewzen local preview — '+url+'   •   Ctrl+C to stop')
    if(!process.argv.includes('--no-open'))spawn('open',['-a','Google Chrome',url])
    checkModel().then(()=>fetch('http://127.0.0.1:11434/api/generate',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
      body:JSON.stringify({model:'qwen3:8b',stream:false,keep_alive:'15m',
        ...(session?{think:false,prompt:'Say ready.',options:{num_ctx:4096,num_predict:2}}:{options:{num_ctx:4096}})})
    })).catch(()=>console.warn('Start Ollama with qwen3:8b for conversation.'))
  })
}
if(process.argv[1]===fileURLToPath(import.meta.url))startPreview()
