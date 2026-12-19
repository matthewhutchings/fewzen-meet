// Read only the bot tab's live caption region, never chat or other page text.
function fewzenCaptions(emit,find){
  let attempt=0,opened=false,enabled=false,announced=false
  let previous='',candidate='',changed=0,lastSent='',sentAt=0
  function poll(now,ignore){
    const region=document.querySelector('[aria-label="Captions" i], [aria-label="Live captions" i][role="region"]')
    if(!region){
      if(enabled||attempt>=16)return
      attempt++
      const on=find(/^turn on (?:live )?captions\b/i)
      if(on){
        on.click()
        enabled=true
        emit('diagnostic','Requested Meet live captions')
      }else if(!opened){
        const menu=find(/^captions and translation$/i)
        if(menu && menu.getAttribute('aria-pressed')!=='true'){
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
    const text=region.innerText.split(/\n+/).map(line=>line.trim()).filter(Boolean).join(' ').replace(/\s+/g,' ').slice(-4000)
    if(!text)return
    if(ignore){
      previous=text
      candidate=''
      return
    }
    if(text!==candidate){
      candidate=text
      changed=now
      return
    }
    if(now-changed<800||text===previous)return
    // Meet revises words as the speaker talks and rolls old lines off the top.
    let overlap=Math.min(previous.length,text.length)
    while(overlap && !previous.endsWith(text.slice(0,overlap)))overlap--
    const delta=text.slice(overlap).trim()
    previous=text
    if(!delta||delta===lastSent&&now-sentAt<5000)return
    if(/this meeting is being recorded|say .{1,25} before a question/i.test(delta))return
    emit('caption',delta.slice(-1500))
    lastSent=delta
    sentAt=now
  }
  return {poll}
}
