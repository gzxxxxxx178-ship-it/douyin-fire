import {createServer} from 'node:http'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Accounts} from '../src/accounts.js'
import {Scheduler,storage,requireThat,Notice} from '../src/scheduler.js'
import {progress} from '../src/progress.js'
import {validate} from '../src/plans.js'
import {Session,Traffic} from './session.js'

const assets=new Map(['app.js','theme.js','management.js','fire.svg','style.css','index.html'].map(n=>['/'+n,'../ui/'+n]))
assets.set('/bridge.js','./bridge.js')
assets.set('/server.css','./server.css')
const types={html:'text/html',js:'text/javascript',svg:'image/svg+xml',css:'text/css'}
function asset(path){
  const data=readFileSync(new URL(assets.get(path),import.meta.url),'utf8')
  if(path!=='/index.html')return data
  return data.replace('src="accounts.js"','src="bridge.js"')
    .replace('</head>','<link rel="stylesheet" href="server.css"></head>')
    .replace('<main>','<main>'+readFileSync(new URL('./controls.html',import.meta.url),'utf8'))
    .replace(/<footer>.*<\/footer>/,'<footer>关闭网页后服务仍会运行。请勿同时在其他设备运行相同计划。</footer>')
    .replace('从这台电脑导出','下载计划到本机')
    .replace('在抖音登录并点开好友单聊，然后返回此页读取。','打开聊天，在验证后选择最近单聊，再点读取当前单聊。')
}
function credentials(dir){
  const path=join(dir,'admin.key')
  if(!existsSync(path))writeFileSync(path,randomBytes(24).toString('hex')+'\n',{flag:'wx',mode:0o600})
  const key=readFileSync(path,'utf8').trim()
  requireThat(/^[a-f0-9]{48}$/.test(key),'访问密钥损坏。')
  return Buffer.from('Basic '+Buffer.from('admin:'+key).toString('base64'))
}
const idle=['status','history','pauseAll','stopBatch','cancelImport','exportPlans']
export async function serve(dir,{port=17860,limit=1024,interval=15000,alert=kind=>console.error('event '+kind),...options}={}){
  mkdirSync(dir,{recursive:true,mode:0o700})
  const auth=credentials(dir)
  const accounts=new Accounts(dir)
  requireThat(accounts.data.items.length===1 && !accounts.current.paused,'请使用服务器专用目录。')
  requireThat(Number.isSafeInteger(limit) && limit>0,'预警值无效。')
  const traffic=new Traffic(dir,limit)
  const chat=new Session(accounts,traffic,options)
  let busy=false,closing=false,warned=false
  const s=new Scheduler(storage(dir),chat,Date.now,()=>{},alert)
  s.blocked=()=>!chat.owner || closing
  async function exclusive(fn,keep=false){
    requireThat(!busy && !closing,'已有操作正在执行，请稍后再试。')
    busy=true
    try {return await fn()}
    finally{
      try{
        if(!keep || !chat.deadline || Date.now()>=chat.deadline)await chat.release()
        const high=traffic.status().warning
        if(high && !warned)alert('traffic')
        warned=high
      }finally{busy=false}
    }
  }
  async function tick(){
    if(busy || closing)return
    if(chat.login && Date.now()<chat.deadline)return
    await exclusive(async()=>{
      if(chat.login)await chat.release()
      await s.drain()
    })
  }
  async function action(op,input={}){
    if(op==='status') {
      const value=s.status()
      value.summary=progress(s,value.jobs)
      value.accounts={bound:!!chat.owner,traffic:traffic.status(),login:!!chat.login}
      return value
    }
    if(op==='exportPlans'){
      requireThat(s.data.jobs.length,'暂无计划。')
      return {format:'shihuo-plans',version:1,jobs:s.data.jobs.map(validate)}
    }
    if(idle.includes(op) || (op==='toggle' && input.enabled===false))return s.action(op,input)
    if(op==='open')return exclusive(async()=>{
      await chat.release()
      chat.deadline=0
      chat.selected=null
      s.binding=null
      return chat.open()
    },true)
    if(op==='picture')return exclusive(()=>chat.picture(),true)
    if(op==='cancelLogin')return chat.login?exclusive(()=>{}):undefined
    if(op==='verify')return exclusive(async()=>{
      const contacts=await chat.verify(s.data.jobs)
      await chat.release()
      return contacts
    },true)
    requireThat(chat.owner && !chat.login,'请先打开聊天并验证身份。')
    if(op==='choose'){
      requireThat(input.list===chat.list && Number.isInteger(input.index) && chat.contacts[input.index],'好友列表已变化。')
      chat.selected=input.index
      return
    }
    return exclusive(()=>s.action(op,input))
  }
  const server=createServer(async(req,res)=>{
    const host='127.0.0.1:'+req.socket.localPort
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    const fail=code=>res.writeHead(code).end()
    if(req.headers.host!==host)return fail(403)
    const supplied=Buffer.from(req.headers.authorization||'')
    if(auth.length!==supplied.length || !timingSafeEqual(auth,supplied)){
      res.setHeader('WWW-Authenticate','Basic realm="Shihuo", charset="UTF-8"')
      return fail(401)
    }
    try {
      const path=req.url==='/'?'/index.html':req.url
      if(req.method==='GET' && assets.has(path)){
        res.setHeader('Content-Type',types[path.split('.').pop()]+'; charset=utf-8')
        return res.end(asset(path))
      }
      if(path!=='/api' || req.method!=='POST')return fail(404)
      if(req.headers.origin!=='http://'+host || req.headers['content-type']!=='application/json')return fail(403)
      let bytes=0
      const chunks=[]
      for await(const chunk of req){
        bytes+=chunk.length
        if(bytes>11*1024*1024)return fail(413)
        chunks.push(chunk)
      }
      const {op,input}=JSON.parse(Buffer.concat(chunks))
      res.setHeader('Content-Type','application/json; charset=utf-8')
      const value=await action(op,input)
      res.end(JSON.stringify({value}))
    }catch(error){
      res.setHeader('Content-Type','application/json; charset=utf-8')
      res.end(JSON.stringify({error:error instanceof Notice?error.message:'操作失败，请检查登录、网络和服务状态。'}))
    }
  })
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok))
  const timer=interval && setInterval(()=>tick().catch(()=>alert('storage')),interval)
  return {port:server.address().port,service:s,chat,tick,async close(){
    closing=s.closing=true
    clearInterval(timer)
    server.close()
    while(busy)await new Promise(r=>setTimeout(r,50))
    await chat.release()
  }}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  process.umask(0o077)
  const dir=resolve(process.env.SHIHUO_DATA||'data')
  const app=await serve(dir,{filter:process.env.SHIHUO_FILTER!=='off',limit:Number(process.env.SHIHUO_LIMIT_MIB||1024)})
  console.log('Shihuo http://127.0.0.1:'+app.port)
  const stop=()=>app.close().then(()=>process.exit(0))
  process.once('SIGTERM',stop)
  process.once('SIGINT',stop)
}
