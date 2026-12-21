// Read only Meet's caption region. Meet edits the last few words, rolls
// completed turns off the top and can mount a second, empty caption region.
function fewzenCaptions(emit,find){
  const selector='[aria-label="Captions" i], [aria-label="Live captions" i][role="region"]'
  let attempt=0,opened=false,enabled=false,announced=false
  let previous='',candidate='',changed=0,pendingSince=null,suppressed=false
  function append(text){
    while(text.length>1500){
      const end=text.lastIndexOf(' ',1500)
      const cut=end>750?end:1500
      emit('caption',text.slice(0,cut))
      text=text.slice(cut).trimStart()
    }
    if(text)emit('caption',text)
  }
  function commit(){
    if(!candidate||candidate===previous)return
    const text=candidate,old=previous
    previous=text
    pendingSince=null
    if(/this meeting is being recorded|say .{1,25} before a question/i.test(text.slice(-120)))return
    // Anchor before the revised suffix, even when the start of the window moved.
    let pos=0,before=''
    if(old&&text.startsWith(old))pos=old.length
    else if(old){
      if(old.endsWith(text))return
      for(let back=0;back<=Math.min(360,old.length-24);back+=12){
        const end=old.length-back
        const start=text.lastIndexOf(old.slice(end-24,end))
        if(start<0)continue
        let i=end
        pos=start+24
        while(i<old.length&&old[i]===text[pos]){i++;pos++}
        before=old.slice(i)
        break
      }
      if(!pos){
        let i=0
        while(i<old.length&&old[i]===text[i])i++
        if(i>=4&&old.length-i<=360){pos=i;before=old.slice(i)}
        else if(suppressed||text.length>1500){pos=Math.max(0,text.length-1500)}
      }
    }
    // A suppressed baseline contains speech already transcribed by Whisper or
    // produced by the avatar. Never request edits to those entries.
    const after=text.slice(pos)
    if(before&&!suppressed&&after.length<=1500){
      emit('captionEdit',{before,after})
    }else if(!suppressed||pos>0){
      append(after.trim())
    }
    suppressed=false
  }
  function poll(now,ignore){
    const regions=document.querySelectorAll?[...document.querySelectorAll(selector)]:[document.querySelector(selector)].filter(Boolean)
    if(!regions.length){
      if(enabled||attempt>=16)return
      attempt++
      const on=find(/^turn on (?:live )?captions\b/i)
      if(on){
        on.click()
        enabled=true
        emit('diagnostic','Requested Meet live captions')
      }else if(!opened){
        const menu=find(/^captions and translation$/i)
        if(menu&&menu.getAttribute('aria-pressed')!=='true'){
          menu.click()
          opened=true
        }
      }
      if(attempt===16)emit('diagnostic','Live captions unavailable. Turn on captions in the Fewzen tab.')
      return
    }
    if(!announced){
      announced=true
      emit('diagnostic','Live captions available for silent audio')
    }
    const text=regions.map(r=>(r.innerText||r.textContent||'')
      .replace(/summarize_auto_2\s+Summarize captions\s+close\s+Close/gi,'')
      .replace(/\s+/g,' ').trim()).sort((a,b)=>b.length-a.length)[0].slice(-32000)
    if(!text)return
    if(ignore){
      previous=text
      suppressed=true
      candidate=''
      pendingSince=null
      return
    }
    if(text===previous){candidate='';pendingSince=null;return}
    if(text!==candidate){candidate=text;changed=now}
    pendingSince??=now
    // A speaker can talk without a pause for minutes. Bound the delay.
    if(now-changed>=800||now-pendingSince>=2500)commit()
  }
  return {poll,flush:commit}
}
