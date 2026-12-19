import {spawn,execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {mkdirSync,writeFileSync,existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const image='ghcr.io/joinly-ai/joinly:v0.5.4'
const volume='type=volume,src=fewzen-meet-google,dst=/profile'
const marker=join(homedir(),'Library','Application Support','Fewzen Meet Local','signed-in')
export const signedIn=()=>existsSync(marker)
export const profileArgs=['--mount',volume,'--hostname','fewzen-browser','-e','FEWZEN_PROFILE=1']
function login(){
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim()
  docker('run','--rm','--network','none','--user','0','--mount',volume,
    '--entrypoint','chown',image,'1001:1001','/profile')
  const password=randomBytes(6).toString('base64url')
  const name='fewzen-signin'
  const child=spawn('docker',['run','--rm','--init','-i','--name',name,...profileArgs,
    '--shm-size=1g','-p','127.0.0.1::5900',
    '--mount','type=bind,src='+process.cwd()+'/fewzen/room,dst=/room,readonly',
    '--entrypoint','/app/.venv/bin/python',image,'-u','/room/account.py'],
    {stdio:['pipe','pipe','inherit']})
  child.stdin.on('error',()=>{})
  child.stdin.write(password+'\n')
  let done=false
  const lines=createInterface({input:child.stdout})
  lines.on('line',line=>{
    if(line!=='READY')return
    const address=docker('port',name,'5900/tcp')
    if(!/^127\.0\.0\.1:\d+$/.test(address))throw Error('Expected local Screen Sharing port')
    console.log('Temporary Screen Sharing password:',password)
    console.log('In Chromium, sign in to your Fewzen Google account and complete verification.')
    console.log('Skip saving your password. Once Meet shows the right account, close Chromium with Ctrl+W, then press Return here.')
    console.log('Press Ctrl+C to cancel. Sign-in closes after 15 minutes.')
    const terminal=createInterface({input:process.stdin,output:process.stdout})
    terminal.once('line',()=>{done=true;child.stdin.end('done\n');terminal.close()})
    terminal.on('SIGINT',()=>{child.stdin.end();terminal.close()})
    terminal.on('close',()=>{if(!done)child.stdin.end()})
    child.once('close',()=>terminal.close())
    execFileSync('open',['vnc://'+address])
  })
  child.on('close',code=>{
    if(code!==0||!done){console.error('Sign-in did not finish. Retry option 6.');process.exitCode=1;return}
    mkdirSync(join(marker,'..'),{recursive:true,mode:0o700})
    writeFileSync(marker,'enabled\n',{mode:0o600})
    console.log('Profile saved. Options 1 and 2 will use it. Meet will check your login when you join.')
  })
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)login()
