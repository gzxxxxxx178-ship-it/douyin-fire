import {clock, requireThat} from './domain.js'
import {missed, seenToday} from './plans.js'
import {run} from './execution.js'

export async function runBatch(service, sending, day, selected) {
  const jobs = selected || service.data.jobs.slice()
  requireThat(jobs.length, '请先添加好友。')
  const batch = {total:jobs.length, completed:0, ready:0, skip:0, failed:0, running:true}
  if (sending) Object.assign(batch, {sending:true, sent:0, uncertain:0, stopped:false})
  if (selected) batch.missed=true
  service.batch = batch
  try {
    for (const job of jobs) {
      if (service.closing) break
      if (sending && (batch.stopped || day !== clock(service.now()).day)) {
        batch.stopped = true
        break
      }
      service.checking = job.id
      service.changed()
      if (selected && !missed(service.data.jobs.find(j=>j.id===job.id),service.data,day,clock(service.now()).time)) {
        batch.skip++
        batch.completed++
        continue
      }
      if (sending && (service.data.days[job.id] === day || seenToday(job,day))) {
        service.log(job, '全部发送一次 · 今天已发过或已处理，跳过。', 'skip')
        batch.skip++
        batch.completed++
        continue
      }
      const result = sending
        ? await run(service, {...job, skip:true}, selected ? 'missed' : 'batch')
        : await run(service, job, 'check')
      if (result.kind === 'paused') { batch.stopped=true; break }
      batch.completed++
      if (result.kind === 'error') {
        batch.failed++
        if (result.uncertain) batch.uncertain++
      }
      else if (result.skipped) batch.skip++
      else if (sending) batch.sent++
      else batch.ready++
      if (result.loginRequired) { batch.stopped=true; break }
    }
    return batch
  } finally {
    batch.running = false
    service.checking = null
  }
}
