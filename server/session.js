import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {clock,Notice,requireThat,NetworkUnavailable} from '../src/domain.js'
import {Douyin,CHAT} from '../src/chat.js'

const denied=['mp4','webm','m3u8','mp3','aac','flv','woff','woff2','ttf']
export class Traffic {
  constructor(dir,limit,now=Date.now) {
    this.path=join(dir,'traffic.json')
    this.limit=limit
    this.now=now
    this.days={}
    try {if(existsSync(this.path))this.days=JSON.parse(readFileSync(this.path,'utf8'))}catch{this.issue=true}
  }
  add(bytes=0,blocked=0) {
    const {day}=clock(this.now())
    const row=this.days[day]??={bytes:0,blocked:0}
    row.bytes+=bytes
    row.blocked+=blocked
    this.dirty=true
  }
  status(){
    const {day}=clock(this.now())
    const month=Object.keys(this.days).filter(d=>d.startsWith(day.slice(0,7)))
      .reduce((n,d)=>n+this.days[d].bytes,0)
    return {today:this.days[day]?.bytes||0,blocked:this.days[day]?.blocked||0,month,
      warning:month>=this.limit*1048576,limit:this.limit,issue:!!this.issue}
  }
  flush(){
    if(!this.dirty)return
    try {
      for(const key of Object.keys(this.days).sort().slice(0,-32))delete this.days[key]
      writeFileSync(this.path+'.tmp',JSON.stringify(this.days))
      renameSync(this.path+'.tmp',this.path)
      this.dirty=false
    } catch {this.issue=true}
  }
  async monitor(context,page,filter) {
    const cdp=await context.newCDPSession(page)
    cdp.on('Network.loadingFinished',e=>this.add(e.encodedDataLength))
    cdp.on('Network.loadingFailed',e=>{if(e.blockedReason==='inspector')this.add(0,1)})
    for(const name of ['webSocketFrameReceived','webSocketFrameSent'])
      cdp.on('Network.'+name,e=>this.add(Buffer.byteLength(e.response.payloadData)))
    await cdp.send('Network.enable')
    // CDP blocks specific extensions without Playwright routing disabling HTTP cache.
    if(filter)await cdp.send('Network.setBlockedURLs',{urls:denied.flatMap(x=>['*.'+x,'*.'+x+'?*'])})
  }
}

export async function launch(dir){
  const {chromium}=await import('playwright-core')
  return chromium.launchPersistentContext(join(dir,'Chromium'),{
    channel:process.platform==='win32'?'msedge':'chromium',headless:true,chromiumSandbox:true,
    timezoneId:'Asia/Shanghai',locale:'zh-CN',viewport:{width:1024,height:720},
    serviceWorkers:'block',acceptDownloads:false,
    args:['--disk-cache-size=67108864','--media-cache-size=1048576','--renderer-process-limit=2',
      '--disable-background-networking','--disable-extensions','--disable-sync','--mute-audio']
  })
}

export class Session {
  constructor(accounts,traffic,{browser=launch,filter=true}={}){
    Object.assign(this,{accounts,traffic,browser,filter})
    this.owner=accounts.current.owner
    this.contacts=[]
  }
  async page(login=false){
    if(!this.context){
      this.context=await this.browser(this.accounts.root)
      this.first=this.context.pages()[0]
    }
    const page=this.first||await this.context.newPage()
    this.first=null
    try {
      await this.traffic.monitor(this.context,page,!login && this.filter)
      return page
    }catch(e){await page.close();throw e}
  }
  adapter(){
    return new Douyin({newPage:()=>this.page()},this.owner)
  }
  async process(...args){
    requireThat(this.owner,'请先扫码验证身份。')
    try {return await this.adapter().process(...args)}
    catch(e){
      if(!this.context || !this.context.browser()?.isConnected())throw new NetworkUnavailable()
      throw e
    }
  }
  verifyLogin(ids){return this.adapter().verifyLogin(ids)}
  async open(){
    this.contacts=[]
    const page=await this.page(true)
    this.login=new Douyin(this.context,this.owner)
    this.login.tab=page
    await page.goto(CHAT,{waitUntil:'domcontentloaded',timeout:25000})
    this.deadline=Date.now()+120000
    return this.picture()
  }
  async picture(){
    const p=this.login?.tab
    requireThat(p && Date.now()<this.deadline,'扫码已超时，请重新打开。')
    const valid=()=>new URL(p.url()).origin==='https://www.douyin.com'
    requireThat(valid(),'登录页面地址异常。')
    const button=p.locator('[data-e2e="login-button"]:visible').first()
    if(await button.isVisible() && !await p.locator('[data-e2e="login-modal"]:visible').count())
      await button.click({timeout:1500}).catch(()=>{})
    const tab=p.getByText('扫码登录',{exact:true}).first()
    if(await tab.isVisible())await tab.click({timeout:1200}).catch(()=>{})
    const shot=await p.screenshot({type:'jpeg',quality:82,timeout:5000})
    requireThat(valid(),'登录页面地址异常。')
    return shot.toString('base64')
  }
  async verify(jobs){
    requireThat(this.login && Date.now()<this.deadline,'请重新打开扫码窗口。')
    const {owner,contacts}=await this.login.contacts()
    requireThat(jobs.every(j=>j.id.split(':').slice(2).includes(owner)),'已有计划与登录账号不一致。')
    this.accounts.bind('main',owner)
    this.owner=owner
    this.contacts=contacts
    this.list=randomUUID()
    return contacts.map(({id,name},index)=>({index,name,list:this.list,suffix:id.split(':').slice(2).find(x=>x!==owner)?.slice(-4)}))
  }
  current(){
    const row=this.contacts[this.selected]
    if(!row)throw new Notice('请先打开聊天，验证身份并选择好友。')
    return row
  }
  async release(){
    const context=this.context
    this.login=this.context=this.first=null
    try {await context?.close()}finally{this.traffic.flush()}
  }
}
