import {readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {createInterface} from 'node:readline/promises'

export function profileDirectory(cache){
  const matches=Object.entries(cache).filter(([id,p])=>
    /^(Default|Profile \d+)$/.test(id) && p.name?.toLowerCase()==='fewzen.com')
  if(matches.length!==1)throw Error('Expected exactly one Chrome profile called fewzen.com.')
  return matches[0][0]
}

export function openChrome(url){
  const file=join(homedir(),'Library/Application Support/Google/Chrome/Local State')
  const id=profileDirectory(JSON.parse(readFileSync(file)).profile.info_cache)
  execFileSync('/usr/bin/open',['-na','Google Chrome','--args','--profile-directory='+id,url])
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const input=createInterface({input:process.stdin,output:process.stdout})
  const link=(await input.question('Google Meet link (Return for Meet home): ')).trim().split('?')[0]
  input.close()
  if(link && !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(link))throw Error('Use a standard Google Meet link.')
  openChrome(link||'https://meet.google.com/')
  console.log('Opened your fewzen.com Chrome profile. This is a regular Meet tab without the AI participant.')
}
