import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {launch} from './session.js'
import {serve} from './main.js'

const path=mkdtempSync(join(tmpdir(),'shihuo-smoke-'))
try {
  const app=await serve(path,{port:0,interval:0})
  try {
    const res=await fetch('http://127.0.0.1:'+app.port+'/')
    assert.equal(res.status,401)
    const browser=await launch(path)
    try{
      const page=browser.pages()[0]
      await page.goto('about:blank')
      assert.equal(await page.title(),'')
    }finally{await browser.close()}
  }finally{await app.close()}
}finally{rmSync(path,{recursive:true,force:true,maxRetries:5})}
console.log('Server smoke passed')
