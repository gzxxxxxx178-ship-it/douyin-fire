import {Scheduler,storage,clock,requireThat} from './scheduler.js'
import {Douyin} from './chat.js'
import {progress,formatProgress} from './progress.js'

function combine(rows) {
  if (rows.length===1) return rows[0]
  const totals={total:0,sent:0,skip:0,failed:0,uncertain:0,waiting:0,legacy:0}
  for(const row of rows) for(const key in totals) totals[key]+=row[key]
  const priority=['red','orange','green','gray']
  const first=rows.slice().sort((a,b)=>priority.indexOf(a.color)-priority.indexOf(b.color))[0]
  const times=rows.map(r=>r.when).filter(t=>/^(明日)?\d\d:\d\d$/.test(t)).sort()
  const when=rows.some(r=>r.when==='到期')?'到期':times[0]||first?.when||'无'
  return {...totals,color:first?.color||'gray',state:first?.state||'全暂停',when}
}

export class Fleet {
  constructor(accounts,{context,launch,changed,alert,now=Date.now,report,controls}={}) {
    Object.assign(this,{accounts,context,launch,alert,now,report,controls})
    this.changed=()=>{this.publish();changed?.()}
    this.services=new Map()
    this.created=performance.now()
    for(const a of accounts.data.items) if(!a.archived) this.load(a)
    this.current=this.services.get(accounts.data.current)
    requireThat(this.current || !context,'当前账号配置损坏，请检查备份。')
  }
  load(a) {
    try {
      const dir=this.accounts.dir(a.id)
      const chat=this.context && a.id===this.accounts.data.current ? new Douyin(this.context,a.owner) : {
        owner:a.owner,
        process:async(...args)=>{
          this.background??=await this.launch(dir,a.id)
          return new Douyin(this.background,a.owner).process(...args)
        }
      }
      const s=new Scheduler(storage(dir,this.now),chat,this.now,this.changed,this.alert)
      s.blocked=()=>!this.accounts.eligible(a.id)
      s.forceCheck=(job,day)=>{
        const cutoff=this.accounts.get(a.id).catchUp
        return cutoff?.day===day && job.time<=cutoff.time
      }
      this.services.set(a.id,s)
    } catch {this.alert?.('storage')}
  }
  get list(){return [...this.services.values()]}
  get busy(){return this.verifying || this.draining || this.list.some(s=>s.busy)}
  get lastProgress(){return Math.max(this.created,...this.list.map(s=>s.lastProgress))}
  get retryAfter(){return Math.min(...this.list.filter(s=>!s.blocked() && s.retryAfter).map(s=>s.retryAfter),Infinity)}
  online(){return this.list.map(s=>s.online()).some(Boolean)}
  close(){
    this.closing=true
    for(const s of this.list) s.closing=true
  }
  async action(op) {
    await Promise.all(this.list.filter(s=>!s.fault && (op==='pauseAll' || !s.data.loginHold)).map(s=>s.action(op)))
  }
  summary() {
    const {current,multi,items}=this.accounts.data
    const rows=items.map(({name,id,color,paused,archived,owner})=>{
      const s=this.services.get(id)
      return {name,id,color,paused,archived,bound:!!owner,active:this.accounts.eligible(id),
        jobs:s?.data.jobs.length,summary:s && progress(s)}
    })
    return {current,multi,rows,total:combine(rows.filter(r=>r.summary).map(r=>r.summary))}
  }
  publish(){
    if(!this.report)return
    const active=this.list.filter(s=>!s.blocked())
    const summary=combine(active.map(s=>progress(s)))
    const fault=this.accounts.data.items.some(a=>!a.archived && !this.services.has(a.id)) || active.some(s=>s.fault)
    if(fault) Object.assign(summary,{color:'red',state:'调度停止'})
    const line='stats:'+summary.color+':'+formatProgress(summary)
    if(line!==this.last){this.last=line;this.report(line)}
    if(!this.controls)return
    const flags=[this.list.some(s=>!s.fault && s.data.jobs.some(j=>j.enabled)),
      !this.busy && this.list.some(s=>!s.fault && !s.data.loginHold && s.data.jobs.some(j=>j.suspended && j.checked)),
      active.some(s=>s.retryAfter>s.now()),active.some(s=>s.data.loginHold),fault,
      this.list.some(s=>s.store.backupIssue),this.list.some(s=>s.data.restoredDay===clock(s.now()).day)]
    const command='controls:'+flags.map(v=>v?'1':'0').join('')+':'+summary.failed+':'+summary.uncertain
    if(command!==this.previous){this.previous=command;this.report(command)}
  }
  async manage({op,id,name,color,value,confirmed}) {
    const a=this.accounts
    const s=this.current
    requireThat(!this.busy || (op==='pause' && value===true),'任务正在处理，请稍后重试。')
    switch(op) {
      case 'verify': {
        this.verifying=true
        try {
          const ids=s.data.jobs.map(j=>j.id)
          const owner=await s.chat.identity(ids)
          requireThat(!this.closing && ids.every(id=>id.split(':').slice(2).includes(owner)),'计划中有其他账号的会话，请先核对。')
          a.bind(a.data.current,owner)
          s.chat.owner=owner
          s.binding=s.importPreview=null
        } finally {this.verifying=false}
        break
      }
      case 'add': this.load(a.get(a.add(name,color))); break
      case 'rename': a.rename(id,name,color); break
      case 'pause':
        a.pause(id,value)
        if(value && this.services.get(id)?.batch?.sending)this.services.get(id).batch.stopped=true
        break
      case 'mode':
        requireThat(typeof value==='boolean' && confirmed===true && a.current.owner,'请先验证身份并确认模式。')
        a.mode(value)
        break
      case 'archive':
        a.archive(id,value)
        if(value)this.services.delete(id)
        else this.load(a.get(id))
        break
      case 'purge':
        requireThat(confirmed===true,'请确认清除。')
        a.purge(id,name)
        break
      case 'switch':
        requireThat(this.services.has(id) && confirmed===true,'目标账号不可用。')
        a.select(id)
        this.close()
        return
      default: requireThat(false,'账号操作无效。')
    }
    this.changed()
  }
  async drain(signal) {
    if(this.busy || this.closing)return
    this.draining=true
    try {
      for(const service of this.list) {
        if(signal?.aborted || this.closing)break
        if(service.blocked())continue
        try {await service.drain(signal)}
        catch {service.fault=true;this.alert?.('storage')}
        finally {
          const context=this.background
          this.background=undefined
          if(context)await context.close()
        }
      }
    } finally {
      this.draining=false
      this.created=performance.now()
      this.changed()
    }
  }
}
