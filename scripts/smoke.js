import { start } from '../src/main.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const dir = mkdtempSync(join(tmpdir(), 'shihuo-smoke-'))
const {context, panel} = await start(dir,{headless:true,schedule:false})
try {
  assert.equal(await panel.title(), '拾火 · 续火助手')
  await panel.locator('#clock:not(:empty)').waitFor()
  assert.equal(await panel.locator('#active').innerText(), '0')
  assert.equal(await panel.locator('#completion').evaluate(el=>el.value),0)
  assert.ok(await panel.locator('#send-missed').isDisabled())
  assert.equal(await panel.locator('#totals .stat').count(),5)
  await panel.locator('#account-open').click()
  assert.ok(await panel.locator('#account-new').isDisabled())
  await panel.locator('#account-close').click()
  await panel.locator('#theme').selectOption('dark')
  await panel.locator('html[data-theme="dark"]').waitFor()
  await panel.locator('#history-open').click()
  await panel.locator('#daily tr').nth(6).waitFor()
  await panel.locator('#history-close').click()
  await panel.locator('#transfer-open').click()
  await panel.locator('#choose-file').waitFor()
  assert.ok(await panel.locator('#import-plans').isDisabled())
  await panel.locator('#transfer-close').click()
  await panel.locator('#add').click()
  assert.equal(await panel.locator('#save').isDisabled(), true)
  console.log('Portable Edge smoke passed')
} finally {
  await context.close()
  rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})
}
