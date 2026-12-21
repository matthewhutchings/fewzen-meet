;(()=>{
  if(!/^#fewzen=\d{4,5}-[a-f0-9]{48}$/.test(location.hash))return
  const emit=(type,audio)=>window.postMessage({fewzenToLocal:{type,audio}},location.origin)
  const generator=new MediaStreamTrackGenerator({kind:'audio'})
  const mic=new MediaStream([generator])
  const writer=generator.writable.getWriter()
  const speech=[]
  let offset=0,endOfSpeech=false,level=0,ticks=0
  const canvas=document.createElement('canvas')
  canvas.width=960
  canvas.height=540
  const pen=canvas.getContext('2d')
  // Produce frames on the extension clock, even when Chrome hides the tab.
  const video=new MediaStreamTrackGenerator({kind:'video'})
  const videoWriter=video.writable.getWriter()
  const camera=new MediaStream([video])
  let portrait=null,listenOnly=false
  function selectCamera(cmd){
    if(cmd.listenOnly)listenOnly=true
    portrait?.bitmap?.close()
    portrait=null
    if(cmd.name==='orb')return emit('diagnostic','Camera orb')
    if(!['business','studio','relaxed'].includes(cmd.name) ||
       !Array.isArray(cmd.idle)||!cmd.idle.length||!Array.isArray(cmd.nod)||!cmd.nod.length)return
    portrait={...cmd,start:performance.now(),nodAt:-Infinity}
    decodeFrame(portrait)
  }
  async function decodeFrame(p){
    if(p.pending)return
    const now=performance.now()
    const nod=Math.floor((now-p.nodAt)*.015)
    const jpeg=nod<p.nod.length?p.nod[nod]:p.idle[Math.floor((now-p.start)*.015)%p.idle.length]
    if(p.last===jpeg)return
    p.pending=true
    try{
      const bytes=Uint8Array.from(atob(jpeg),c=>c.charCodeAt(0))
      const image=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}))
      if(p!==portrait)return image.close()
      if(!p.bitmap)emit('diagnostic','Camera '+p.name)
      p.bitmap?.close()
      p.bitmap=image
      p.last=jpeg
    }catch{
      if(p===portrait){
        selectCamera({name:'orb'})
        emit('diagnostic','Portrait failed. Using orb.')
      }
    }finally{p.pending=false}
  }
  function drawCamera(){
    if(portrait){
      decodeFrame(portrait)
      // Keep the previous frame while switching, without flashing the orb.
      if(!portrait?.bitmap)return
      pen.drawImage(portrait.bitmap,0,0,960,540)
    }else fewzenFrame(pen,960,540,performance.now()/900,level,thinking?'thinking':'')
    if(videoWriter.desiredSize>0){
      videoWriter.write(new VideoFrame(canvas,{timestamp:Math.round(performance.now()*1000)}))
        .catch(()=>emit('diagnostic','Camera frame delivery failed'))
    }
  }
  const tracks=new Set()
  const peers=new Set()
  const recorder=fewzenRecorder(emit,tracks)
  const remotePCM=new Float32Array(3200)
  let lastInput=-Infinity,quietUntil=0
  let heard=false,sendReady=false,admittedAt=0
  // Expose synthetic inputs even on Macs without a camera or microphone.
  const enumerate=navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices)
  const inputDevice=(kind,deviceId,label)=>({
    kind,deviceId,label,groupId:'fewzen',
    toJSON(){return {kind,deviceId,label,groupId:this.groupId}}
  })
  const camInfo=inputDevice('videoinput','fewzen-camera','Fewzen AI Camera')
  const micInfo=inputDevice('audioinput','default','Fewzen AI Microphone')
  navigator.mediaDevices.enumerateDevices=async()=>[
    micInfo,camInfo,...(await enumerate()).filter(d=>d.kind==='audiooutput')
  ]
  function virtualTrack(source){
    const track=source.getTracks()[0].clone()
    const info=source===camera?camInfo:micInfo
    const settings=track.getSettings.bind(track)
    const capabilities=track.getCapabilities.bind(track)
    const ids={deviceId:info.deviceId,groupId:info.groupId}
    Object.defineProperties(track,{
      label:{get:()=>info.label},
      getSettings:{value:()=>({...settings(),...ids,...(source===camera?
        {width:960,height:540,aspectRatio:16/9,frameRate:16}:
        {channelCount:1,sampleRate:48000})})},
      getCapabilities:{value:()=>({...capabilities(),...ids})}
    })
    tracks.add(track)
    return track
  }
  let active=false,started=false,closed=false,thinking=false
  // Only this launcher tab receives synthetic media. Never open physical devices.
  navigator.mediaDevices.getUserMedia=async constraints=>{
    if(closed)throw new DOMException('Fewzen stopped','NotAllowedError')
    const stream=new MediaStream()
    for(const source of [constraints.audio && mic,constraints.video && camera]){
      if(!source)continue
      if(source===camera)emit('diagnostic','Meet requested the virtual camera')
      stream.addTrack(virtualTrack(source))
    }
    return stream
  }
  const sources=new Map()
  async function listen(track){
    if(track.kind==='video')return recorder.watch(track)
    if(track.kind!=='audio'||sources.has(track.id))return
    // Chromium may not decode a remote WebRTC audio track until it has a sink.
    // The extension mutes the entire background tab before navigating to Meet.
    const sink=document.createElement('audio')
    sink.srcObject=new MediaStream([track])
    sink.autoplay=true
    sink.hidden=true
    document.documentElement.append(sink)
    sink.play().catch(()=>emit('diagnostic','Chrome blocked remote audio playback'))
    const reader=new MediaStreamTrackProcessor({track}).readable.getReader()
    const input={reader,buf:new Float32Array(16000),length:0}
    sources.set(track.id,input)
    try{
      while(!closed){
        const {value,done}=await reader.read()
        if(done)break
        try{
          if(!active)continue
          const data=new Float32Array(value.numberOfFrames)
          value.copyTo(data,{planeIndex:0,format:'f32-planar'})
          const ratio=value.sampleRate/16000
          for(let i=0;i<data.length && input.length<input.buf.length;i+=ratio){
            input.buf[input.length++]=data[Math.floor(i)]
          }
        }finally{value.close()}
      }
    }finally{sink.srcObject=null;sink.remove();sources.delete(track.id)}
  }
  function tick(){
    const samples=new Float32Array(480)
    let n=0
    while(speech.length && (sendReady||performance.now()-admittedAt>10000) && n<samples.length){
      const count=Math.min(samples.length-n,speech[0].length-offset)
      samples.set(speech[0].subarray(offset,offset+count),n)
      offset+=count
      n+=count
      if(offset===speech[0].length){speech.shift();offset=0}
    }
    if(!speech.length&&endOfSpeech){endOfSpeech=false;quietUntil=performance.now()+900;emit('played')}
    // Chrome's WebRTC audio adapter consumes 10 ms frames at 48 kHz.
    const now=Math.round(performance.now()*1000)
    for(let i=0;i<2;i++){
      const data=new Float32Array(480)
      for(let j=0;j<480;j++)data[j]=samples[i*240+(j>>1)]
      const frame=new AudioData({format:'f32-planar',sampleRate:48000,numberOfFrames:480,
        numberOfChannels:1,timestamp:now+i*10000,data})
      writer.write(frame).catch(()=>stop('Fewzen · Audio stopped'))
    }
    level=Math.max(level*.8,Math.min(1,Math.max(...samples)*4))
    if(++ticks%3===0)drawCamera()
    if(active){
      if(ticks%20===0&&performance.now()-admittedAt>4000){
        const time=performance.now()
        captions.poll(time,time-lastInput<3500||speech.length>0||time<quietUntil||thinking)
      }
      const mix=new Float32Array(320)
      for(const input of sources.values()){
        const used=Math.min(input.length,mix.length)
        for(let i=0;i<used;i++)mix[i]+=input.buf[i]
        input.buf.copyWithin(0,used,input.length)
        input.length-=used
      }
      if(mix.some(v=>Math.abs(v)>.01))lastInput=performance.now()
      if(!heard&&performance.now()-lastInput<100){
        heard=true
        emit('diagnostic','Incoming audio detected')
      }
      remotePCM.set(mix,((ticks-1)%10)*320)
      if(ticks%10===0)emit('pcm',btoa(String.fromCharCode(...new Uint8Array(remotePCM.buffer))))
      const combined=samples.slice()
      for(let i=0;i<combined.length;i++)
        combined[i]=Math.max(-1,Math.min(1,combined[i]+mix[Math.floor(i*2/3)]))
      recorder.write(combined)
    }
  }
  async function inspect(){
    let received=0,decoded=0,energy=0
    let micOn=false,camOn=false,audioPackets=0,videoPackets=0,remoteVideo=0
    for(const peer of peers){
      if(peer.signalingState==='closed'){peers.delete(peer);continue}
      for(const {track} of peer.getReceivers()){
        if(!track||track.readyState!=='live')continue
        if(track.kind==='video'&&!track.muted)remoteVideo++
        void listen(track)
      }
      for(const sender of peer.getSenders()){
        if(!sender.track?.enabled||sender.track.readyState!=='live')continue
        if(sender.track.kind==='audio')micOn=true
        if(sender.track.kind==='video')camOn=true
      }
      try{
        const stats=await peer.getStats()
        stats.forEach(stat=>{
          if(stat.type==='inbound-rtp'&&stat.kind==='audio'){
            received+=stat.packetsReceived||0
            decoded+=stat.totalSamplesReceived||0
            energy+=stat.totalAudioEnergy||0
          }
          if(stat.type!=='outbound-rtp')return
          if(stat.kind==='audio')audioPackets+=stat.packetsSent||0
          if(stat.kind==='video')videoPackets+=stat.packetsSent||0
        })
      }catch{}
    }
    if(closed)return
    recorder.scan()
    if(videoPackets>lastVideo && !videoConfirmed){
      videoConfirmed=true
      emit('diagnostic','Outgoing video packets detected')
    }
    if(performance.now()-admittedAt>8000 && !videoConfirmed && !videoWarning){
      videoWarning=true
      emit('diagnostic',find(/^camera problem/i)?'Meet reported a camera problem':'No outgoing video packets detected')
    }
    lastVideo=videoPackets
    if(micOn&&audioPackets>0&&!sendReady){
      sendReady=true
      emit('diagnostic','Microphone sending packets')
    }
    if(!listenOnly&&!sendReady&&performance.now()-admittedAt>10000)
      emit('diagnostic','No outgoing microphone packets. Check the Meet microphone.')
    if(ticks-lastReport>250||lastReport===0){
      lastReport=ticks
      if(!heard)emit('diagnostic','Inbound audio '+received+' packets, '+decoded+' samples, energy '+energy.toFixed(5))
      emit('diagnostic','Audio out '+audioPackets+' packets, video out '+videoPackets+' packets, audio in '+sources.size+' tracks, video in '+remoteVideo+' tracks, camera '+(camOn?'on':'off'))
    }
  }
  let lastReport=0,lastVideo=0,videoConfirmed=false,videoWarning=false
  const Peer=window.RTCPeerConnection
  window.RTCPeerConnection=class extends Peer{
    constructor(...args){
      super(...args)
      peers.add(this)
      this.addEventListener('track',e=>listen(e.track))
    }
  }
  const panel=document.createElement('button')
  panel.style.cssText='position:fixed;top:14px;left:14px;z-index:2147483647;background:#063b35;color:white;padding:14px 20px;border:2px solid #50e8bc;border-radius:20px;font:600 15px system-ui;cursor:pointer'
  panel.textContent='Fewzen · Connecting…'
  function mount(){
    document.documentElement.append(panel)
    history.replaceState(history.state,'',location.pathname+location.search)
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true})
  else mount()
  const find=rx=>[...document.querySelectorAll('button,[role=button]')].find(el=>
    el!==panel && el.getClientRects().length && !el.disabled && el.getAttribute('aria-disabled')!=='true' &&
    [el.ariaLabel,el.innerText].some(s=>s&&rx.test(s.trim().replace(/\s+/g,' '))))
  const captions=fewzenCaptions(emit,find)
  const leaveButton=()=>find(/^leave (call|meeting)/i)
  async function stop(message,click=true){
    if(closed)return
    closed=true
    portrait?.bitmap?.close()
    portrait=null
    for(const input of sources.values())input.reader.cancel()
    clearInterval(check)
    panel.textContent=message
    captions.flush()
    await recorder.stop()
    // The relay closes only this tab after it delivers the final media batch.
    if(click)setTimeout(()=>leaveButton()?.click(),3000)
    for(const track of tracks)track.stop()
    videoWriter.close()
    video.stop()
    writer.close()
    generator.stop()
    emit('leave')
  }
  const join=fewzenJoin(emit)
  let prejoinCamera=false,missing=0,micAttempted=false,camAttempted=false
  const check=setInterval(()=>{
    if(!started||!document.body)return
    if(listenOnly)find(/^(turn off microphone|mute microphone)/i)?.click()
    if(leaveButton()){
      missing=0
      if(!active){
        active=true
        admittedAt=performance.now()
        panel.textContent='Fewzen AI · Recording · Stop'
        emit('ready')
      }
      if(performance.now()-admittedAt<8000){
        if(!listenOnly&&!micAttempted){
          const btn=find(/^(turn on microphone|unmute microphone)/i)
          if(btn){micAttempted=true;btn.click()}
        }
        if(!camAttempted){
          const btn=find(/^(turn on camera|start video)/i)
          if(btn){camAttempted=true;btn.click()}
        }
      }
      void inspect()
    }else if(active){
      if(++missing>=8)stop('Fewzen · Call ended',false)
    }else if(/you (can['’]t|cannot) join this video call/i.test(document.body.innerText)){
      emit('blocked')
      stop('Fewzen · Access denied',false)
    }else{
      if(!prejoinCamera){
        const cameraButton=find(/^(turn on camera|start video)/i)
        if(cameraButton){prejoinCamera=true;cameraButton.click();return}
      }
      const action=join()
      if(action==='alongside')panel.textContent='Fewzen · Joining alongside you · Stop'
      if(action==='requested')panel.textContent='Fewzen · Waiting for Meet · Stop'
    }
  },500)
  panel.onclick=e=>{if(e.isTrusted && started)stop('Fewzen · Stopped')}
  window.addEventListener('message',e=>{
    const cmd=e.data?.fewzenCommand
    if(e.source!==window||!cmd||closed)return
    if(cmd.event==='connected'&&!started){
      started=true

      panel.textContent='Fewzen · Joining · Stop'
    }
    if(cmd.event==='leave'||cmd.event==='disconnected')return stop('Fewzen · Disconnected')
    if(cmd.event==='silent'){
      listenOnly=true
      speech.length=0
      offset=0
      endOfSpeech=false
      thinking=false
      return
    }
    if(cmd.event==='camera')return selectCamera(cmd)
    if(cmd.event==='nod'&&portrait)portrait.nodAt=performance.now()
    if(cmd.event==='tick')return tick()
    if(!active||listenOnly)return
    if(cmd.event==='idle')thinking=false
    if(cmd.event==='thinking'){
      thinking=true
      if(portrait)portrait.nodAt=performance.now()
    }
    if(cmd.event==='audio'){
      thinking=false
      const pcm=new Float32Array(Uint8Array.from(atob(cmd.audio),c=>c.charCodeAt(0)).buffer)
      speech.push(pcm)
    }
    if(cmd.event==='audioEnd')endOfSpeech=true
  })
})()
