import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

async function fixture(t, respond) {
  const dir = await mkdtemp(join(tmpdir(), 'jira-flow-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const writes = []
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname
    if (req.method !== 'GET') writes.push([req.method, path])
    const [code, body] = respond(req.method, path)
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const env = {
    SystemRoot: process.env.SystemRoot, JIRA_FLOW_CONFIG: join(dir, 'config.json'),
    JIRA_BASE_URL: 'http://127.0.0.1:' + server.address().port, JIRA_TOKEN: 'offline-fixture',
  }
  const script = fileURLToPath(new URL('../scripts/jira.mjs', import.meta.url))
  const cli = (expected, ...args) => new Promise((resolve, reject) => {
    execFile(process.execPath, [script, ...args], { env, windowsHide: true }, (err, stdout, stderr) => {
      try {
        assert.equal(err?.code ?? 0, expected, stderr || stdout)
        resolve(JSON.parse(expected === 1 ? stderr : stdout))
      } catch (error) { reject(error) }
    })
  })
  return { cli, writes, dir }
}

const issue = '/rest/api/2/issue/APP-42'

test('预览不写，显式 updated 冲突拦截，省略时执行更新', async t => {
  const updated = '2026-10-01T08:00:00.123+0800'
  let reads = 0
  const { cli, writes } = await fixture(t, (method, path) => {
    if (path === issue && method === 'GET') {
      // Preview and the first apply read agree. Another writer changes the issue before the PUT.
      const current = ++reads <= 2 ? updated : '2026-10-02T09:00:00.321+0800'
      return [200, { fields: { updated: current, project: { key: 'APP' } } }]
    }
    if (path === issue && method === 'PUT') return [204]
    return [404]
  })
  const args = ['update', 'APP-42', '--summary', '新标题']
  const preview = await cli(0, ...args)
  assert.equal(preview.preview, true)
  assert.equal(preview.updated, updated)
  assert.deepEqual(writes, [])
  assert.match((await cli(1, ...args, '--apply', '--expected-updated', preview.updated)).error, /任务已变化/)
  assert.deepEqual(writes, [])
  assert.deepEqual(await cli(0, ...args, '--apply'), { applied: true, key: 'APP-42' })
  assert.deepEqual(writes, [['PUT', issue]])
})

test('建单成功后附件被拒，部分成功回执保留任务与补传目标', async t => {
  const meta = '/rest/api/2/issue/createmeta/APP/issuetypes'
  const { cli, writes, dir } = await fixture(t, (method, path) => {
    if (method === 'GET' && path === meta) return [200, { isLast: true, values: [{ id: '1', name: 'Bug' }] }]
    if (method === 'GET' && path === meta + '/1') return [200, { isLast: true, values: [{ fieldId: 'summary', required: true }] }]
    if (path === '/rest/api/2/attachment/meta') return [200, { enabled: true, uploadLimit: 1000 }]
    if (method === 'POST' && path === '/rest/api/2/issue') return [201, { key: 'APP-42', id: '10042' }]
    if (method === 'POST' && path === issue + '/attachments') return [403, { errorMessages: ['upload denied'] }]
    return [404]
  })
  const file = join(dir, 'trace.txt')
  await writeFile(file, 'trace')
  const args = ['create', '--project', 'APP', '--type', 'Bug', '--summary', '附件', '--file', file]
  assert.equal((await cli(0, ...args)).ready, true)
  assert.deepEqual(writes, [])
  const result = await cli(2, ...args, '--apply')
  assert.equal(result.created, true)
  assert.equal(result.key, 'APP-42')
  assert.equal(result.files.length, 1)
  assert.equal(result.files[0].file, file)
  assert.equal(result.files[0].status, 'rejected')
  assert.match(result.files[0].error, /403/)
  assert.match(result.next, /attach APP-42/)
  assert.deepEqual(writes, [['POST', '/rest/api/2/issue'], ['POST', issue + '/attachments']])
})
