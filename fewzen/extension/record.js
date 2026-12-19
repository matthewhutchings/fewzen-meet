// Only tracks delivered to the paired meeting are eligible. The recording
// never captures the Mac desktop or attaches our own generated camera.
function fewzenRecorder(emit,localTracks){
  const canvas=document.createElement('canvas')
  canvas.width=1920
  canvas.height=1080
  const pen=canvas.getContext('2d',{alpha:false})
  const remote=new Map()
  let seq=0,stopping=false,lastLayout=''
  async function watch(track){
    if(track.kind!=='video'||remote.has(track.id)||stopping||localTracks.has(track))return
    const item={track}
    remote.set(track.id,item)
    try{
      item.reader=new MediaStreamTrackProcessor({track}).readable.getReader()
      while(!stopping){
        const {done,value}=await item.reader.read()
        if(done)break
        item.frame?.close()
        item.frame=value
      }
    }catch{
      if(!stopping)emit('diagnostic','Using Meet video element fallback')
    }finally{
      item.frame?.close()
      if(remote.get(track.id)===item)remote.delete(track.id)
    }
  }
  // Match Meet's presentation tile to its receiver. Keep tracks that do
  // not have a visible tile, including screen shares on an inactive tab.
  function scan(){
    for(const item of remote.values()){item.element=null;item.area=0}
    for(const el of document.querySelectorAll('video')){
      const stream=el.srcObject
      if(!(stream instanceof MediaStream))continue
      for(const t of stream.getVideoTracks()){
        if(t.readyState!=='live'||localTracks.has(t)||t.label==='Fewzen AI Camera')continue
        let item=remote.get(t.id)
        if(!item){
          if(!el.closest('[data-is-presentation="true"],[data-presentation-id],[data-participant-id]'))continue
          void watch(t)
          item=remote.get(t.id)
        }
        if(!item)continue
        const rect=el.getBoundingClientRect()
        item.area=rect.width*rect.height
        item.element=el
        item.presentation=!!el.closest('[data-is-presentation="true"],[data-presentation-id],[aria-label*="presenting" i],[aria-label*="shared screen" i]')
      }
    }
  }
  function paint(item,x,y,w,h){
    const img=item.frame||item.element
    const iw=img.displayWidth||img.videoWidth,ih=img.displayHeight||img.videoHeight
    if(!iw||!ih)return
    const scale=Math.min(w/iw,h/ih)
    const width=iw*scale,height=ih*scale
    pen.drawImage(img,x+(w-width)/2,y+(h-height)/2,width,height)
  }
  function grid(items,x,y,w,h,cols){
    if(!items.length)return
    const rows=Math.ceil(items.length/cols)
    const tw=w/cols,th=h/rows
    items.forEach((item,i)=>paint(item,x+(i%cols)*tw+3,y+Math.floor(i/cols)*th+3,tw-6,th-6))
  }
  function draw(){
    const feeds=[...remote.values()].filter(s=>s.track.readyState==='live'&&!s.track.muted&&
      (s.frame||s.element?.readyState>=2))
    for(const f of feeds){
      const settings=f.track.getSettings()
      f.share=f.presentation||settings.displaySurface||['detail','text'].includes(f.track.contentHint)||
        /screen|presentation|slides|window|display/i.test(f.track.label)
      f.pixels=(f.frame?.displayWidth||f.element?.videoWidth||0)*(f.frame?.displayHeight||f.element?.videoHeight||0)
    }
    feeds.sort((a,b)=>Number(!!b.share)-Number(!!a.share)||(b.area||0)-(a.area||0)||b.pixels-a.pixels)
    const main=feeds[0]
    const focus=feeds.length>1&&(main.share||main.area>2*(feeds[1].area||0)||main.pixels>=2*feeds[1].pixels)
    pen.fillStyle='#061b20'
    pen.fillRect(0,0,1920,1080)
    if(!feeds.length){
      pen.fillStyle='#c6dfda'
      pen.font='32px system-ui'
      pen.textAlign='center'
      pen.fillText('Waiting for cameras or a shared screen',960,525)
      pen.textAlign='left'
    }else if(focus){
      paint(main,0,0,1560,1030)
      grid(feeds.slice(1),1560,0,360,1030,Math.ceil((feeds.length-1)/6))
    }else{
      grid(feeds,0,0,1920,1030,Math.ceil(Math.sqrt(feeds.length)))
    }
    const status=feeds.length+' incoming video feeds'+(main?.share?' / Presentation':focus?' / Main view':'')
    if(status!==lastLayout){emit('diagnostic',status);lastLayout=status}
    pen.fillStyle='#d0eee9'
    pen.font='21px system-ui'
    pen.fillText('Fewzen AI    •    Recording     '+status,24,1062)
    pen.fillText(new Date().toLocaleTimeString(),1710,1062)
    return canvas.toDataURL('image/jpeg',.83).split(',')[1]
  }
  // Pair each video frame with exactly 100 ms of mono PCM. Keep outgoing
  // speech in the recording but out of the recogniser's input.
  const samples=new Int16Array(2400)
  let used=0
  function write(mix){
    if(stopping)return
    for(const v of mix)samples[used++]=Math.round(v*32767)
    if(used===samples.length)flush()
  }
  function flush(){
    samples.fill(0,used)
    used=0
    try{
      emit('record',{seq:seq++,image:draw(),pcm:btoa(String.fromCharCode(...new Uint8Array(samples.buffer)))})
    }catch{emit('recordError')}
  }
  function stop(){
    stopping=true
    if(used)flush()
    emit('recordEnd',seq)
    for(const s of remote.values())s.reader.cancel()
  }
  return {watch,scan,write,stop}
}
