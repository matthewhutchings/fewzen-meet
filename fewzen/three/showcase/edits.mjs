// Keep the approved final edits together with their matching localised artwork.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {copyFileSync,readFileSync} from 'node:fs'

export function postEdits(source,base,probe,run){
  const editions=[
    ['en-GB','English'],['es-ES','Español'],['it','Italiano'],
    ['de','Deutsch'],['fr','Français'],['nl','Nederlands'],
    ['pl','Polski'],['pt-BR','Português (Brasil)'],['sv','Svenska']
  ]
  function clip(key,title,desc,lang,label){
    const stem='Fewzen-'+key,file=stem+'.mp4',input=join(source,file)
    const info=probe(input),{width,height}=info.streams.find(s=>s.codec_type==='video')
    const poster=stem+(label?'.webp':'.jpg')
    copyFileSync(input,join(base,file))
    if(label)copyFileSync(join(source,'Thumbnails',poster),join(base,poster))
    else run('-ss','9','-i',input,'-frames:v','1','-vf','scale=840:-2','-q:v','2',join(base,poster))
    const cc=key==='en-GB'
      ?execFileSync('unzip',['-p',join(source,'Fewzen-Vercel-All-9.zip'),stem+'.vtt'],{encoding:'utf8'})
      :readFileSync(join(source,'Fewzen-'+(label?key:'English')+'.vtt'),'utf8')
    if(!cc.startsWith('WEBVTT')||!cc.includes('-->'))throw Error('Invalid captions for '+key)
    return {id:'edit-'+key,category:label?'Languages':'Post-production',title,desc,file,poster,width,height,
      lang,label,cc,silent:false,duration:+info.format.duration}
  }
  return [
    ...editions.map(([lang,label])=>clip(lang,'What does Fewzen do? · '+label,
      'The finished homepage film with localised narration, graphics and captions.',lang,label)),
    clip('English','Original English take','Matthew presents in a home office with changes in framing.','en-GB'),
    clip('Fixed','Fixed framing','The same English script with a steady camera and a softened background.','en-GB')
  ]
}
