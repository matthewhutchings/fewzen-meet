// Server-side only. readRoster must come from a trusted meeting identity
// provider, never from chat, a caption, a display name or the portrait UI.
// Include every external participant, even those with no verified address.
const business=Object.freeze({portrait:'business',workspaceId:null,tools:Object.freeze([])})
const address=value=>typeof value==='string' && /^[^\s@]+@[^\s@]+$/.test(value.trim())
  ? value.trim().toLowerCase() : null

async function meetingScope(api,readRoster){
  try{
    const roster=await readRoster()
    if(roster?.complete!==true || !Array.isArray(roster.external) || !roster.external.length)return business
    const addresses=roster.external.map(p=>p.verified===true && address(p.email))
    if(!addresses.every(Boolean))return business
    const {workspaces}=await api.call('list_workspaces')
    const latest=await readRoster()
    if(latest?.complete!==true || !Array.isArray(latest.external) || latest.external.length!==addresses.length ||
       !latest.external.every((p,i)=>p.verified===true && address(p.email)===addresses[i]))return business
    if(!Array.isArray(workspaces)||workspaces.some(w=>!w.id||!Array.isArray(w.clients)))return business
    const matches=addresses.map(email=>workspaces.filter(w=>w.clients.some(c=>address(c.email)===email)))
    const id=matches[0][0]?.id
    if(typeof id!=='string'||matches.some(ws=>ws.length!==1||ws[0].id!==id))return business
    return {portrait:'studio',workspaceId:id,name:matches[0][0].name}
  }catch{return business}
}

// Bind the workspace internally. Recheck on each use and after network I/O.
// Never return the staff snapshot, transcripts or the directory to the model.
export async function meetingSession(api,readRoster){
  const scope=await meetingScope(api,readRoster)
  if(!scope.workspaceId)return business
  const id=scope.workspaceId
  let revoked=false
  return Object.freeze({
    portrait:'studio',workspaceId:id,tools:Object.freeze(['workspaceName']),
    async call(tool,...args){
      if(tool!=='workspaceName'||args.length)throw Error('Denied tool or arguments')
      if(revoked)throw Error('Client scope revoked')
      const current=await meetingScope(api,readRoster)
      if(revoked||current.workspaceId!==id||typeof current.name!=='string'){
        revoked=true
        throw Error('Client scope no longer verified')
      }
      return current.name
    }
  })
}
