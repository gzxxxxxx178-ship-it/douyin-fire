import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

function atomic(path,value) {
  writeFileSync(path+'.tmp',JSON.stringify(value),{flush:true})
  renameSync(path+'.tmp',path)
}

function read(path) {
  try { return readFileSync(path,'utf8') }
  catch (e) { if(e.code!=='ENOENT') throw e }
}

// Only saved plan settings enter these snapshots. Never copy logs, browser
// profiles, live send locks or transient scheduler state into the rotation.
export function planStorage(dir,validate,today) {
  const file=join(dir,'state.json')
  const folder=join(dir,'backups')
  const slot=n=>join(folder,'plans-'+n+'.json')
  let latest, backupIssue=false, scanned=false
  function plans(jobs) {
    const result=jobs.map(validate)
    if (new Set(result.map(j=>j.id)).size!==result.length) throw Error('重复的计划')
    return result
  }
  function scan() {
    let present=false
    for (let n=0;n<3;n++) {
      const raw=read(slot(n))
      if (raw===undefined) continue
      present=true
      try {
        const {seq,jobs}=JSON.parse(raw)
        if (!Number.isSafeInteger(seq) || seq<1 || seq%3!==n) continue
        const clean=plans(jobs)
        if (!latest || seq>latest.seq) latest={seq,jobs:clean}
      } catch { /* Try the other slots before giving up. */ }
    }
    scanned=true
    return present
  }
  function snapshot(data) {
    try {
      if (!scanned) scan()
      if (!latest && !data.jobs.length) return
      const jobs=plans(data.jobs)
      if (latest && JSON.stringify(jobs)===JSON.stringify(latest.jobs)) { backupIssue=false; return }
      const seq=(latest?.seq??0)+1
      mkdirSync(folder,{recursive:true})
      atomic(slot(seq%3),{seq,jobs})
      latest={seq,jobs}
      backupIssue=false
    } catch { backupIssue=true } // Backup failure must never undo a committed send lock.
  }
  return {
    get backupIssue(){return backupIssue},
    load(){
      const raw=read(file)
      if (raw!==undefined) {
        let state
        try {
          const parsed=JSON.parse(raw)
          plans(parsed.jobs)
          if (!parsed.days || typeof parsed.days!=='object' || Array.isArray(parsed.days) ||
            !Array.isArray(parsed.logs) || parsed.jobs.some(j=>typeof j.enabled!=='boolean' ||
              (j.messageIndex!==undefined && (!Number.isInteger(j.messageIndex) || j.messageIndex<0 ||
                j.messageIndex>(j.alternatives?.length??0))) ||
              typeof j.start!=='string' || (j.enabled && j.checked!==true)) ||
            Object.values(parsed.days).some(d=>typeof d!=='string' || !/^\d{4}-\d\d-\d\d$/.test(d))) {
            throw Error('记录不完整')
          }
          state=parsed
        } catch { /* Restore only if the primary was actually missing or invalid. */ }
        if (state) {
          // A valid JSON file may have lost an entry in the days index.
          // Prefer the surviving evidence of an attempt to an unlocked retry.
          const day=today()
          for(const j of state.jobs) {
            if(j.importedDay===day || j.pendingDay===day || (j.lastRun?.day===day && j.lastRun.kind==='sent'))
              state.days[j.id]=day
          }
          snapshot(state)
          return state
        }
      }
      const present=scan()
      if (!latest) {
        if (raw===undefined && !present) return {jobs:[],days:{},logs:[]}
        throw Error('配置与备份均无法验证，已停止调度')
      }
      // The last outcome is unknowable. Never restore an unlocked active plan.
      const day=today()
      const jobs=latest.jobs.map(j=>({...j,enabled:false,checked:false,start:'',pendingDay:day}))
      const state={jobs,days:Object.fromEntries(jobs.map(j=>[j.id,day])),logs:[],restoredDay:day}
      atomic(file,state)
      return state
    },
    write(data, plansChanged = true) {
      atomic(file,data)
      if (plansChanged || backupIssue || !scanned) snapshot(data)
    }
  }
}
