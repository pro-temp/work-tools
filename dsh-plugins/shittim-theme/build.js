import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHaloDefinition } from './halo.js'

// The setup command stages a fresh bundle. A manual build uses this plugin directory.
const output = process.argv[2] || fileURLToPath(new URL('.', import.meta.url))

function loadSprite(name) {
  const path = join(output, '.local', `${name}.png`)
  if (!existsSync(path)) {
    throw new Error(`缺少 ${path}。请按 README.md 运行 setup.cmd 或 python3 prepare.py --setup。`)
  }
  return `data:image/png;base64,${readFileSync(path).toString('base64')}`
}

const sprites = { whale: loadSprite('whale'), light: {}, dark: {} }
for (const scheme of ['light', 'dark']) {
  for (const mood of ['normal', 'happy', 'love', 'surprise', 'sad', 'angry']) {
    sprites[scheme][mood] = loadSprite(`${scheme}-${mood}`)
  }
}

// The installed client is local, self-contained and never contacts an asset server.
const source = readFileSync(new URL('client.js', import.meta.url), 'utf8')
const client = source.replace('/* LOCAL_DEFINITION */', () => createHaloDefinition.toString())
  .replace('__LOCAL_SPRITES__', () => JSON.stringify(sprites))
writeFileSync(join(output, 'client.local.js'), client)
