import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createHaloDefinition } from './halo.js'

const local = path => new URL(path, import.meta.url)
const frames = { light: {}, dark: {} }
for (const scheme of Object.keys(frames)) {
  for (const mood of ['normal', 'happy', 'love', 'surprise', 'sad', 'angry']) {
    const path = `.local/${scheme}-${mood}.png`
    if (!existsSync(local(path))) {
      throw new Error(`缺少 ${path}。请按 README.md「换电脑：下载光环素材」下载两张 AronaNote 原图，执行 python prepare.py .local/source 后重新构建。`)
    }
    const data = readFileSync(local(path))
    frames[scheme][mood] = `data:image/png;base64,${data.toString('base64')}`
  }
}

// The installed client is local, self-contained and never contacts an asset server.
const source = readFileSync(local('client.js'), 'utf8')
const client = source.replace('/* LOCAL_DEFINITION */', () => createHaloDefinition.toString())
  .replace('__LOCAL_FRAMES__', () => JSON.stringify(frames))
writeFileSync(local('client.local.js'), client)
