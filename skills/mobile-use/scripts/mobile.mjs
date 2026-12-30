import { execFileSync } from 'node:child_process'
import { realpathSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { prepareAdb } from './setup.mjs'

const tls = '_adb-tls-connect._tcp'

function services(output) {
  const found = []
  for (const line of output.trim().split(/\r?\n/)) {
    const [name, type, address] = line.trim().split(/\s+/)
    if (type !== tls && type !== tls + '.') continue
    const match = /^([\d.]+):(\d{1,5})$/.exec(address)
    if (match && isIPv4(match[1]) && +match[2] > 0 && +match[2] <= 65535) {
      found.push({ serial: name + '.' + tls, address })
    }
  }
  return found
}

export async function inspect(run, target, wait = sleep) {
  function list() {
    const output = run('devices', '-l')
    if (!output.includes('List of devices attached')) throw new Error('Unexpected adb devices output')
    return output.trim().split(/\r?\n/).slice(1).filter(line => line.trim()).map(line => {
      const [serial, state] = line.trim().split(/\s+/)
      return { serial, state, model: line.match(/\bmodel:(\S+)/)?.[1] }
    })
  }
  let devices = list()
  const first = devices.length === 1 ? devices[0].serial : undefined
  const find = () => target ? devices.find(d => d.serial === target) : devices.length === 1 && devices[0]
  const needsDiscovery = () => target ? !find() || find().state === 'offline'
    : !devices.length || find()?.state === 'offline'
  const info = {}
  if (needsDiscovery()) {
    // Starting the server also starts discovery. Let ADB authenticate known peers first.
    await wait(1500)
    devices = list()
    if (!target && first && !devices.some(d => d.serial === first)) return { status: 'target-missing', devices }
    if (needsDiscovery()) {
      try {
        info.services = services(run('mdns', 'services'))
      } catch (error) {
        info.mdnsError = error.message
      }
      const matches = info.services?.filter(s => s.serial === target) || []
      if (matches.length === 1 && !devices.some(d => d.serial === matches[0].address)) {
        const address = matches[0].address
        info.connection = run('connect', address).trim()
        devices = list()
        // ADB can exit 0 even on failure. Only consider a newly connected endpoint.
        if (info.connection === 'connected to ' + address && find()?.state !== 'device'
            && devices.some(d => d.serial === address && d.state === 'device')) target = address
      }
    }
  }
  const device = find()
  if (!device) {
    const status = target ? 'target-missing' : devices.length ? 'select' : 'no-device'
    return { status, devices, ...info }
  }
  const { serial, state } = device
  if (state !== 'device') return { status: state, serial, devices, ...info }
  const confirmed = run('-s', serial, 'get-state').trim()
  return { status: confirmed === 'device' ? 'ready' : 'state-changed', serial, devices, ...info }
}

export function screenshot(adb, serial) {
  const data = execFileSync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'],
    { timeout: 20000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, stdio: 'pipe' })
  if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('No PNG from screencap')
  const file = join(tmpdir(), 'mobile-use-' + randomUUID() + '.png')
  writeFileSync(file, data, { mode: 0o600, flag: 'wx' })
  return file
}

async function main() {
  const { values } = parseArgs({ options: {
    install: { type: 'boolean' }, serial: { type: 'string' }, shot: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  if (values.help) return console.log('node scripts/mobile.mjs [--install] [--serial ID [--shot]]')
  if (values.serial === '' || (values.shot && !values.serial)) throw new Error('Provide --serial ID')
  const tools = await prepareAdb(values.install)
  if (!tools) return console.log(JSON.stringify({ status: 'adb-missing' }))
  const run = (...args) => execFileSync(tools.adb, args, {
    encoding: 'utf8', timeout: 15000, stdio: 'pipe', windowsHide: true,
  })
  const result = await inspect(run, values.serial)
  if (values.shot && result.status === 'ready') {
    if (result.serial !== values.serial) result.status = 'serial-changed'
    else result.file = screenshot(tools.adb, result.serial)
  }
  console.log(JSON.stringify({ ...tools, ...result }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
