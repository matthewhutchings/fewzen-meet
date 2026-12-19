// Reuse the homepage's offline caption fallback and booking button.
import { execFileSync } from 'node:child_process'
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'

const cwd = resolve('../../.fewzen-avatar/three-test/fewzen-intro')
const html = await readFile('../../.fewzen-avatar/films/business-teh3Sw/web/index.html', 'utf8')
const video = 'Fewzen-3D-intro.mp4'
const player = html
  .replace('src="fewzen.mp4"', 'src="' + video + '"')
  .replace('AI avatar', '3D avatar')
  .replace(
    "const v=document.querySelector('video'),track=",
    `const v=document.querySelector('video')
v.addEventListener('loadedmetadata', addCaptions, {once:true})
if(v.readyState>=1) addCaptions()
function addCaptions(){
if(v.textTracks.length) return
const track=`,
  )
  .replace('</script>', '}\n</script>')
await writeFile(join(cwd, 'index.html'), player)
await copyFile('../../.fewzen-avatar/matthew/homepage.txt', join(cwd, 'transcript.txt'))
execFileSync(
  'ffmpeg',
  ['-v', 'error', '-y', '-i', 'poster.png', '-frames:v', '1', '-q:v', '2', 'poster.jpg'],
  { cwd },
)
execFileSync(
  'zip',
  ['-q', '-0', 'Fewzen-3D-web.zip', 'index.html', video, 'poster.jpg', 'Fewzen.vtt', 'transcript.txt'],
  { cwd },
)
