import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {clock, Notice, requireThat} from './domain.js'
import {validate} from './plans.js'

const format='shihuo-plans'
const limit=5*1024*1024
export function exportPlans(dir,data) {
  requireThat(data.jobs.length,'暂无可导出的计划。')
  const jobs=data.jobs.map(validate)
  const text=JSON.stringify({format,version:1,jobs},null,2)
  requireThat(Buffer.byteLength(text)<=limit,'导出内容超过 5 MiB。')
  const name='Shihuo-'+randomUUID()+'.json'
  try {
    mkdirSync(join(dir,'exports'),{recursive:true})
    writeFileSync(join(dir,'exports',name),text,{flag:'wx',flush:true})
  } catch { throw new Notice('导出失败，请检查本机磁盘和目录权限。') }
  return {name,count:jobs.length}
}

function parse(text) {
  requireThat(typeof text==='string' && Buffer.byteLength(text)<=limit,'请选择 5 MiB 以内的拾火 JSON 文件。')
  let file
  try { file=JSON.parse(text.replace(/^\uFEFF/,'')) }
  catch { throw new Notice('无法解析文件，请选择完整的 JSON 文件。') }
  const legacy=file && typeof file==='object' && !('format' in file) && !('version' in file) &&
    ((Number.isSafeInteger(file.seq) && file.seq>0) || (file.days && Array.isArray(file.logs)))
  requireThat((file?.format===format && file.version===1) || legacy,'不是支持的拾火计划文件或版本。')
  requireThat(Array.isArray(file.jobs) && file.jobs.length,'文件中没有计划。')
  const ids=new Set()
  return file.jobs.map(raw=>{
    requireThat(raw && typeof raw==='object','文件中存在无效计划。')
    const job=validate(raw)
    requireThat(!ids.has(job.id),'文件中包含重复的会话编号，请检查文件。')
    ids.add(job.id)
    return job
  })
}

export function previewImport(service,text) {
  service.importPreview=null
  const plans=parse(text)
  const owner=service.chat.owner
  requireThat(!owner || plans.every(j=>j.id.split(':').slice(2).includes(owner)),'文件含其他账号的会话，未导入任何计划。')
  const existing=new Set(service.data.jobs.map(j=>j.id))
  const jobs=plans.filter(j=>!existing.has(j.id))
  const token=randomUUID(), day=clock(service.now()).day
  service.importPreview={jobs,token,day,revision:service.revision}
  return {token,count:jobs.length,skipped:plans.length-jobs.length,
    rows:plans.map(j=>({name:j.name,time:j.time,skip:existing.has(j.id),messages:1+(j.alternatives?.length??0)}))}
}

export function commitImport(service,input) {
  const preview=service.importPreview
  service.importPreview=null
  const day=clock(service.now()).day
  requireThat(preview?.jobs.length && input.confirmed===true && input.token===preview.token &&
    preview.day===day && preview.revision===service.revision,'预览已失效，请重新选择文件。')
  service.persist(s=>{
    for(const job of preview.jobs) {
      s.jobs.push({...job,enabled:false,checked:false,start:'',importedDay:day})
      s.days[job.id]=day
    }
    s.jobs.sort((a,b)=>a.time.localeCompare(b.time))
  },{plansChanged:true})
  service.batch=null
  service.binding=null
  return preview.jobs.length
}
