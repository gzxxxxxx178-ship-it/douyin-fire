import {clock, requireThat} from './domain.js'

export async function recoverLogin(service,input) {
  const day=clock(service.now()).day
  requireThat(service.data.loginHold && input.confirmed===true && input.day===day,'请重新确认恢复定时。')
  const active=service.data.jobs.filter(j=>j.enabled && j.checked)
  const ids=(active.length ? active : service.data.jobs).map(j=>j.id)
  if (ids.length) await service.chat.verifyLogin(ids)
  requireThat(!service.closing && clock(service.now()).day===day,'日期或窗口已变化，请重新确认。')
  service.resetNetwork()
  service.persist(s=>{
    delete s.loginHold
    for(const j of s.jobs) {
      if (j.loginRequired && j.retryDay===day && j.enabled) {
        delete j.retryDay
        if (j.lastRun?.kind==='error' && j.lastRun.day===day) delete j.lastRun
      }
      delete j.loginRequired
      // A delayed automatic send must check today's history even for fixed plans.
      if (j.enabled && j.start<=day && j.time<=clock(service.now()).time) j.verifyDay=day
    }
  })
}

export function deferNetwork(service,job,day) {
  const now = service.now()
  if (clock(now).day!==day) return {kind:'deferred'}
  const minutes=[1,2,5,10][Math.min(service.networkFailures++,3)]
  const midnight=Date.parse(day+'T00:00:00+08:00')+86400000
  const lastTry=now<midnight-60000 ? midnight-60000 : midnight
  service.retryDate=day
  service.retryAfter=Math.min(now+minutes*60000,lastTry)
  const detail = '暂时无法连接抖音，未发送。当日稍后自动重试。'
  const last = service.data.logs[0]
  if (last?.kind !== 'deferred' || last.day !== day) {
    service.log(job,detail,'deferred')
    service.alert('offline')
  }
  return {kind:'deferred',detail}
}
