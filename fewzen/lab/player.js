// Shared playback clock for streamed audio, neural poses and controlled comparisons.
const labPlayer=(()=>{
  const el=id=>document.getElementById(id)
  const canvas=el('talking'),ctx=canvas.getContext('2d')
  const layers=new Map()
  let active,context,current=0,sources=[],report,poseFrame,mode,wasPlaying=false
  function prime(){
    context??=new AudioContext({sampleRate:24000})
    return context.resume()
  }
  function trackPauses(stream,acknowledge){
    // Read the same microphone already opened by Start talking. Keep its
    // amplitude envelope in this tab and disconnect as soon as recording ends.
    const src=context.createMediaStreamSource(stream),meter=context.createAnalyser()
    meter.fftSize=1024
    const wave=new Float32Array(meter.fftSize)
    src.connect(meter)
    let spoken=0,silent=0,peak=.025,wait=0,last=performance.now()
    const timer=setInterval(()=>{
      const now=performance.now(),step=Math.min(85,now-last)
      last=now
      meter.getFloatTimeDomainData(wave)
      let power=0
      for(const v of wave)power+=v*v
      const rms=Math.sqrt(power/wave.length)
      peak=Math.max(.025,rms,.98*peak)
      if(rms>Math.max(.008,peak*.13)){
        spoken+=step
        silent=0
      }else silent+=step
      if(spoken>=680&&silent>=145&&now>=wait){
        acknowledge()
        wait=now+2900
        spoken=0
      }
      if(silent>800)spoken=0
    },40)
    return ()=>{clearInterval(timer);src.disconnect();meter.disconnect()}
  }
  function stop(){
    active?.abort()
    active=null
    current++
    for(const s of sources)s.stop()
    sources=[]
    cancelAnimationFrame(poseFrame)
    if(!window.workspaceLab?.scene)canvas.hidden=true
    wasPlaying=false
    el('stopAudio').disabled=true
    el('audition').disabled=false
  }
  function prepare(name){
    mode=name
    if(name==='orb'||layers.has(name))return
    const pair=[name+'-base',name].map(key=>{
      const img=new Image()
      img.src='/'+key+'.jpg'
      return img
    })
    if(el('motion').querySelector('[value=performance]')){
      const photo=new Image()
      photo.src='/'+name+'-source.png'
      pair.push(photo)
    }
    layers.set(name,pair)
  }
  function paint(buf,t,phones,method,elapsed){
    if(mode==='orb')return
    const [base,atlas]=layers.get(mode)
    if(!atlas.naturalWidth||!base.naturalWidth)return
    const level=speechLevel(buf.getChannelData(0),t,buf.sampleRate)
    const parts=speechPose(t,phones,level,method,elapsed)
    ctx.drawImage(base,0,0)
    let total=0
    for(const [row,col,w] of parts){
      total+=w
      ctx.globalAlpha=w/total
      ctx.drawImage(atlas,col*352,row*416,352,416,336,0,352,416)
    }
    ctx.globalAlpha=1
    canvas.hidden=false
  }
  async function* chunks(response){
    if(!response.ok)throw Error(await response.text())
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
    let pending=''
    try{
      while(true){
        const {value,done}=await reader.read()
        if(done)break
        pending+=value
        const lines=pending.split('\n')
        pending=lines.pop()
        for(const line of lines){
          const chunk=JSON.parse(line)
          if(chunk.error)throw Error('Local model failed')
          yield chunk
        }
      }
      if(pending)throw Error('Interrupted stream')
    }finally{reader.releaseLock()}
  }

  function bytes(value){
    return Uint8Array.from(atob(value),c=>c.charCodeAt(0))
  }
  const picture=packet=>createImageBitmap(new Blob([bytes(packet.frame)],{type:'image/jpeg'}))

  async function play(request,start=performance.now(),trace){
    stop()
    const id=current
    const controller=new AbortController()
    const {signal}=controller
    active=controller
    el('stopAudio').disabled=false
    el('audition').disabled=true
    const meter=el('latency')
    meter.textContent=request.sample?'Loading comparison…':'Generating speech…'
    const audioOnly=request.sample&&el('blind').checked
    const method=el('motion').value
    const neural=mode!=='orb'&&!audioOnly&&['performance','trained','adaptive','restore','stable'].includes(method)
    for(const video of document.querySelectorAll('details video'))video.pause()
    let next=0,ended=false,frames=[],stalls=0,first=null,previous,painted=0,pictures=0
    const release=f=>f.images?.forEach(img=>img.close())
    const scene=trace?.scene
    let complete=false
    signal.addEventListener('abort',()=>{
      frames.forEach(release)
      scene?.finish(complete)
      if(!complete&&!ended)trace?.cancel()
    },{once:true})
    function tick(){
      if(id!==current)return
      const output=context.getOutputTimestamp?.()
      const t=output?.performanceTime>0 ? output.contextTime : context.currentTime
      while(frames.length&&t>=frames[0].end)release(frames.shift())
      if(!frames.length&&ended){
        if(pictures)meter.textContent+=' · '+painted+'/'+pictures+' frames'
        if(stalls)meter.textContent+=' · '+stalls+' gaps'
        trace?.mark({painted,pictures,stalls,finishedMs:Math.round(performance.now()-start)})
        complete=true
        stop()
        return
      }
      const f=frames[0]
      if(f&&t>=f.start){
        wasPlaying=true
        if(f.images){
          const img=f.images[Math.min(f.images.length-1,Math.floor((t-f.start)*25))]
          if(previous!==img){
            if(scene)scene.show(img)
            else{
              ctx.drawImage(layers.get(mode)[2],0,0)
              ctx.drawImage(img,256,0)
            }
            canvas.hidden=false
            if(!painted)trace?.mark({firstFrameMs:Math.round(performance.now()-start)})
            painted++
            previous=img
          }
        }else if(!audioOnly)paint(f.buf,t-f.start,f.phones,method,t-first)
      }else{
        wasPlaying=false
        if(!scene&&(!neural||!previous))canvas.hidden=true
      }
      poseFrame=requestAnimationFrame(tick)
    }
    function schedule(buf,phones,images){
      if(current!==id)return
      const src=context.createBufferSource()
      src.buffer=buf
      src.connect(context.destination)
      const lead=scene&&first===null?scene.lead():0
      const when=Math.max(context.currentTime+Math.max(.02,lead),next)
      if(next&&when-next>.015)stalls++
      next=when+buf.duration
      // A final partial audio block can be shorter than one screen refresh.
      // Let its last image finish a full frame without extending the sound.
      const end=images?when+images.length/25:next
      frames.push({start:when,end,buf,phones,images})
      sources.push(src)
      src.start(when)
      if(first===null){
        first=when
        const samples=buf.getChannelData(0)
        const offset=Math.max(0,samples.findIndex(x=>Math.abs(x)>.009))/buf.sampleRate
        const delay=Math.round(performance.now()-start+1000*(when-context.currentTime+offset))
        trace?.mark({audioMs:delay})
        const timing=neural?'neural · 25 fps':phones.length?'phoneme timing':'volume timing'
        meter.textContent=request.sample?'Recorded sample':delay+' ms to audio · '+timing
      }
    }
    function buffer(samples){
      const b=context.createBuffer(1,samples.length,24000)
      b.copyToChannel(samples,0)
      return b
    }
    async function perform(samples,phones=[],remaining=0){
      if(signal.aborted)return
      // Keep a little extra headroom for longer answers. Schedule each following group
      // with exactly its own PCM samples so audio never runs ahead of video.
      if(first===null)meter.textContent='Preparing facial motion…'
      const timings=new TextEncoder().encode(JSON.stringify(phones))
      const header=new DataView(new ArrayBuffer(4))
      header.setUint32(0,timings.byteLength,true)
      const body=new Blob([header,timings,samples],{type:'application/x-fewzen-pcm'})
      const headers=['trained','adaptive','restore','stable'].includes(method)?{'X-Fewzen-Mouth':method}:{}
      if(trace)Object.assign(headers,trace.headers,{'X-Fewzen-Reply':trace.id})
      const count=Math.ceil(samples.length/960)
      let initialFrames=scene?scene.reserve(count,remaining):8,firstPicture
      if(scene)Object.assign(headers,scene.speech(initialFrames))
      const response=await fetch('/perform/'+mode,{method:'POST',body,headers,signal})
      await layers.get(mode)[2].decode()
      let group=[],offset=0
      try{
        for await(const packet of chunks(response)){
          const img=await picture(packet)
          group.push(img)
          pictures++
          if(signal.aborted)return
          scene?.note(img)
          if(first===null&&group.length===1)firstPicture=performance.now()
          if(scene&&first===null&&group.length>=12&&group.length%4===0){
            initialFrames=scene.reserve(count,remaining,group.length,performance.now()-firstPicture)
          }
          if(!scene&&first===null&&[8,12,16].includes(group.length)){
            // Include a 40 ms margin over the estimated render deficit. On a
            // busy GPU, let the queue grow before committing the audio clock.
            const ms=(performance.now()-firstPicture)/(group.length-4)
            const deficit=Math.max(0,1-40/Math.max(ms+2,1))
            const need=5+Math.ceil(samples.length/960*deficit)
            initialFrames=Math.max(8,4*Math.ceil(need/4))
          }
          const end=Math.min(samples.length,offset+960*group.length)
          if(group.length>=(first===null?initialFrames:4)||end===samples.length){
            schedule(buffer(samples.subarray(offset,end)),[],group)
            offset=end
            group=[]
          }
        }
        if(offset!==samples.length)throw Error('Incomplete portrait render')
      }finally{release({images:group})}
    }
    try{
      await prime()
      if(current!==id)return
      tick()
      if(request.sample){
        const {key,index}=request
        const resp=await fetch('/samples/'+key+'-'+index+'.wav',{signal})
        if(!resp.ok)throw Error('Recording unavailable')
        const sound=await context.decodeAudioData(await resp.arrayBuffer())
        if(current!==id)return
        const phones=report.results.find(r=>r.key===key).trials[index].phones
        if(neural)await perform(sound.getChannelData(0),phones)
        else schedule(sound,phones)
      }else{
        const voiceStart=performance.now()
        const res=await fetch('/speak',{method:'POST',body:JSON.stringify(request),headers:trace?.headers,signal})
        const pcm=[],sounds=[]
        let elapsed=0,phrase=0
        for await(const chunk of chunks(res)){
          if(signal.aborted)return
          const data=new Float32Array(bytes(chunk.audio).buffer)
          if(scene&&neural&&!pcm.length&&chunk.characters&&data.length<=24*24000){
            // Kokoro delivers complete phrases. Let synthesis of the next one
            // overlap this render. Respect continuous PCM streams from Aiden.
            phrase++
            if(phrase===1)trace?.mark({voiceMs:Math.round(performance.now()-voiceStart),phrases:!!chunk.remaining})
            let line=data
            if(chunk.remaining){
              // Keep the speech clock and the 25 Hz capture aligned through
              // each breath. The final phrase retains its true sample length.
              line=new Float32Array(960*Math.ceil((data.length+1440)/960))
              line.set(data)
            }
            await perform(line,chunk.phones,Math.ceil(data.length/960*chunk.remaining/chunk.characters))
          }else if(neural){
            for(const [phone,t] of chunk.phones)sounds.push([phone,t+elapsed])
            elapsed+=data.length/24000
            pcm.push(data)
          }
          else schedule(buffer(data),chunk.phones)
        }
        if(neural&&pcm.length){
          trace?.mark({voiceMs:Math.round(performance.now()-voiceStart)})
          // Preserve context across voice chunks, even for streaming voices.
          const line=new Float32Array(pcm.reduce((n,a)=>n+a.length,0))
          let i=0
          for(const part of pcm){line.set(part,i);i+=part.length}
          // Bound each request well below the launcher's 4 MB body limit.
          // For long answers, split near a quiet point between words.
          for(let pos=0;pos<line.length;){
            let end=Math.min(line.length,pos+24*24000)
            if(end<line.length){
              let best=Infinity,endForCut=end
              for(let k=end;k>end-4*24000;k-=trace?960:480){
                const power=speechLevel(line,k/24000,24000)
                if(power<best){best=power;endForCut=k}
              }
              end=endForCut
            }
            await perform(line.subarray(pos,end),sounds.filter(([,t])=>t>=pos/24000&&t<=end/24000)
              .map(([symbol,t])=>[symbol,t-pos/24000]))
            pos=end
          }
        }
      }
      ended=true
      if(id===current)scene?.tail()
      if(id===current&&pictures)trace?.exportVideo()
    }catch(err){
      if(id===current){
        stop()
        meter.textContent='Speech unavailable · '+err.message
      }
    }
  }
  const live=(text,start,trace)=>play({text,voice:el('speaker').value,speed:Number(el('rate').value)},start,trace)
  for(const video of document.querySelectorAll('details video')){
    video.onplay=()=>{
      stop()
      for(const other of document.querySelectorAll('details video'))if(other!==video)other.pause()
    }
    video.closest('details').ontoggle=()=>{if(!video.closest('details').open)video.pause()}
  }
  for(const toggle of document.querySelectorAll('details input[type=checkbox]')){
    toggle.onchange=()=>{toggle.closest('details').querySelector('video').playbackRate=toggle.checked ? .5 : 1}
  }
  el('audition').onclick=()=>live(el('script').value.trim())
  el('stopAudio').onclick=stop
  el('speaker').onchange=()=>{
    stop()
    const qwen=el('speaker').value==='aiden'
    el('rate').disabled=qwen
    el('latency').textContent=qwen?'First load takes a few seconds':'Ready for a test line'
  }
  el('motion').onchange=stop
  el('rate').oninput=()=>el('rateLabel').textContent=Number(el('rate').value).toFixed(2)+'×'
  const ratings={},sessionScores={}
  function rating(key,label,blind=false,status='saved'){
    const select=document.createElement('select')
    select.ariaLabel=label
    for(const option of ['Rate','1','2','3','4','5'])select.add(new Option(option,option))
    select.value=(blind?sessionScores[key]:ratings[key])||'Rate'
    select.onchange=async()=>{
      const value=select.value==='Rate'?null:Number(select.value)
      try{
        const r=await fetch('/rate',{method:'POST',body:JSON.stringify({key,value})})
        if(!r.ok)throw Error()
        sessionScores[key]=ratings[key]=value
        el(status).textContent='Rating saved on this Mac'
      }catch{el(status).textContent='Could not save rating. Please try again.'}
    }
    return select
  }
  function mouthTest(){
    const review=el('adaptiveReview')
    if(!review || review.hidden)return
    const swap=Math.random()<.5
    const table=el('adaptiveRatings')
    const reveal=el('revealMouth')
    const versions=[['fixed','Trained'],['adaptive','Adaptive']]
    if(swap)versions.reverse()
    review.querySelector('video').src=swap?'/adaptive-blind.mp4':'/adaptive-review.mp4'
    function display(shown){
      reveal.setAttribute('aria-pressed',String(shown))
      reveal.textContent=shown?'Hide versions':'Reveal versions'
      table.replaceChildren()
      versions.forEach(([key,title],i)=>{
        const row=table.insertRow()
        const side=i===0?'Left':'Right'
        row.insertCell().textContent=shown?side+' · '+title:side
        for(const part of ['lips','teeth','tongue']){
          const select=rating('mouth-'+key+'-'+part,'Blind '+side+' '+part,!shown,'mouthSaved')
          row.insertCell().append(select)
        }
      })
    }
    reveal.onclick=()=>display(reveal.getAttribute('aria-pressed')!=='true')
    display(false)
  }
  function comparisons(){
    const list=el('results')
    list.replaceChildren()
    const blind=el('blind').checked
    report.results.forEach((r,i)=>{
      const row=document.createElement('tr')
      const ratingKey=el('line').value+'-'+r.key
      const playButton=document.createElement('button')
      playButton.textContent='▶  '+(blind?'Voice '+String.fromCharCode(65+i):r.title)
      playButton.onclick=()=>play({sample:true,key:r.key,index:Number(el('line').value)})
      row.insertCell().append(playButton)
      const quality=report.quality?.[r.key]?.trials[el('line').value]
      for(const value of [r.ready+' ms',r.rtf.toFixed(2)+'×',r.errors+'/'+r.words,quality?.toFixed(2)??'—']){
        const cell=row.insertCell()
        cell.textContent=blind?'—':value
      }
      row.insertCell().append(rating(ratingKey,'Naturalness score',blind))
      list.append(row)
    })
    el('details').hidden=blind
    el('qualityHint').hidden=blind
  }
  fetch('/results.json').then(r=>r.json()).then(data=>{
    report=data
    Object.assign(ratings,data.ratings)
    mouthTest()
    for(const [table,id,label] of [
      ['mouthRatings','old','Left · earlier'],['mouthRatings','rig','Right · new'],
      ['flashRatings','live','Left · live'],['flashRatings','flashhead','Right · Pro'],
      ['trainedRatings','control','Left · original'],['trainedRatings','trained','Right · trained']
    ]){
      if(!el(table))continue
      const row=el(table).insertRow()
      row.insertCell().textContent=label
      for(const part of ['lips','teeth','tongue'])
        row.insertCell().append(rating('mouth-'+id+'-'+part,label+' '+part))
    }
    for(let i=data.results.length-1;i>0;i--){
      const j=Math.floor(Math.random()*(i+1))
      ;[data.results[i],data.results[j]]=[data.results[j],data.results[i]]
    }
    data.texts.forEach((text,i)=>el('line').add(new Option(text,i)))
    el('blind').onchange=comparisons
    el('line').onchange=comparisons
    comparisons()
    for(const [name,s] of Object.entries(data.motion||{})){
      const tr=document.createElement('tr')
      for(const v of [name,s.closed+'%',s.opened+'%'])tr.insertCell().textContent=v
      el('mouthScores').append(tr)
    }
  }).catch(()=>el('results').parentElement.hidden=true)
  return {stop,live,prepare,prime,chunks,picture,trackPauses,get playing(){return wasPlaying}}
})()
