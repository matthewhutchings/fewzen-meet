import {openChrome} from './chrome.mjs'

// Give the normal alarm a chance to respond first. A running Chrome process on
// macOS does not imply a normal window in the profile that owns the extension.
export function wakeProfile(){
  console.log('Opening the fewzen.com Chrome profile to reach Fewzen Meet Local…')
  try{openChrome('http://127.0.0.1:47831/fewzen-start')}
  catch(e){console.error('Open a normal fewzen.com Chrome window manually.',e.message)}
}

export function startupPage(req,res){
  if(req.method!=='GET'||req.headers.host!=='127.0.0.1:47831'||req.url!=='/fewzen-start')return false
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"})
  res.end(`<!doctype html><meta charset="utf-8"><title>Fewzen · Chrome connection</title>
    <style>body{background:#10191a;color:#effff8;font:18px/1.6 system-ui;max-width:540px;margin:18vh auto;padding:24px}h1{color:#aaedcb}</style>
    <h1>Fewzen AI</h1><p>Keep this Chrome window open. Check Terminal for the connection result.</p>
    <p>If Terminal is still waiting after 30 seconds, open Extensions in this profile and reload Fewzen Meet Local.</p>`)
  return true
}
