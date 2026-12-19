// Pre-join only. Meet's icon font and hidden text can make a button's
// innerText different from the accessible name shown by Chrome.
function fewzenJoin(emit){
  const clean=s=>(s||'').replace(/[\u200b-\u200f\ufeff]/g,'').replace(/\s+/g,' ').trim()
  const transfer=/\b(?:switch|transfer|move (?:the )?call)\b/i
  const alongside=/^join here too\b/i
  const normal=/^(join now|ask to join|request to join|join)$/i
  const buttons='button,[role="button"],input[type="button"],input[type="submit"]'
  function controls(root,out){
    for(const el of root.querySelectorAll('*')){
      if(el.shadowRoot)controls(el.shadowRoot,out)
      if(!el.matches(buttons)||!el.getClientRects().length||
          el.closest('[hidden],[inert],[aria-hidden="true"]')||
          getComputedStyle(el).visibility!=='visible')continue
      const labels=[el.ariaLabel,el.title,el.getAttribute('data-tooltip'),el.innerText]
      if(el.tagName==='INPUT')labels.push(el.value)
      const ids=el.getAttribute('aria-labelledby')
      if(ids)labels.push(ids.split(/\s+/).map(id=>root.getElementById(id)?.textContent).join(' '))
      // Include nested label spans and text in slots, excluding decorative icons.
      const parts=[]
      const walk=node=>{
        if(node.nodeType===3){parts.push(node.nodeValue);return}
        if(node.matches?.('[aria-hidden="true"],[hidden],svg,i,script,style'))return
        if(node!==el&&node.matches?.(buttons))return
        if(node.tagName==='SLOT'){
          const assigned=node.assignedNodes({flatten:true})
          if(assigned.length){assigned.forEach(walk);return}
        }
        node.childNodes.forEach(walk)
      }
      walk(el)
      labels.push(parts.join(' '),...parts.filter(s=>alongside.test(clean(s))))
      const names=labels.map(clean).filter(Boolean)
      const disabled=el.matches(':disabled')||el.closest('[aria-disabled="true"]')||
        getComputedStyle(el).pointerEvents==='none'
      out.push({el,names,disabled})
    }
    return out
  }

  let requested=false,attempts=0,retryAt=0,reported=false
  const start=performance.now()
  return function join(){
    const now=performance.now()
    if(now<retryAt)return
    const list=controls(document,[])
    const options=list.filter(b=>b.names.some(s=>alongside.test(s))&&!b.names.some(s=>transfer.test(s)))
    const also=options.find(b=>!b.disabled)
    if(also && attempts<3){
      attempts++
      retryAt=now+3000
      also.el.click()
      emit('diagnostic','Clicked Join here too. Keeping the existing call connected.')
      return 'alongside'
    }
    // Wait through delayed rendering and never fall back to transferring a call.
    const otherDevice=options.length||attempts||list.some(b=>b.names.some(s=>transfer.test(s)))
    if(!otherDevice&&!requested&&now-start>1000){
      const join=list.find(b=>!b.disabled&&b.names.some(s=>normal.test(s)))
      if(join && !document.querySelector('input[placeholder*="name" i],input[aria-label*="name" i]')){
        requested=true
        join.el.click()
        emit('clicked')
        return 'requested'
      }
    }
    if(!reported && now-start>12000){
      reported=true
      emit('diagnostic',otherDevice?'Still waiting for Join here too. Transfer blocked.':
        requested?'Waiting for Meet admission.':'No enabled Meet join control found. Check the Fewzen tab.')
    }
  }
}
