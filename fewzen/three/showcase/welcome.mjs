import {copyFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {analyse,timeline} from '../speech.mjs'
import {faceMuscles} from '../muscles.mjs'
import {shape} from '../portrait.mjs'

// Use the final mastered track and the phoneme timings from the same take.
export function welcomeTrack(jobs,base){
  const folder=join(jobs,'gen_890a14df-c8cf-4764-9278-b4942444019f')
  const rows=JSON.parse(readFileSync(join(folder,'timing.json'),'utf8'))
  const audio=join(folder,'narration.m4a')
  copyFileSync(audio,join(base,'welcome.m4a'))
  const pcm=execFileSync('ffmpeg',['-loglevel','error','-i',audio,'-ar','24000','-ac','1','-f','f32le','-'],{maxBuffer:8000000})
  const at=timeline(rows,analyse(new Float32Array(pcm.buffer,pcm.byteOffset,pcm.length/4),24000))
  const cues=rows.map(r=>[r.reply,r.line.replace('three D','3D')])
  const fps=60,frames=[]
  const controls={...shape,...faceMuscles,
    tongueUp:s=>s.tongue.lift,tongueForward:s=>s.tongue.forward,
    tongueDorsum:s=>s.tongue.dorsum,tongueGroove:s=>s.tongue.groove,
    accent:s=>s.brows.lift,nod:s=>s.nod}
  delete controls.orbicularisOculi
  for(let i=0;i<pcm.length/4/24000*fps;i++){
    const state=at(i/fps+.065)
    state.smile=.135*(1-.45*state.shape[1])*(1-.4*state.shape[5])
    state.cheek=state.smile
    frames.push(Object.values(controls).map(fn=>Math.round(fn(state)*1000)/1000))
  }
  return {cues,fps,frames,keys:Object.keys(controls)}
}
