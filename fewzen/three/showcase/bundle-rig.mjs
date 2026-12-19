import {buildSync} from 'esbuild'
import {gzipSync} from 'node:zlib'
import {readFileSync,writeFileSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const here=fileURLToPath(new URL('.',import.meta.url))
const keep=new Set(('mouthSmile zygomaticus browInner browLeft browRight gazeX gazeY blink sweep '+
  'jawOpen hinge roundOpen lipSeal mouthPucker mouthStretch mouthBite lipUpperLift lipLowerDrop '+
  'lipRollUpper lipRollLower jawForward jawSide cornerLeft cornerRight buccinator masseter levatorLabii '+
  'mentalis orbicularisOris tongueUp tongueForward tongueDorsum tongueGroove '+
  'neckRight neckLeft neckNod neckTilt inhale shoulderShift').split(' '))

// Repack only the active controls and their referenced buffers. The original
// export also contains timed speech tracks and thousands of unused keyframes.
function headerModel(file){
  const glb=readFileSync(file)
  const end=20+glb.readUInt32LE(12)
  const scene=JSON.parse(glb.subarray(20,end).toString())
  delete scene.animations
  for(const mesh of scene.meshes){
    if(!mesh.weights)continue
    const names=mesh.extras.targetNames
    const filter=(_,i)=>keep.has(names[i])
    mesh.extras.targetNames=names.filter(filter)
    mesh.weights=mesh.weights.filter(filter).fill(0)
    for(const prim of mesh.primitives){
      prim.targets=prim.targets.filter(filter)
      if(!prim.targets.length)delete prim.targets
    }
    if(!mesh.weights.length){delete mesh.weights;delete mesh.extras.targetNames}
  }
  const keys=scene.meshes.flatMap(m=>m.extras?.targetNames||[])
  for(const k of keep)if(!keys.includes(k))throw Error('Missing Matthew morph '+k)
  const blocks=[],views=[],accessors=[],seen=new Map()
  let length=0
  function view(i){
    if(seen.has(i))return seen.get(i)
    const old=scene.bufferViews[i],start=end+8+(old.byteOffset||0)
    const bytes=glb.subarray(start,start+old.byteLength)
    seen.set(i,views.length)
    views.push({...old,byteOffset:length})
    const pad=(4-bytes.length%4)%4
    blocks.push(bytes,Buffer.alloc(pad))
    length+=bytes.length+pad
    return seen.get(i)
  }
  function accessor(i){
    const a=scene.accessors[i]
    if(a.sparse)throw Error('Unexpected sparse GLB')
    return accessors.push({...a,bufferView:view(a.bufferView)})-1
  }
  for(const mesh of scene.meshes)for(const p of mesh.primitives){
    if(p.indices!=null)p.indices=accessor(p.indices)
    for(const attr of [p.attributes,...(p.targets||[])])for(const k in attr)attr[k]=accessor(attr[k])
  }
  for(const img of scene.images)img.bufferView=view(img.bufferView)
  scene.accessors=accessors
  scene.bufferViews=views
  scene.buffers=[{byteLength:length}]
  const json=Buffer.from(JSON.stringify(scene))
  const padded=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)])
  const header=Buffer.alloc(20),bin=Buffer.alloc(8)
  header.write('glTF');header.writeUInt32LE(2,4)
  header.writeUInt32LE(28+padded.length+length,8)
  header.writeUInt32LE(padded.length,12);header.write('JSON',16)
  bin.writeUInt32LE(length);bin.write('BIN',4)
  return gzipSync(Buffer.concat([header,padded,bin,...blocks]),{level:3}).toString('base64')
}
export function bundleRig(src,base){
  const input=join(src,'Matthew-3D.glb'),asset=join(base,'idle-model.js')
  if([input,fileURLToPath(import.meta.url)].some(p=>statSync(p).mtimeMs>(statSync(asset,{throwIfNoEntry:false})?.mtimeMs||0))){
    // A classic script can also load the binary from a double-clicked file:// page.
    writeFileSync(asset,'window.loadMatthew("'+headerModel(input)+'")')
  }
  buildSync({entryPoints:[join(here,'header.mjs')],bundle:true,minify:true,format:'iife',
    banner:{js:'/* '+readFileSync(join(here,'../node_modules/three/LICENSE'),'utf8')+' */'},
    outfile:join(base,'header.js')})
}
