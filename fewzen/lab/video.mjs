// Reuse the exact JPEG patches and 24 kHz PCM played in the browser. Encode
// in memory, only after the portrait has finished producing the reply.
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'

const background=fileURLToPath(new URL('../../.fewzen-avatar/lab/relaxed-source.png',import.meta.url))

export function recording(fullFrame=false){
  const frames=[],audio=[]
  let samples=0,consumed=false
  return {
    id:randomUUID(),
    begin(pcm){
      if(consumed||samples+pcm.length/4>24000*60)throw Error('Reply too long')
      audio.push(pcm)
      samples+=pcm.length/4
    },
    append(jpeg){
      if(!consumed&&frames.length<1500)frames.push(Buffer.from(jpeg,'base64'))
    },
    encode(){
      if(consumed||!samples||frames.length!==Math.ceil(samples/960))throw Error('Incomplete reply')
      consumed=true
      return new Promise((resolve,reject)=>{
        const encoder=spawn('ffmpeg',['-nostdin','-loglevel','error',
          ...(fullFrame?[]:['-loop','1','-framerate','25','-i',background]),
          '-f','mjpeg','-framerate','25','-i','pipe:0',
          '-f','f32le','-ar','24000','-ac','1','-i','pipe:3',
          ...(fullFrame?['-map','0:v','-map','1:a']:
            ['-filter_complex','[0:v][1:v]overlay=256:0:shortest=1[v]','-map','[v]','-map','2:a']),
          '-c:v','libx264','-threads','3','-crf','14',
          '-preset','veryfast','-pix_fmt','yuv420p','-c:a','aac','-b:a','128k',
          // Wait for packet timestamps before writing the movie header. This
          // preserves the AAC encoder delay and H.264 composition offsets.
          '-movflags','+frag_keyframe+delay_moov+default_base_moof','-f','mp4','pipe:1'],
          {stdio:['pipe','pipe','ignore','pipe'],env:{PATH:process.env.PATH},timeout:45000})
        const parts=[]
        encoder.on('error',reject)
        encoder.stdout.on('data',chunk=>parts.push(chunk))
        encoder.on('close',code=>code===0&&parts.length?resolve(Buffer.concat(parts)):reject(Error('Video export failed')))
        for(const [pipe,buffers] of [[encoder.stdin,frames],[encoder.stdio[3],audio]]){
          pipe.on('error',reject)
          for(const bytes of buffers)pipe.write(bytes)
          pipe.end()
          buffers.length=0
        }
      })
    }
  }
}
