// Count attempts, never contacts. The lock and its provisional count share
// one atomic write, so a crash before the receipt leaves an unknown outcome.
const fields=['sent','skip','failed','uncertain']
function blank() { return {sent:0,skip:0,failed:0,uncertain:0} }
function offset(day,n) {
  return new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
}

export function historyWindow(data,today) {
  const result={}
  const first=offset(today,-29)
  if (!data.history || typeof data.history!=='object') return result
  for (const [day,counts] of Object.entries(data.history)) {
    if (day<first || day>today || !/^\d{4}-\d\d-\d\d$/.test(day)) continue
    if (!fields.every(k=>Number.isSafeInteger(counts?.[k]) && counts[k]>=0)) continue
    result[day]=Object.fromEntries(fields.map(k=>[k,counts[k]]))
  }
  return result
}

export function record(data,day,kind,locked=false) {
  data.history??={}
  const counts=data.history[day]??=blank()
  if (locked && kind==='error') return
  if (locked) counts.uncertain=Math.max(0,counts.uncertain-1)
  const key=kind==='pending'?'uncertain':kind==='error'?'failed':kind
  counts[key]++
}

export function reportHistory(data,today,period) {
  const history=historyWindow(data,today)
  const totals=blank(), rows=[]
  for(let n=0;n<period;n++) {
    const day=offset(today,-n), counts=history[day]??blank()
    for (const field of fields) totals[field]+=counts[field]
    rows.push({day,...counts})
  }
  const attempts=totals.sent+totals.failed+totals.uncertain
  return {rows,totals,rate:attempts ? Math.round(1000*totals.sent/attempts)/10 : null}
}
