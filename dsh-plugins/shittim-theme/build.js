import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createHaloDefinition } from './halo.js'

const local = path => new URL(path, import.meta.url)

function loadSprite(name) {
  const path = `.local/${name}.png`
  if (!existsSync(local(path))) {
    throw new Error(`缺少 ${path}。请按 README.md 准备两张原图，执行 python prepare.py .local/source 提取鲸鱼和光环后重新构建。`)
  }
  return `data:image/png;base64,${readFileSync(local(path)).toString('base64')}`
}

const sprites = { whale: loadSprite('whale'), light: {}, dark: {} }
for (const scheme of ['light', 'dark']) {
  for (const mood of ['normal', 'happy', 'love', 'surprise', 'sad', 'angry']) {
    sprites[scheme][mood] = loadSprite(`${scheme}-${mood}`)
  }
}

// The installed client is local, self-contained and never contacts an asset server.
const source = readFileSync(local('client.js'), 'utf8')
const client = source.replace('/* LOCAL_DEFINITION */', () => createHaloDefinition.toString())
  .replace('__LOCAL_SPRITES__', () => JSON.stringify(sprites))
writeFileSync(local('client.local.js'), client)
