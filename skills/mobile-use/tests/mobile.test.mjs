import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspect } from '../scripts/mobile.mjs'
import { prepareAdb } from '../scripts/setup.mjs'

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mobile use '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('missing ADB requires opt-in and rejects an unverified archive before extraction', async t => {
  const home = profile(t)
  const download = t.mock.method(globalThis, 'fetch', async () => new Response('wrong zip'))
  assert.equal(await prepareAdb(false, {}, home), null)
  assert.equal(download.mock.callCount(), 0)
  if (['win32', 'darwin'].includes(process.platform) || (process.platform === 'linux' && process.arch === 'x64')) {
    await assert.rejects(prepareAdb(true, {}, home), /SHA-256/)
    assert.match(download.mock.calls[0].arguments[0], /^https:\/\/dl\.google\.com\/android\/repository\//)
  }
  assert.deepEqual(readdirSync(home), [])
})

test('skip broken PATH entries, reuse the SDK and never replace broken copies silently',
  { skip: process.platform === 'win32' }, async t => {
    const home = profile(t)
    const env = { PATH: home, ANDROID_SDK_ROOT: join(home, 'my sdk') }
    const download = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected download'))
    writeFileSync(join(home, 'adb'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    await assert.rejects(prepareAdb(true, env, home), /adb/)
    const dir = join(env.ANDROID_SDK_ROOT, 'platform-tools')
    mkdirSync(dir, { recursive: true })
    const adb = join(dir, 'adb')
    writeFileSync(adb, '#!/bin/sh\necho "Android Debug Bridge version 1.0.41"\necho "Version 37.0.3"\n', { mode: 0o700 })
    assert.deepEqual(await prepareAdb(true, env, home), { adb, version: '37.0.3' })
    assert.equal(download.mock.callCount(), 0)
  })

const id = 'adb-ABC-xyz._adb-tls-connect._tcp'
const address = '192.168.1.7:31002'
const mdns = `adb-ABC-xyz _adb-tls-pairing._tcp 192.168.1.7:32003
other _adb._tcp 192.168.1.8:5555
adb-ABC-xyz _adb-tls-connect._tcp ${address}`

async function probe({ lists, target, connect, state = 'device' }) {
  const calls = []
  function run(...args) {
    const cmd = args.join(' ')
    calls.push(cmd)
    if (cmd === 'devices -l') return 'List of devices attached\n' + lists.shift() + '\n'
    if (cmd === 'mdns services') return mdns
    if (cmd === 'connect ' + address && connect) return connect
    if (cmd.endsWith(' get-state')) return state
    assert.fail('Unexpected command: ' + cmd)
  }
  const result = await inspect(run, target, async () => {})
  return { ...result, calls }
}

test('use existing authorization and allow native auto-connect before looking up mDNS', async () => {
  for (const lists of [['USB\tdevice model:Phone'], ['', 'USB\tdevice model:Phone']]) {
    const r = await probe({ lists })
    assert.equal(r.status, 'ready')
    assert.equal(r.devices[0].model, 'Phone')
    assert.equal(r.calls.at(-1), '-s USB get-state')
    assert.ok(!r.calls.includes('mdns services'))
  }
  assert.equal((await probe({ lists: ['USB device'], state: 'offline' })).status, 'state-changed')
})

test('never pair or connect to unknown broadcasts, or substitute an unrelated transport', async () => {
  const r = await probe({ lists: ['', ''] })
  assert.equal(r.status, 'no-device')
  assert.deepEqual(r.services, [{ serial: id, address }])
  assert.equal((await probe({ lists: ['USB unauthorized'] })).status, 'unauthorized')
  assert.equal((await probe({ lists: ['USB offline', 'USB offline'] })).status, 'offline')
  assert.equal((await probe({ lists: ['USB offline', 'OTHER device'] })).status, 'target-missing')
  const multiple = 'USB device\nemulator-5554 offline'
  assert.equal((await probe({ lists: [multiple] })).status, 'select')
  assert.equal((await probe({ lists: [multiple], target: 'USB' })).serial, 'USB')
})

test('only reconnect an exact known service, then verify the new transport', async () => {
  const offline = id + ' offline'
  const online = address + ' device'
  const r = await probe({ lists: [offline, offline, offline + '\n' + online], target: id, connect: 'connected to ' + address })
  assert.equal(r.status, 'ready')
  assert.equal(r.serial, address)
  assert.deepEqual(r.calls.slice(-3), ['connect ' + address, 'devices -l', '-s ' + address + ' get-state'])
  const failed = await probe({ lists: ['', '', online], target: id, connect: 'failed to connect' })
  assert.equal(failed.status, 'target-missing')
  const occupied = await probe({ lists: [online, online], target: id })
  assert.equal(occupied.status, 'target-missing')
})

test('CLI binds screenshots to an explicit serial and preserves binary bytes',
  { skip: process.platform === 'win32' }, t => {
    const home = profile(t)
    const script = join(import.meta.dirname, '../scripts/mobile.mjs')
    writeFileSync(join(home, 'adb'), [
      '#!/bin/sh',
      'case "$*" in',
      '  version) echo "Android Debug Bridge version 1.0.41" ;;',
      '  "devices -l") echo "List of devices attached"; echo "USB device" ;;',
      '  "-s USB get-state") echo device ;;',
      '  "-s USB exec-out screencap -p") printf "\\211PNG\\r\\n\\032\\n\\000\\377" ;;',
      '  *) exit 1 ;;',
      'esac',
    ].join('\n'), { mode: 0o700 })
    const run = (...args) => spawnSync(process.execPath, [script, '--shot', ...args], {
      env: { HOME: home, TMPDIR: home, PATH: home }, encoding: 'utf8',
    })
    assert.match(run().stderr, /Provide --serial/)
    const result = run('--serial', 'USB')
    assert.equal(result.status, 0, result.stderr)
    const { file } = JSON.parse(result.stdout)
    assert.equal(readFileSync(file).toString('hex'), '89504e470d0a1a0a00ff')
  })
