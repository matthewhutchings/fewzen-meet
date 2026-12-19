const comparisons=[]
const previews=[]
const reduceClips=matchMedia('(prefers-reduced-motion: reduce)')
let selected=null
function playVisible(){
  selected=previews.filter(p=>p.ratio>.32).sort((a,b)=>b.ratio-a.ratio)[0]
  for(const p of previews){
    const show=p===selected&&!document.hidden&&!modal.open&&!p.stopped&&(!reduceClips.matches||p.started)
    if(!show){p.video.pause();continue}
    if(!p.video.hasAttribute('src'))p.video.src=media(p.clip.file)
    if(p.video.paused)p.video.play().catch(()=>{})
  }
}
const visibleClips=new IntersectionObserver(entries=>{
  for(const entry of entries)previews.find(p=>p.video===entry.target).ratio=entry.intersectionRatio
  playVisible()
},{threshold:[0,.1,.2,.32,.4,.5,.6,.7,.8,.9,1]})
for(const article of document.querySelectorAll('[data-clip]')){
  const clip=film(article.dataset.clip)
  comparisons.push(clip)
  const box=document.createElement('div')
  box.className='comparison'
  box.innerHTML='<video muted playsinline loop preload="none"></video><div class="row between"><button class="toggle"></button><button data-open="'+clip.id+'">'+(clip.silent?'Enlarge':'Play with sound')+icon('expand')+'</button></div>'
  article.append(box)
  const video=box.querySelector('video'),toggle=box.querySelector('.toggle')
  video.muted=true
  video.poster=media(clip.poster)
  video.setAttribute('aria-label',clip.title)
  const item={clip,video,ratio:0,stopped:false,started:false}
  previews.push(item)
  const label=()=>{toggle.innerHTML=video.paused?icon('play')+'Play preview':icon('pause')+'Pause preview'}
  video.onplay=video.onpause=label
  label()
  toggle.onclick=()=>{
    item.stopped=!video.paused
    item.started=!item.stopped
    if(item.stopped)video.pause()
    else{
      for(const other of previews)if(other!==item)other.video.pause()
      if(!video.hasAttribute('src'))video.src=media(clip.file)
      video.play().catch(()=>{})
    }
  }
  box.querySelector('[data-open]').onclick=()=>openFilm(comparisons,comparisons.indexOf(clip))
  visibleClips.observe(video)
}
new MutationObserver(playVisible).observe(modal,{attributes:true,attributeFilter:['open']})
document.addEventListener('visibilitychange',playVisible)
reduceClips.addEventListener('change',playVisible)
document.querySelector('.lesson button').innerHTML=thumbnail(film('quote'))
