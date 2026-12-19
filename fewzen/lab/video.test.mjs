import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {recording} from './video.mjs'

test('two spoken phrases keep their first picture and PCM aligned in the saved MP4',async()=>{
  const frame=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=s=160x90',
    '-frames:v','1','-c:v','mjpeg','-f','image2pipe','-']).toString('base64')
  const video=recording(true)
  for(const length of [960*18,960*12-250]){
    const wave=Float32Array.from({length},(_,i)=>.5*Math.sin(2*Math.PI*440*i/24000))
    video.begin(Buffer.from(wave.buffer))
    for(let i=0;i<length;i+=960)video.append(frame)
  }
  const input=await video.encode()
  const {streams}=JSON.parse(execFileSync('ffprobe',['-v','error','-count_frames',
    '-show_entries','stream=codec_type,start_time,nb_read_frames','-of','json','-'],{input}))
  assert.equal(streams.length,2)
  for(const stream of streams)assert.equal(Number(stream.start_time),0)
  assert.equal(Number(streams.find(s=>s.codec_type==='video').nb_read_frames),30)
  const audio=execFileSync('ffmpeg',['-v','error','-i','-','-map','0:a:0','-f','f32le','-'],{input})
  const samples=new Float32Array(audio.buffer,audio.byteOffset,audio.length/4)
  assert.ok(samples.subarray(0,120).some(s=>Math.abs(s)>.2),'AAC padding before speech')
})

test('refuse to encode a reply interrupted between phrases',()=>{
  const video=recording(true)
  video.begin(Buffer.alloc(960*4))
  assert.throws(()=>video.encode(),/Incomplete reply/)
})
