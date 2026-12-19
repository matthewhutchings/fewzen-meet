import {randomBytes} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'

const file=new URL('extension/pair.local.json',import.meta.url)
export function pairing(){
  try{writeFileSync(file,JSON.stringify(randomBytes(32).toString('hex')),{mode:0o600,flag:'wx'})}
  catch(e){if(e.code!=='EEXIST')throw e}
  return JSON.parse(readFileSync(file))
}
pairing()
