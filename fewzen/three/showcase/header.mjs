import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {blinkAt} from '../portrait.mjs'

const $=id=>document.getElementById(id)
const canvas=$('portrait3d'),still=$('still'),button=$('motion')
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
const {sin,cos,tanh,exp,max,min}=Math
function fallback(error){
  console.warn('Matthew is using a still portrait',error)
  still.hidden=false
  canvas.hidden=true
  button.hidden=true
  $('status3d').textContent='Portrait'
}
async function start(encoded){
  const raw=Uint8Array.fromBase64?Uint8Array.fromBase64(encoded):Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
  const bytes=await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  const {scene:rig}=await new GLTFLoader().parseAsync(bytes,'')
  const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true})
  const scene=new T.Scene(),camera=new T.OrthographicCamera(-2.155*1.5,2.155*1.5,2.155,-2.155,.01,50)
  camera.position.set(0,-.31,8.96)
  scene.add(rig,new T.HemisphereLight(0xfffafa,0xfff6ef,2.94))
  for(const [x,y,z,c,p] of [[-4,5,4,0xfff6ec,.32],[3,1,2,0xeaf2ff,.21],[2,3,-4,0xffedd5,.36]]){
    const l=new T.DirectionalLight(c,p)
    l.position.set(x,y,z)
    scene.add(l)
  }
  const head=rig.getObjectByName('HeadPivot'),torso=rig.getObjectByName('Torso')
  const welcome=$('welcome')
  const {fps,keys:channels,frames}=data.welcome
  const teeth=[]
  const controls=[]
  rig.traverse(m=>{
    if(m.name.includes('dental_arch'))teeth.push(m.material)
    if(!m.morphTargetDictionary)return
    const upper=/Upper|Lash/.test(m.name),side=m.name.endsWith('1')?1:0
    if(/lid|Lash/.test(m.name))m.renderOrder=upper?5:4
    controls.push({m,upper,side,keys:Object.entries(m.morphTargetDictionary)})
  })
  let mouseX=0,mouseY=0,touched=-Infinity,eyeX=0,eyeY=0,x=0,y=0
  let time=0,last=0,frame=0,paused=reduced.matches,visible=true,lost=false
  function point(event){
    if(paused||!visible||$('theatre').open)return
    const r=canvas.getBoundingClientRect()
    mouseX=tanh((event.clientX-r.left-r.width*.5)/(r.height*.56))
    mouseY=tanh((event.clientY-r.top-r.height*.43)/(r.height*.44))
    touched=time
  }
  document.addEventListener('pointermove',point,{passive:true})
  document.addEventListener('pointerdown',point,{passive:true})
  document.documentElement.addEventListener('pointerleave',()=>{touched=-Infinity})
  function pose(t,dt){
    // Rest on the viewer between short glances towards the copy and the gallery.
    const pulse=(at,w)=>exp(-(((t%18-at)/w)**4))
    const talking=!welcome.paused&&!welcome.ended
    const sample=talking?frames[Math.floor(welcome.currentTime*fps)]:null
    const follow=t-touched<3.6
    const attention=talking ? .18 : 1
    const targetX=follow?mouseX*attention:-.52*pulse(3.2,1.15)+.23*pulse(8,.7)-.37*pulse(13.2,1.25)
    const targetY=follow?mouseY*attention:.12*pulse(3.2,1.15)-.14*pulse(8,.7)+.45*pulse(13.2,1.25)
    // The eyes acquire the target first and ease back as the head catches up.
    const quick=1-exp(-dt*16),slow=1-exp(-dt*4.1)
    eyeX+=(targetX-eyeX)*quick;eyeY+=(targetY-eyeY)*quick
    x+=(targetX-x)*slow;y+=(targetY-y)*slow
    const breath=sin(t*1.48+.16*sin(t*.9)),shift=.28*sin(t*.82)
    const yaw=.258*x+.012*sin(t*.79),pitch=.089*y+.008*breath+.01*pulse(10,.45)
    const roll=.011*sin(t*.91)-.018*x
    torso.position.set(.035*shift,.008*breath,0)
    torso.rotation.set(0,.054*x,-.011*shift)
    head.rotation.set(pitch,yaw,roll)
    const smile=.145+.035*sin(t*.91)+.05*pulse(5.8,1.8)
    const brow=.068+.075*pulse(3,.76)+.055*pulse(13,.65)
    const v={
      gazeX:1.55*eyeX-.61*x+.036*sin(t*3.4),gazeY:1.09*eyeY-.32*y,
      mouthSmile:smile,zygomaticus:.88*smile,browInner:brow,browLeft:brow+.017*sin(t),browRight:brow,
      neckRight:.5*((1-cos(yaw))/(1-cos(.65))+sin(yaw)/sin(.65)),
      neckLeft:.5*((1-cos(yaw))/(1-cos(.65))-sin(yaw)/sin(.65)),
      neckTilt:roll/.07,neckNod:pitch/.09,inhale:breath,shoulderShift:shift
    }
    if(sample){
      channels.forEach((name,i)=>v[name]=sample[i])
      head.rotation.x+=.019*v.nod
      v.neckNod=head.rotation.x/.09
      v.browLeft+=.32*v.accent
      v.browRight+=.28*v.accent
      v.browInner+=.3*v.accent
    }
    for(const enamel of teeth)enamel.color.setHex(0xe5cfc3).multiplyScalar(.36+.64*T.MathUtils.smoothstep(v.jawOpen||0,0,.35))
    const lids=[blinkAt(t,0),blinkAt(t,1)]
    for(const {m,upper,side,keys} of controls){
      const close=lids[side]
      v.blink=close+(1-close)*(upper ? .05*smile+.14*max(0,v.gazeY):.18*smile)
      v.sweep=4*v.blink*(1-v.blink)
      for(const [name,i] of keys){
        const weight=v[name]??0
        m.morphTargetInfluences[i]=m.name==='Tongue'&&name==='hinge'?weight*(1-(v.tongueForward||0)):weight
      }
    }
    renderer.render(scene,camera)
  }
  function loop(now){
    frame=requestAnimationFrame(loop)
    if(now-last<32)return
    const dt=min(.06,(now-last)/1000)
    last=now
    time+=dt
    pose(time,dt)
  }
  function sync(){
    cancelAnimationFrame(frame)
    if(!paused&&visible&&!lost&&!document.hidden&&!$('theatre').open){
      last=performance.now()
      frame=requestAnimationFrame(loop)
    }
    button.setAttribute('aria-label',paused?'Resume 3D movement':'Pause 3D movement')
    button.innerHTML=icon(paused?'play':'pause')
    $('status3d').textContent=paused?'3D paused':'Live 3D'
  }
  function resize(){
    const pixels=min(1280,Math.ceil(canvas.clientHeight*min(2,devicePixelRatio*1.25)))
    if(!pixels||lost)return
    renderer.setSize(Math.round(pixels*1.5),pixels,false)
    pose(time,0)
  }
  button.onclick=()=>{paused=!paused;if(paused)welcome.pause();sync()}
  welcome.addEventListener('pause',()=>{if(!lost&&visible)pose(time,0)})
  reduced.onchange=()=>{paused=reduced.matches;sync()}
  new ResizeObserver(resize).observe(canvas)
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync()}).observe(canvas)
  new MutationObserver(sync).observe($('theatre'),{attributes:true,attributeFilter:['open']})
  document.addEventListener('visibilitychange',sync)
  canvas.addEventListener('webglcontextlost',()=>{lost=true;sync();fallback('WebGL context lost')})
  canvas.addEventListener('webglcontextrestored',()=>{lost=false;canvas.hidden=false;resize();still.hidden=true;button.hidden=false;sync()})
  resize()
  still.hidden=true
  button.hidden=false
  canvas.style.opacity='1'
  sync()
}
window.loadMatthew=bytes=>{delete window.loadMatthew;start(bytes).catch(fallback)}
const script=document.createElement('script')
script.src='media/idle-model.js'
script.onerror=()=>fallback('Missing model')
document.head.append(script)
