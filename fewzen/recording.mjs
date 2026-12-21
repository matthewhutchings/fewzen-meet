import {openSync,closeSync,writeSync,unlinkSync,renameSync} from 'node:fs'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
const exec=promisify(execFile)
const flags=['-nostdin','-v','error','-n']

export function recording(base,onError=()=>{}){
  const raw=base+'.s16le',silent=base+'.video.mkv',audio=base+'.m4a',video=base+'.mp4'
  let fd,encoder,exit,seq=0,failed=false,complete=false,lastStatus=''
  function fail(message){
    if(!failed)onError()
    if(!failed)console.error('Recording issue:',message)
    failed=true
  }
  function start(){
    fd=openSync(raw,'wx',0o600)
    encoder=spawn('ffmpeg',[...flags,'-f','mjpeg','-framerate','10','-i','pipe:0',
      '-c:v','libx264','-preset','veryfast','-crf','22','-pix_fmt','yuv420p','-g','20',silent],
      {stdio:['pipe','ignore','inherit']})
    exit=new Promise(resolve=>{
      encoder.once('error',e=>{fail(e.message);resolve(-1)})
      encoder.once('close',resolve)
    })
    encoder.stdin.on('error',e=>fail(e.message))
    console.log('Recording audio and video locally:',base)
  }
  function event(e){
    if(e.type==='diagnostic'){
      const status=String(e.audio).replace(/[^a-zA-Z0-9 ,.:/-]/g,'').slice(0,180)
      if(status!==lastStatus)console.log('Meet media · '+status)
      lastStatus=status
    }
    if(e.type==='recordError')fail('Could not capture a frame in Chrome.')
    if(e.type==='recordEnd')complete=e.audio===seq
    if(e.type!=='record')return
    try{
      const {seq:index,pcm,image}=e.audio
      if(!Number.isSafeInteger(index)||index<seq||typeof image!=='string'||image.length>2000000||
        typeof pcm!=='string'||pcm.length!==6400)throw Error('Invalid recording chunk')
      const data=Buffer.from(pcm,'base64'),frame=Buffer.from(image,'base64')
      if(frame.readUInt16BE()!==0xffd8||data.length!==4800)throw Error('Invalid media data')
      if(index!==seq)fail('Gap in recording frames')
      if(fd===undefined)start()
      seq=index+1
      for(let n=0;n<data.length;)n+=writeSync(fd,data,n,data.length-n)
      if(encoder.stdin.writableLength>32000000)throw Error('Video encoder is falling behind')
      encoder.stdin.write(frame)
    }catch(err){fail(err.message)}
  }
  async function finish(){
    if(fd===undefined){fail('No media frames received. Check the extension version.');return}
    closeSync(fd)
    encoder.stdin.end()
    if(!complete||failed)fail('Recording interrupted. Saving the available media.')
    console.log('Saving video and audio…')
    try{
      await exec('ffmpeg',[...flags,'-f','s16le','-ar','24000','-ac','1','-i',raw,
        '-c:a','aac','-b:a','96k',base+'.partial.m4a'])
      renameSync(base+'.partial.m4a',audio)
      console.log('Audio:',audio)
      if(await exit!==0)throw Error('Video encoder stopped before completing the recording')
      await exec('ffmpeg',[...flags,'-i',silent,'-i',audio,'-map','0:v:0','-map','1:a:0',
        '-c','copy','-movflags','+faststart',base+'.partial.mp4'])
      renameSync(base+'.partial.mp4',video)
      console.log('Video:',video)
      if(complete&&!failed){unlinkSync(raw);unlinkSync(silent)}
    }catch(error){
      fail('Conversion failed. Keeping intermediate files.')
      console.error(base,error.stderr||error.message)
    }
  }
  return {event,finish}
}
