// Pose weights are evaluated against the playback clock, never a frame counter.
function speechPose(time,phones,level,method,elapsed=time){
  const clip=x=>Math.max(0,Math.min(1,x))
  const energy=clip((level-.004)*8)
  function shape(at){
    if(method==='volume'||!phones.length)return 2.45*energy
    let prev=0
    for(const [p,end] of phones){
      if(end>at)break
      if(!'ˈˌː'.includes(p))prev=p
    }
    let p=phones.find(([,end])=>end>at)?.[0]||' '
    if('ˈˌː'.includes(p))p=prev
    if('mpb'.includes(p))return 0
    if('uʊwɔoɒ'.includes(p))return 'uʊw'.includes(p)?5:6
    if('iɪeɛj'.includes(p))return 4
    if('aɑæʌɐ'.includes(p))return 3
    if('əɜɚɹr'.includes(p))return 2
    if('fvθðstzʃʒʧʤ'.includes(p))return 1
    return Math.min(1.6,energy*1.9)
  }
  const lips=new Map()
  const add=(id,w)=>lips.set(id,(lips.get(id)||0)+w)
  for(const [offset,weight] of [[-.040,.12],[-.020,.21],[0,.34],[.020,.21],[.040,.12]]){
    const v=shape(time+offset+.018),a=Math.floor(v)
    add(a,(1-v+a)*weight)
    if(v>a)add(a+1,(v-a)*weight)
  }
  let head=[[0,1]]
  if(method==='expressive'){
    const t=elapsed%6
    const path=[[0,0],[.36,7],[.82,0],[1.37,1],[1.78,0],[1.85,5],[1.90,4],[1.96,5],[2.04,0],
      [2.34,3],[2.51,6],[2.7,3],[2.98,0],[3.64,2],[4.34,0],[4.82,7],[5.25,0],[5.32,5],[5.37,4],[5.46,0],[6,0]]
    const k=path.findIndex(([end])=>end>t)
    const [start,a]=path[k-1],[end,b]=path[k]
    const w=.5-.5*Math.cos(Math.PI*(t-start)/(end-start))
    head=[[a,1-w],[b,w]]
  }
  return head.flatMap(([i,h])=>[...lips].map(([j,l])=>[i,j,h*l])).filter(v=>v[2]>.003)
}
function speechLevel(samples,t,rate){
  let sum=0,count=0
  for(let n=Math.max(0,Math.floor((t-.024)*rate));n<Math.min(samples.length,(t+.025)*rate);n+=3){
    sum+=samples[n]*samples[n];count++
  }
  return Math.sqrt(sum/(count||1))
}
if(typeof module!=='undefined')module.exports={speechPose,speechLevel}
