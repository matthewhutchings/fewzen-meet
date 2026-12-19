import {welcomeTrack} from './welcome.mjs'
import {bundleRig} from "./bundle-rig.mjs"
import {postEdits} from './edits.mjs'
import {fileURLToPath} from 'node:url'
import {join,resolve,extname} from 'node:path'
import {copyFileSync,readFileSync,writeFileSync,existsSync,mkdirSync,statSync,readdirSync} from 'node:fs'
import {execFileSync as exec} from 'node:child_process'

const here=fileURLToPath(new URL('.',import.meta.url))
const root=resolve(here,'../../../.fewzen-avatar'),src=join(root,'three-test')
const out=join(root,'showcase'),base=join(out,'media')
mkdirSync(base,{recursive:true})
bundleRig(src,base)
const read=p=>readFileSync(p,'utf8'),json=p=>JSON.parse(read(p))
const run=(...args)=>exec('ffmpeg',['-nostdin','-v','error','-y',...args])
const probe=f=>JSON.parse(exec('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height','-of','json',f]))
const time=s=>new Date(Math.round(s*1000)).toISOString().slice(11,23)
const subtitles=f=>'WEBVTT\n\n'+json(join(src,f,'timing.json')).map(r=>time(r.reply)+' --> '+time(r.end)+'\n'+r.line+'\n').join('\n')
const intro=read(join(src,'fewzen-intro/Fewzen.vtt')),short=subtitles('../films/business-1HjKcF')
const films=[]
function film(id,category,title,desc,path,seek,cc=intro){
 const input=join(src,path),file=id+extname(path),dest=join(base,file)
 if(!existsSync(dest)||statSync(input).mtimeMs>statSync(dest).mtimeMs){
   if(id==='quote')run('-i',input,'-map','0:v:0','-map','0:a:0','-c:v','libx264','-crf','22','-threads','7','-preset','veryfast','-pix_fmt','yuv420p','-c:a','copy','-movflags','+faststart',dest)
   else copyFileSync(input,dest)
 }
 const info=probe(dest), {width,height}=info.streams.find(s=>s.codec_type==='video')
 const alpha=file.endsWith('webm')
 const poster=id+(alpha?'.png':'.jpg')
 if(!existsSync(join(base,poster))||statSync(dest).mtimeMs>statSync(join(base,poster)).mtimeMs)
 run('-ss',String(seek),...(alpha?['-c:v','libvpx-vp9']:[]),'-i',dest,'-frames:v','1','-vf',alpha?'scale=1600:-2,format=rgba':'scale=840:-2','-q:v','2',join(base,poster))
 const silent=!info.streams.some(s=>s.codec_type==='audio')
 films.push({id,category,title,desc,file,poster,width,height,silent,cc:silent?null:cc,duration:+info.format.duration,chapters:id==='quote'?json(join(src,'presentation/chapters.json')):null})
}
const work='Films',cam='Camera',act='Performance',rig='Anatomy',mouth='Speech'
film('intro',work,'Introducing Fewzen','A branded homepage film with Matthew, on-screen titles and a call to action.','fewzen-intro/Fewzen-3D-intro.mp4',1.8)
film('turn',rig,'A full 360° view','Follow the camera from the face to the nape and back. The ears, hair and neck stay in view as the perspective changes.','Matthew-360-HQ.mp4',4.35)
film('moods',act,'One line, four emotions','Confidence, curiosity, concern and amusement. Watch how the eyebrows, cheeks and head change the delivery.','acting/Matthew-emotions.mp4',2.1,subtitles('acting/confidence'))
film('tracking',cam,'Following the lens','Both cameras follow the same path. Matthew holds his original eyeline on the left and follows the lens on the right. Compare at 8 and 18 seconds.','camera/Matthew-tracking.mp4',8)
film('engines',mouth,'Three ways to animate speech','Compare timed phonemes, the experimental UniTalker blend and a replay of HeadAudio on the same voice track.','mouth-v2/Engines.mp4',1.75)
film('transparent',cam,'A transparent presenter','Change the colour behind Matthew as the camera moves. This WebM includes fine transparency around the hair. Use Chrome for alpha playback.','camera/Matthew-transparent.webm',8)
film('quote',work,'From enquiry to quote','A ten-minute training film following a kitchen fitter from the first phone call to a checked quote. Jump between twelve chapters.','presentation/Fewzen-10min.mp4',1.5,read(join(src,'presentation/Fewzen.vtt')))
film('muscles',rig,'Under the skin','Compare the textured face with the underlying muscle controls around the jaw, cheeks and neck.','Matthew-muscles.mp4',2.8,short)
film('position',cam,'Space for graphics','Turn the shoulders, face the camera and place Matthew to one side to leave space for titles or a product demonstration.','pose/tracking/film.mp4',8)
film('adaptive',act,'Speech-led gestures','Compare the earlier performance on the left with gestures driven by vocal emphasis and pauses on the right.','acting/Matthew-comparison.mp4',12)
film('blink',rig,'Anatomy of a blink','A slow close-up compares eyelid detail and the edges of the lashes during a blink.','Matthew-lid-detail.mp4',1.8)
film('mouth',mouth,'Rebuilding the mouth','The earlier rig and the new dental geometry, lip controls and tongue motion share one narration.','mouth-v2/Matthew-mouth.mp4',1.7)
film('cinematic',cam,'A cinematic camera move','A slow arc and push-in with subtle eye and head tracking.','camera/following/film.mp4',16.1)
film('locked',cam,'An off-camera eyeline','Matthew keeps looking towards a fixed point as the camera moves. Useful for an interview setup.','camera/locked/film.mp4',8)
film('groom',rig,'Hair, brows and stubble','A moving comparison of the finished portrait and the individual strands on the mesh.','Matthew-hair-tour.mp4',2.5,short)
film('neural',mouth,'UniTalker blend','Neural jaw and lip motion combined with timed consonant contacts. This experiment uses prerecorded audio.','mouth-v2/unitalker/film.mp4',4)
film('timed',mouth,'Timed speech','The English speech model estimates sounds directly from the narration to drive lip and tongue contacts.','mouth-v2/new/film.mp4',2.2)
film('head',mouth,'HeadAudio replay','An audio-only motion estimate on the same recording. Live speech uses this processor with audio arriving in smaller chunks.','mouth-v2/headaudio/film.mp4',8)
film('neck',act,'Head and shoulder movement','Watch the relationship between the turning head, neck and anchored shoulders.','Matthew-neck-motion.mp4',4.2,short)
film('skin',rig,'Skin detail','A close look at the texture of the forehead, eye area and cheeks across two iterations.','Matthew-skin-comparison.mp4',2.2,short)
film('tongue',mouth,'Tongue movement','A slow-motion study of the tongue behind the teeth and lower lip.','Matthew-tongue-slow.mp4',2)
film('uhd',work,'The 4K sample','A short 3840 × 2160 export for close inspection. Playback quality depends on your display.','profiles/4k.mp4',1.3,subtitles('profiles'))
films.push(...postEdits(resolve(root,'../outputs'),base,probe,run))
for(const [id,title,desc] of [
 ['diagram','One diagram in two languages','The English and Spanish versions of the same three-step animation.'],
 ['tone','One voice, two expressions','Confidence on the left and amusement on the right, both using the same audio.'],
 ['eyeline','Two ways to direct the gaze','A fixed eyeline on the left and camera tracking on the right.'],
 ['diction','Lip movement at half speed','Original model on the left and the revised lip and tongue controls on the right.']
]){
 const file=id+'.mp4',poster=id+'.jpg'
 const {format,streams}=probe(join(base,file))
 const silent=!streams.some(s=>s.codec_type==='audio')
 const cc=silent?null:'WEBVTT\n\n00:00:00.180 --> 00:00:02.100\nWhen a customer asks for a quote,\n\n00:00:02.100 --> 00:00:04.900\nhow many times does your team\ntype in the same details?\n'
 films.push({id,title,desc,category:'Comparisons',width:1600,height:900,duration:+format.duration,file,poster,silent,cc})
}
const jobs=join(root,'generation/jobs')
// Only the reviewed Fewzen introductions, never the rest of the job queue.
const voiceIds=[['3886','English'],['09d6','Français'],['f716','Deutsch'],['cb1e','Español'],['9476','Italiano'],['9892','Nederlands'],['b60a','Polski'],['d6ba','Português'],['d139','Svenska']]
const voices=voiceIds.map(([prefix,name])=>{
 const matches=readdirSync(jobs).filter(x=>x.startsWith('gen_'+prefix))
 if(matches.length!==1)throw Error('Missing or ambiguous voice sample '+prefix)
 const folder=join(jobs,matches[0]),{language:lang}=json(join(folder,'script.json'))
 const file='voice-'+lang+'.m4a'
 copyFileSync(join(folder,'narration.m4a'),join(base,file))
 return {file,lang,name,lines:json(join(folder,'timing.json')).map(({reply,end,line})=>[reply,end,line])}
})
const welcome=welcomeTrack(jobs,base)
const html=read(join(here,'index.html')).replace('/*PREVIEWS_CSS*/',()=>read(join(here,'previews.css'))).replace('/*PREVIEWS_JS*/',()=>read(join(here,'previews.js'))).replace('<!--HIGHLIGHTS-->',()=>read(join(here,'highlights.html'))).replace('<!--BENCHMARKS-->',()=>read(join(here,'benchmarks.html'))).replace('/*DATA*/{}',()=>JSON.stringify({films,voices,welcome}).replaceAll('<','\\u003c'))
writeFileSync(join(out,'index.html'),html)
console.log(out,films.length,voices.length)
const posterPath=join(base,'rest.png')
if(['idle-model.js','header.js'].some(file=>statSync(join(base,file)).mtimeMs>(statSync(posterPath,{throwIfNoEntry:false})?.mtimeMs||0))){
  const {renderPoster}=await import('./poster.mjs')
  await renderPoster(out)
}
