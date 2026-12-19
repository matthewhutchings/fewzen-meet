import {readFile, writeFile} from 'node:fs/promises'
import {relative,join,dirname} from 'node:path'

export async function review(out,takes){
  const data=[]
  for(const {folder,portrait} of takes){
    const read=async name=>JSON.parse(await readFile(join(folder,name+'.json'),'utf8'))
    const {title,source,voice,lines,mouth,engine}=await read('script')
    const timing=await read('timing')
    data.push({
      base:relative(dirname(out),folder).split('/').filter(Boolean).map(encodeURIComponent).join('/'),
      title,portrait,voice,mouth,engine,version:source?.version,
      lines:timing.map(({line,reply,end,emotion,expression},i)=>({
        line,reply,end,emotion,expression,refs:(source?.services??[]).filter(s=>lines[i].services?.includes(s.id)).map(s=>s.id.toUpperCase()+' · '+s.title)
      }))
    })
  }
  const page=await readFile(new URL('./film_review.html',import.meta.url),'utf8')
  const json=JSON.stringify(data).replaceAll('<','\\u003c')
  await writeFile(out,page.replace('/*TAKES*/',()=>json))
}
