import {existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Notice,requireThat,clock} from './domain.js'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const colors=['orange','blue','green','purple','rose']
function label(name) {
  requireThat(typeof name==='string' && name.trim() && name.length<=20 && !/[\x00-\x1f]/.test(name),'请输入 1 到 20 个字符的账号备注。')
  return name.trim()
}
function validate(data) {
  const ids=new Set(), owners=new Set(), names=new Set()
  requireThat(data.version===1 && Array.isArray(data.items) && typeof data.multi==='boolean' &&
    data.items[0]?.id==='main' && (!data.items[0].archived) && (data.items.length===1 || data.items[0].owner),'账号清单异常。')
  for(const a of data.items) {
    requireThat((a.id==='main'||uuid.test(a.id)) && !ids.has(a.id) && colors.includes(a.color) &&
      typeof a.paused==='boolean' && typeof a.archived==='boolean','账号记录异常。')
    requireThat(!names.has(label(a.name)),'账号备注不能重复。')
    if(a.owner!==null) {
      requireThat(typeof a.owner==='string' && /^[1-9]\d*$/.test(a.owner),'身份记录异常。')
      requireThat(!owners.has(a.owner),'该抖音账号已绑定，请切换到原账号或恢复已移除的账号。')
      owners.add(a.owner)
    }
    ids.add(a.id)
    names.add(a.name)
  }
  requireThat(data.items.some(a=>a.id===data.current && !a.archived),'找不到当前账号。')
}

export class Accounts {
  constructor(root,now=Date.now) {
    this.root=root
    this.file=join(root,'accounts.json')
    this.now=now
    this.folder=join(root,'accounts')
    mkdirSync(root,{recursive:true})
    if(existsSync(this.file)) {
      try {
        this.data=JSON.parse(readFileSync(this.file,'utf8'))
        validate(this.data)
      } catch {throw new Notice('账号清单无法验证，已停止调度。')}
    } else {
      requireThat(!existsSync(this.folder),'账号清单丢失，已停止调度。')
      this.data={version:1,current:'main',multi:false,items:[
        {id:'main',name:'主账号',color:'orange',owner:null,paused:false,archived:false}
      ]}
    }
  }
  get current() {return this.get(this.data.current)}
  get(id) {
    const account=this.data.items.find(a=>a.id===id)
    requireThat(account,'找不到该账号。')
    return account
  }
  dir(id) {
    this.get(id)
    if(id==='main') return this.root
    const dir=join(this.folder,id)
    for(const path of [this.folder,dir]) {
      if(existsSync(path)) requireThat(!lstatSync(path).isSymbolicLink(),'账号目录不能为链接。')
    }
    return dir
  }
  eligible(id) {
    const a=this.get(id)
    return !a.archived && !a.paused && (a.owner!==null || id==='main') &&
      (this.data.multi || id===this.data.current)
  }
  write(change) {
    const next=structuredClone(this.data)
    change(next)
    validate(next)
    try {
      writeFileSync(this.file+'.tmp',JSON.stringify(next),{flush:true})
      renameSync(this.file+'.tmp',this.file)
    } catch { throw new Notice('账号设置写入失败，已保留原设置。') }
    this.data=next
  }
  update(id,patch) {
    this.get(id)
    this.write(d=>Object.assign(d.items.find(a=>a.id===id),patch))
  }
  add(name,color) {
    requireThat(this.get('main').owner,'添加前请在主账号验证身份。')
    const id=randomUUID()
    this.write(d=>d.items.push({id,name:label(name),color,owner:null,paused:true,archived:false}))
    return id
  }
  rename(id,name,color) {this.update(id,{name:label(name),color})}
  bind(id,owner) {
    const a=this.get(id)
    requireThat(typeof owner==='string' && (!a.owner || a.owner===owner),'登录身份与原账号不一致。')
    requireThat(!this.data.retired?.some(r=>r.owner===owner && r.day===clock(this.now()).day),'该身份今天刚清除，请明天再绑定，避免重复发送。')
    this.update(id,{owner})
  }
  catchUp() {
    const {day,time}=clock(this.now())
    return {day,time}
  }
  mode(multi) {
    this.write(d=>{
      if(multi && !d.multi)for(const a of d.items)if(a.id!==d.current)a.catchUp=this.catchUp()
      d.multi=multi
    })
  }
  select(id) {
    requireThat(!this.get(id).archived,'请先恢复该账号。')
    this.write(d=>{
      if(!d.multi)d.items.find(a=>a.id===id).catchUp=this.catchUp()
      d.current=id
    })
  }
  pause(id,paused) {
    const a=this.get(id)
    requireThat(!a.archived && typeof paused==='boolean' && (paused || a.owner || id==='main'),'请先验证账号。')
    this.update(id,{paused,catchUp:this.catchUp()})
  }
  archive(id,archived) {
    requireThat(id!=='main' && id!==this.data.current && typeof archived==='boolean','原账号和当前账号不能移除。')
    this.update(id,{archived,paused:true})
  }
  purge(id,confirmName) {
    const a=this.get(id)
    requireThat(id!=='main' && id!==this.data.current && a.archived && a.name===confirmName,'仅可清除已移除的副账号，请确认备注。')
    const dir=this.dir(id)
    requireThat(uuid.test(id) && dir===join(this.root,'accounts',id),'目录异常。')
    // Only an archived, inactive UUID directory can be erased. Keep the
    // registry entry disabled if the directory cannot be removed.
    try { rmSync(dir,{recursive:true,force:true,maxRetries:3}) }
    catch {throw new Notice('清除未完成，请关闭占用该账号目录的程序。')}
    this.write(d=>{
      d.items=d.items.filter(x=>x.id!==id)
      const day=clock(this.now()).day
      d.retired=(d.retired||[]).filter(r=>r.day===day)
      if(a.owner)d.retired.push({owner:a.owner,day})
    })
  }
}
