import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

const current=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version
const endpoint='https://api.github.com/repos/gzxxxxxx178-ship-it/douyin-fire/releases/latest'
const interval=86400000
const valid=v=>typeof v==='string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v)

export function updates(dir,alert,{request=fetch,now=Date.now}={}) {
  const file=join(dir,'updates.json')
  let cached, pending, state={status:'idle'}
  try {
    const data=JSON.parse(readFileSync(file,'utf8'))
    if (valid(data.version) && Number.isFinite(data.at)) cached=data
  } catch { /* Optional, independent of scheduling. */ }
  function result(version) {
    const values=version.split('.').map(Number)
    const parts=current.split('.').map(Number)
    const i=parts.findIndex((v,k)=>v!==values[k])
    return {status:i>=0 && values[i]>parts[i]?'available':'current',version}
  }
  async function check(force=false) {
    if (pending) return pending
    if (!force && cached && now()>=cached.at && now()-cached.at<interval) {
      return state=result(cached.version)
    }
    pending=(async()=>{
      try {
        const response=await request(endpoint,{redirect:'error',signal:AbortSignal.timeout(8000),
          headers:{Accept:'application/vnd.github+json','User-Agent':'Shihuo-Update'}})
        if (!response.ok) throw Error()
        const {tag_name:tag,draft,prerelease}=await response.json()
        if (draft || prerelease || typeof tag!=='string' || !tag.startsWith('v') || !valid(tag.slice(1))) throw Error()
        const next=result(tag.slice(1))
        const notify=!force && next.status==='available' && cached?.version!==next.version
        cached={version:next.version,at:now()}
        try { writeFileSync(file,JSON.stringify(cached)) } catch { /* Cache is optional. */ }
        if (notify) alert('update')
        return state=next
      } catch { return state={status:'offline'} }
    })()
    try { return await pending } finally { pending=undefined }
  }
  return {check, status:()=>pending??Promise.resolve(state), start(){
    let timer, stopped=false
    async function cycle() {
      const latest=await check()
      if (stopped) return
      const age=cached ? now()-cached.at : 0
      const delay=latest.status==='offline' ? 3600000 : interval-Math.max(0,age)
      timer=setTimeout(cycle,Math.max(60000,delay))
      timer.unref()
    }
    void cycle()
    return ()=>{ stopped=true; clearTimeout(timer) }
  }}
}
