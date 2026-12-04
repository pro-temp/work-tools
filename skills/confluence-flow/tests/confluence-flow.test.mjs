import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

async function fixture(t, respond) {
  const dir = await mkdtemp(join(tmpdir(), 'confluence-flow-'))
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
    SystemRoot: process.env.SystemRoot, CONFLUENCE_FLOW_CONFIG: join(dir, 'config.json'),
    CONFLUENCE_BASE_URL: 'http://127.0.0.1:' + server.address().port, CONFLUENCE_TOKEN: 'offline-fixture',
  }
  const script = fileURLToPath(new URL('../scripts/confluence.mjs', import.meta.url))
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

test('删除绑定预览的标题和 treeHash，报告停止位置及尚未尝试的页面', async t => {
  const root = '10', first = '11', second = '12'
  const children = new Set([first, second])
  let version = 1
  const content = '/rest/api/content/'
  const { cli, writes } = await fixture(t, (method, path) => {
    if (path === '/rest/api/space/ENG') return [200, { key: 'ENG', homepage: { id: '1' } }]
    const match = /^\/rest\/api\/content\/(\d+)(\/child\/page)?$/.exec(path)
    if (!match) return [404]
    const [, id, list] = match
    if (method === 'DELETE') {
      if (id === second) return [403, { message: 'delete denied' }]
      children.delete(id)
      return [204]
    }
    if (list) return [200, { results: id === root ? [...children].map(id => ({ id, type: 'page' })) : [] }]
    return [200, { id, title: '页面' + id, type: 'page', status: 'current', space: { key: 'ENG' },
      ancestors: [{ id: id === root ? '1' : root }], version: { number: id === second ? version : 1 } }]
  })
  const args = ['delete', '--page', root]
  const preview = await cli(0, ...args)
  assert.equal(preview.preview, true)
  assert.deepEqual(preview.pages.map(n => n.id), [first, second, root])
  assert.deepEqual(writes, [])
  const title = ['--confirm-title', preview.root.title]
  const hash = ['--expected-tree', preview.treeHash]
  assert.match((await cli(1, ...args, '--apply', ...hash)).error, /confirm-title/)
  assert.match((await cli(1, ...args, '--apply', ...title)).error, /expected-tree/)
  version++
  assert.match((await cli(1, ...args, '--apply', ...title, ...hash)).error, /重新预览/)
  assert.deepEqual(writes, [])
  const latest = await cli(0, ...args)
  assert.notEqual(preview.treeHash, latest.treeHash)
  const result = await cli(2, ...args, '--apply', ...title, '--expected-tree', latest.treeHash)
  assert.deepEqual(result.trashed, [first])
  assert.equal(result.stoppedAt, second)
  assert.deepEqual(result.remaining, [root])
  assert.match(result.error, /403/)
  assert.deepEqual(writes, [['DELETE', content + first], ['DELETE', content + second]])
})
