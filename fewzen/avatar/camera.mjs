import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'

const run=promisify(execFile)
export const cameras=['orb','business','studio','relaxed']

// The paired Meet tab can be hidden. Feed independent frames to its existing
// extension clock so Chrome cannot suspend an offscreen video element.
async function frames(name,action){
  const path=fileURLToPath(new URL('../../.fewzen-avatar/wide/'+name+'-'+action+'.mp4',import.meta.url))
  const {stdout}=await run('ffmpeg',['-v','error','-i',path,'-an','-vf','fps=15,scale=960:540',
    '-c:v','mjpeg','-q:v','4','-f','image2pipe','pipe:1'],{encoding:'buffer',maxBuffer:18000000})
  const result=[]
  let start=0
  const endMarker=Buffer.from([255,217])
  while(start<stdout.length){
    const end=stdout.indexOf(endMarker,start)
    if(end<0||stdout.readUInt16BE(start)!==0xffd8)throw Error('Invalid camera frame')
    result.push(stdout.toString('base64',start,end+2))
    start=end+2
  }
  if(!result.length)throw Error('Empty camera clip')
  return result
}

export async function cameraCommand(name){
  if(!cameras.includes(name))throw Error('Choose '+cameras.join(', '))
  if(name==='orb')return {event:'camera',name}
  const [idle,nod]=await Promise.all([frames(name,'idle'),frames(name,'nod')])
  return {event:'camera',name,idle,nod}
}
