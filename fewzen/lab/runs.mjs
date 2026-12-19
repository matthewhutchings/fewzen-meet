// One long-lived offline worker per model. The server serialises requests.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

export function worker(python,file){
  let pending
  const child=spawn(python,['-u',fileURLToPath(new URL(file,import.meta.url))],{
    env:{HOME:process.env.HOME,PATH:process.env.PATH,HF_HUB_OFFLINE:'1'},
    stdio:['pipe','pipe','inherit']})
  const fail=()=>{pending?.reject(Error('Local model stopped'));pending=null}
  child.on('error',fail)
  child.on('exit',fail)
  child.stdin.on('error',fail)
  createInterface({input:child.stdout}).on('line',raw=>{
    if(!pending)return
    try{
      const result=JSON.parse(raw)
      if(result.error)throw Error('Model failed')
      if(result.cancellable){
        const job=pending
        function cancel(){
          if(pending===job&&!job.cancelled){job.cancelled=true;child.kill('SIGUSR1')}
        }
        if(job.signal?.aborted)cancel()
        else job.signal?.addEventListener('abort',cancel,{once:true})
        return
      }
      if(result.end){pending.resolve();pending=null}
      else if(pending.signal?.aborted){
        // The first response proves the worker has installed its signal handler.
        if(!pending.cancelled){pending.cancelled=true;child.kill('SIGUSR1')}
      }else pending.chunk(result)
    }catch{fail()}
  })
  process.once('exit',()=>child.kill())
  let tail=Promise.resolve()
  return (data,chunk,signal)=>{
    const run=tail.then(()=>new Promise((resolve,reject)=>{
    if(signal?.aborted)return resolve()
    if(pending||!child.stdin.writable||child.exitCode!==null)return reject(Error('Worker unavailable'))
    pending={resolve,reject,chunk,signal}
    child.stdin.write(JSON.stringify(data)+'\n')
    }))
    tail=run.catch(()=>{})
    return run
  }
}
