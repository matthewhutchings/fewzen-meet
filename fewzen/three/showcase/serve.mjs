// Loopback preview for the built presentation only. No access to raw captures or jobs.
import {createServer} from 'node:http'
import {createReadStream,statSync,readdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join,extname} from 'node:path'
const base=fileURLToPath(new URL('../../../.fewzen-avatar/showcase/',import.meta.url))
const allowed=new Set(readdirSync(join(base,'media')).map(x=>'/media/'+x))
const types={'.js':'text/javascript','.webp':'image/webp','.html':'text/html; charset=utf-8','.mp4':'video/mp4','.webm':'video/webm','.m4a':'audio/mp4','.jpg':'image/jpeg','.png':'image/png'}
const port=8793
createServer((req,res)=>{
 const fail=status=>{res.writeHead(status);res.end()}
 if(req.headers.host!=='127.0.0.1:'+port)return fail(403)
 if(!['GET','HEAD'].includes(req.method))return fail(405)
 const route=req.url.split('?')[0]
 if(route==='/favicon.ico')return fail(204)
 const key=route==='/'?'/index.html':route
 if(key!=='/index.html'&&!allowed.has(key))return fail(404)
 const file=join(base,key),type=types[extname(file)]
 const stats=statSync(file,{throwIfNoEntry:false})
 if(!type||!stats?.isFile())return fail(404)
 const {size}=stats
 let start=0,end=size-1
 if(req.headers.range){
  const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
  if(match){
   start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]))
   if(match[1]&&match[2])end=Math.min(end,Number(match[2]))
  }
  if(!match||start>end){res.setHeader('Content-Range','bytes */'+size);return fail(416)}
  res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size)
 }
 res.writeHead(req.headers.range?206:200,{'Content-Type':type,'Accept-Ranges':'bytes','Content-Length':end-start+1,'Cache-Control':'private, no-cache','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'})
 if(req.method==='HEAD')return res.end()
 const stream=createReadStream(file,{start,end})
 res.on('close',()=>stream.destroy())
 stream.on('error',()=>res.destroy())
 stream.pipe(res)
}).listen(port,'127.0.0.1',()=>console.log('Fewzen showcase · http://127.0.0.1:'+port))
