import {test} from 'node:test'
import assert from 'node:assert/strict'
import {updates} from '../src/updates.js'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('新版检查按天缓存、合并请求，只接受稳定版本且失败不影响已有缓存',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'shihuo-update-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let count=0, time=1000, tag='v99.10.0', prerelease=false
  const alerts=[]
  const checker=()=>updates(dir,kind=>alerts.push(kind),{now:()=>time,
    request:async(url,opts)=>{
      assert.equal(url,'https://api.github.com/repos/gzxxxxxx178-ship-it/douyin-fire/releases/latest')
      assert.equal(opts.redirect,'error')
      count++
      if (!tag) throw Error('network')
      return {ok:true,json:async()=>({tag_name:tag,prerelease,body:'not cached'})}
    }})
  const updater=checker()
  const stop=updater.start()
  try {
    assert.equal((await updater.check()).status,'available')
    assert.deepEqual(alerts,['update'])
    assert.equal((await checker().check()).version,'99.10.0')
    assert.equal(count,1)
    time+=86400000
    await Promise.all([updater.check(),updater.check()])
    assert.equal(count,2)
    assert.deepEqual(alerts,['update'])
    prerelease=true
    assert.equal((await updater.check(true)).status,'offline')
    prerelease=false
    for (tag of ['v1.0.0-beta','v1.2.3?redirect=bad','']) {
      assert.equal((await updater.check(true)).status,'offline')
    }
    assert.deepEqual(JSON.parse(readFileSync(join(dir,'updates.json'))),{version:'99.10.0',at:time})
    tag='v0.0.1'
    assert.equal((await updater.check(true)).status,'current')
  } finally {stop()}
})
