// A private tab holds only a random loopback session token. The MCP key stays in Node.
window.workspaceLab=(()=>{
  const headers={Authorization:'Bearer '+location.hash.slice(1)}
  const scene=window.startCameraScene?.(headers)
  const get=id=>document.getElementById(id)
  const metrics=get('metrics'),state=get('videoState'),link=get('download')
  let active,url,sequence=0
  const seconds=ms=>ms==null?'—':ms===0?'<1 ms':ms<1000?ms+' ms':(ms/1000).toFixed(2)+' s'
  function display(t){
    metrics.replaceChildren()
    for(const [name,value] of [['Transcribe',t.listenMs],['Fewzen MCP',t.mcpMs],
      [t.method||'Answer',t.answerMs],[t.phrases?'First phrase':'Voice',t.voiceMs],['First frame',t.firstFrameMs],['MP4 ready',t.videoMs]]){
      const cell=document.createElement('div'),title=document.createElement('small'),time=document.createElement('span')
      cell.className='metric'
      title.textContent=name
      time.textContent=seconds(value)
      cell.append(title,time)
      metrics.append(cell)
    }
  }
  function clear(){
    active=null
    if(url)URL.revokeObjectURL(url)
    url=null
    link.hidden=true
    link.removeAttribute('href')
    state.textContent=''
    get('waitTime').textContent=''
    display({})
  }
  function prepare(){
    if(get('early').hidden||!get('early').querySelector('input').checked)return
    const ticket=crypto.randomUUID()
    fetch('/prepare',{method:'POST',headers,body:ticket}).catch(()=>{})
    return ticket
  }
  function begin(listenMs){
    clear()
    display({listenMs:listenMs||null})
    state.textContent='Reading the task list…'
  }
  function reply(result,start,listening){
    const {id,text,method,mcpMs,readMs,answerMs,overlap}=result
    active=id
    const timing={method,mcpMs,readMs,answerMs,overlap,listenMs:listening||null}
    if(overlap)get('waitTime').textContent=' · '+seconds(readMs)+' left to wait after transcription'
    function mark(values){
      if(id!==active)return
      Object.assign(timing,values)
      display(timing)
      window.dispatchEvent(new CustomEvent('fewzen-timing',{detail:{...timing}}))
    }
    mark({textMs:Math.round(performance.now()-start)})
    state.textContent=get('voice').checked?'Preparing the video reply…':'Turn on Voice for a video reply.'
    async function exportVideo(){
      if(id!==active)return
      state.textContent='Encoding the reply on this Mac…'
      try{
        const r=await fetch('/video',{method:'POST',body:id,headers})
        if(!r.ok)throw Error()
        const blob=await r.blob()
        if(id!==active)return
        link.href=url=URL.createObjectURL(blob)
        link.download='fewzen-reply-'+(++sequence)+'.mp4'
        link.hidden=false
        mark({videoMs:Math.round(performance.now()-start)})
        state.textContent='Save this reply before asking the next question.'
      }catch{if(id===active)state.textContent='Could not save the video. Check FFmpeg.'}
    }
    function cancel(){
      if(id!==active||url)return
      state.textContent='Reply stopped.'
      get('latency').textContent=''
      scene?.state('wait')
    }
    return {id,text,headers,mark,exportVideo,scene,cancel}
  }
  document.title='Fewzen · Workspace conversation'
  const title=document.querySelector('h1'),badge=document.querySelector('header small')
  title.textContent='Workspace conversation'
  badge.textContent='Private rehearsal'
  for(const opt of [...get('motion').options]){
    if(['expressive','phonemes','volume'].includes(opt.value))opt.remove()
  }
  for(const text of ['How many tasks are still open?','How many tasks are overdue?','Which deadlines are coming up?']){
    const button=document.createElement('button')
    button.textContent=text
    button.onclick=()=>{
      document.querySelector('form input').value=text
      document.querySelector('form').requestSubmit()
    }
    get('prompts').append(button)
  }
  fetch('/info',{method:'POST',headers}).then(async response=>{
    if(!response.ok)throw Error()
    const data=await response.json()
    scene?.start(data.framing,data.study)
    title.textContent=data.name+' · Tasks'
    const copy=data.mode==='snapshot'
    get('early').hidden=copy
    badge.textContent=copy?'Local snapshot · '+new Date(data.captured).toLocaleString('en-GB'):'Fewzen MCP · Read only'
    get('scope').textContent=(copy?'Saved task list. Dates and counts refer to the snapshot. No live requests.':
      'One workspace. A new read for every question. ' + (data.setupMs?'Connection and directory took '+seconds(data.setupMs)+'.':''))
      +' First frame and MP4 times start when you send. Speech and video stay on this Mac. Check AI answers against the task list.'
  }).catch(()=>{
    badge.textContent='Session unavailable'
    get('scope').textContent='Open the private preview link from Terminal.'
  })
  return {headers,clear,begin,reply,prepare,scene}
})()
