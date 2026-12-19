// Render the fallback with the same pose, framing, transparency and lighting as the first frame.
import {chromium} from 'playwright-core'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

export async function renderPoster(out){
  const browser=await chromium.launch({channel:'chrome',args:['--enable-gpu','--use-angle=metal']})
  try{
    const page=await browser.newPage({viewport:{width:1600,height:930},deviceScaleFactor:2,reducedMotion:'reduce'})
    await page.addInitScript(()=>{
      const context=HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext=function(type,options){
        if(type==='webgl2')options={...options,preserveDrawingBuffer:true}
        return context.call(this,type,options)
      }
    })
    await page.goto(pathToFileURL(join(out,'index.html')).href)
    await page.waitForFunction(()=>document.querySelector('#status3d').textContent==='3D paused')
    const png=await page.locator('#portrait3d').evaluate(c=>c.toDataURL().split(',')[1])
    writeFileSync(join(out,'media','rest.png'),Buffer.from(png,'base64'))
  }finally{await browser.close()}
}
