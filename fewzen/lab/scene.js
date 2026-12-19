// Private workspace camera. A single canvas follows a monotonically numbered
// pose track. No idle movie, still portrait or image fades at turn boundaries.
window.startCameraScene=(headers)=>{
  const get=id=>document.getElementById(id)
  const canvas=get('talking'),ctx=canvas.getContext('2d')
  canvas.width=1280
  canvas.height=720
  const motion=get('motion')
  motion.value='stable'
  motion.selectedOptions[0].textContent='Continuous · 720p'
  motion.disabled=true
  let view=crypto.randomUUID()
  const framing=document.createElement('select')
  framing.id='framing'
  framing.add(new Option('Close-up · 720p','close'))
  framing.add(new Option('Upper body · 720p','body'))
  const queue=[],number=new WeakMap()
  let next=0,visible=-1,phase='wait',since=0,pending,preparing=false,speaking=false
  let last=0,paused=false,failed=false,ready=false,closing=false
  let needed=0,received=0,first=0,deadline=0
  let cadence=39,observed=false
  // Estimate the speech reserve from actual batch throughput. A second
  // renderer sharing Metal can double the cost of a frame.
  function reserve(count,remaining,progress=0,elapsed=0){
    const measured=progress?elapsed/(progress-4):cadence
    const ms=Math.min(180,Math.max(30,progress?(.28*cadence+.72*measured):cadence))
    // The first batches can overlap synthesis. Allow for that cost once
    // instead of multiplying a brief slowdown by every remaining frame.
    const safe=ms*1.045+1
    const lead=remaining?Math.min(remaining,Math.ceil(count*1.25)):0
    const target=7+Math.ceil((count+lead)*Math.max(0,1-40/safe))+(remaining?Math.ceil(590/safe):0)
    needed=Math.min(count,Math.max(12,4*Math.ceil(target/4)))
    if(progress)deadline=performance.now()+Math.max(0,needed-progress)*ms+80
    return needed
  }
  const control=(kind)=>({...headers,'X-Fewzen-View':view,'X-Fewzen-Phase':kind,
    'X-Fewzen-Framing':framing.value,'X-Fewzen-Step':String(next),'X-Fewzen-Age':String(Math.max(0,next-since))})
  const label=document.createElement('button')
  label.type='button'
  label.textContent='Pause camera'
  label.title='Pause idle motion between spoken replies'
  get('stopAudio').before(label)
  function discard(keep=0){
    pending?.abort()
    pending=null
    while(queue.length>keep)queue.pop().close()
    next=visible+1+queue.length
  }
  function state(value){
    if(phase===value&&value!=='nod'&&value!=='ack')return
    const finishingNod=phase==='ack'&&value==='think'&&pending&&queue.length<20
    phase=value
    // A pause at the end of the question often coincides with Stop. Let
    // that reaction finish instead of cancelling two Metal batches in a row.
    if(!speaking&&!preparing&&!finishingNod&&['listen','nod','ack','think'].includes(value)){
      discard(value==='think'?26:value==='ack'?16:13)
    }
    since=next
  }
  function note(img){
    number.set(img,next++)
    if(preparing&&!speaking&&received<needed){
      const now=performance.now()
      received++
      if(received===1)first=now
      // Estimate how long the remaining 3D batches need. Pace the listening
      // frames against that estimate instead of freezing on the last pose.
      const ms=received<10?cadence:Math.max(35,Math.min(150,(now-first)/(received-2)))
      deadline=now+(needed-received)*ms+105
    }
  }
  async function fill(){
    if(!ready||failed||paused||pending||preparing||document.hidden||queue.length>48)return
    const current=new AbortController()
    pending=current
    const {signal}=current
    try{
      const response=await fetch('/perform/relaxed',{method:'POST',signal,headers:control(phase)})
      let batchStart=0,count=0
      for await(const packet of labPlayer.chunks(response)){
        if(signal.aborted)break
        const img=await labPlayer.picture(packet)
        if(signal.aborted){img.close();break}
        if(!count)batchStart=performance.now()
        if(++count>=16&&count%8===0){
          const ms=Math.min(180,Math.max(22,(performance.now()-batchStart)/(count-4)))
          cadence=observed ? .65*cadence+.35*ms : ms
          observed=true
        }
        note(img)
        queue.push(img)
      }
    }catch(e){
      if(!signal.aborted){
        failed=true
        get('latency').textContent='Camera stopped · '+e.message
        label.textContent='Restart camera'
      }
    }finally{
      if(pending===current)pending=null
    }
  }
  function tick(t){
    if(!closing)requestAnimationFrame(tick)
    if(paused||document.hidden||closing)return
    if(!speaking&&queue.length&&(visible>=0||queue.length>=28||preparing)){
      // Spend buffer gradually while waiting for the next GPU batch.
      const interval=preparing?Math.min(190,Math.max(40,(deadline-t)/queue.length)):
        Math.max(queue.length<14?84:queue.length<32?64:queue.length<43?50:40,queue.length<40?cadence+7:40)
      if(t-last>=interval){
        last=Math.max(last+interval,t-16)
        const frame=queue.shift()
        if(visible<0&&get('latency').textContent==='Preparing continuous camera…')
          get('latency').textContent='Continuous camera · Relaxed'
        visible=number.get(frame)
        ctx.drawImage(frame,0,0)
        canvas.hidden=false
        frame.close()
      }
    }
    if(!speaking&&phase==='nod'&&visible-since>27)state('wait')
    if(!speaking)void fill()
  }
  function start(initial,study){
    if(initial){
      if(study){
        framing.options[1].text='Upper body · Study'
        framing.add(new Option('Upper body · Warm room','warm'))
      }
      framing.value=initial
      // Keep the stable mouth selected while switching camera framing.
      const field=motion.closest('label')
      field.firstChild.textContent='Framing'
      motion.hidden=true
      field.append(framing)
      framing.onchange=()=>{
        discard()
        view=crypto.randomUUID()
        if(!paused)void fill()
      }
    }
    ready=true
    get('latency').textContent='Preparing continuous camera…'
    requestAnimationFrame(tick)
  }
  function speech(frames){
    framing.disabled=true
    if(!preparing){
      needed=frames
      received=0
      const budget=690+frames*cadence
      deadline=performance.now()+budget
      discard(Math.ceil(budget/49))
      preparing=true
      phase='wait'
    }
    return control('speak')
  }
  function show(img){
    if(!speaking){
      speaking=true
      for(const f of queue)f.close()
      queue.length=0
    }
    visible=number.get(img)
    ctx.drawImage(img,0,0)
  }
  function tail(){
    // Prepare the post-speech pose before the last scheduled samples play.
    preparing=false
    since=next
    if(speaking)void fill()
  }
  function finish(complete){
    if(!complete&&(preparing||speaking))discard()
    preparing=speaking=false
    framing.disabled=false
    last=performance.now()
  }
  label.onclick=()=>{
    paused=failed?false:!paused
    failed=false
    if(paused&&!preparing&&!speaking)discard()
    label.textContent=paused?'Resume camera':'Pause camera'
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&!preparing&&!speaking)discard()
  })
  window.addEventListener('pagehide',()=>{closing=true;discard()})
  return {start,state,reserve,speech,show,tail,finish,note,lead:()=>Math.max(0,queue.length-1)*.041}
}
