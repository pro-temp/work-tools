import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join } from 'node:path'

// Stable channel of https://dl.google.com/android/repository/repository2-3.xml.
// Update the release and all three archive hashes together.
const release = '37.0.3'
const archives = {
  win32: ['win', '89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d'],
  darwin: ['darwin', 'df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6'],
  linux: ['linux', '214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1'],
}
const windows = process.platform === 'win32'
const binary = windows ? 'adb.exe' : 'adb'
const run = (exe, args, options = {}) => execFileSync(exe, args, {
  windowsHide: true, timeout: 15000, stdio: 'pipe', encoding: 'utf8', ...options,
})

function powershell(command, vars) {
  const exe = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  run(exe, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + command],
    { env: { ...process.env, ...vars }, timeout: 60000 })
}

function addToPath(dir, home, shell) {
  if (windows) {
    // Preserve the unexpanded user value and type. Never copy the merged process PATH.
    powershell(`
      $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
      try {
        $old = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
        $kind = if ($null -eq $old) { 'ExpandString' } else { $key.GetValueKind('Path') }
        if (($old -split ';') -notcontains $env:MOBILE_TOOLS) {
          $path = (@($old, $env:MOBILE_TOOLS) | Where-Object { $_ }) -join ';'
          $key.SetValue('Path', $path, $kind)
          # Notify Explorer about the new user PATH. Existing shells keep their own environment.
          Add-Type -Namespace MobileUse -Name Native -MemberDefinition '
            [System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
            public static extern System.IntPtr SendMessageTimeout(System.IntPtr hwnd, uint msg,
              System.IntPtr wParam, string lParam, uint flags, uint timeout, System.IntPtr result);'
          [void][MobileUse.Native]::SendMessageTimeout([IntPtr]65535, 26, [IntPtr]::Zero,
            'Environment', 2, 1000, [IntPtr]::Zero)
        }
      } finally { $key.Dispose() }`, { MOBILE_TOOLS: dir })
    return
  }
  const file = { zsh: '.zshrc', bash: '.bashrc', fish: '.config/fish/config.fish' }[basename(shell)] || '.profile'
  const profile = join(home, file)
  const line = file.endsWith('.fish')
    ? 'fish_add_path --append "$HOME/.local/share/mobile-use/platform-tools"'
    : 'export PATH="$PATH:$HOME/.local/share/mobile-use/platform-tools"'
  if (file.endsWith('.fish')) mkdirSync(join(home, '.config/fish'), { recursive: true })
  if (!existsSync(profile) || !readFileSync(profile, 'utf8').split(/\r?\n/).includes(line)) {
    appendFileSync(profile, '\n' + line + '\n')
  }
}

function version(adb) {
  const result = run(adb, ['version'])
  if (!result.startsWith('Android Debug Bridge version ')) throw new Error('Unexpected adb version output')
  return result.match(/^Version (.+)/m)?.[1] ?? result.split(/\r?\n/)[0]
}

async function download(root, dir) {
  if (existsSync(dir)) throw new Error('Refusing to overwrite ' + dir)
  const [os, sha256] = archives[process.platform]
  const url = `https://dl.google.com/android/repository/platform-tools_r${release}-${os}.zip`
  const response = await fetch(url, { signal: AbortSignal.timeout(120000), redirect: 'error' })
  if (!response.ok) throw new Error(`Platform-Tools download failed (HTTP ${response.status})`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Platform-Tools SHA-256 mismatch')

  mkdirSync(root, { recursive: true })
  const temp = mkdtempSync(join(root, '.setup-'))
  try {
    const zip = join(temp, 'tools.zip')
    writeFileSync(zip, bytes)
    if (windows) {
      powershell('Expand-Archive -LiteralPath $env:MOBILE_ZIP -DestinationPath $env:MOBILE_TEMP',
        { MOBILE_ZIP: zip, MOBILE_TEMP: temp })
    } else {
      run('unzip', ['-q', zip, '-d', temp])
    }
    const unpacked = join(temp, 'platform-tools')
    version(join(unpacked, binary))
    renameSync(unpacked, dir)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export async function prepareAdb(install, env = process.env, home = homedir()) {
  const root = join(windows ? env.LOCALAPPDATA || join(home, 'AppData/Local') : join(home, '.local/share'), 'mobile-use')
  const managed = join(root, 'platform-tools')
  const sdk = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Android/Sdk'),
    join(home, 'Android/Sdk'), join(home, 'Library/Android/sdk')]
  const dirs = [...(env.PATH || '').split(delimiter).map(p => p.replace(/^"|"$/g, '')),
    ...sdk.filter(Boolean).map(p => join(p, 'platform-tools')), managed]
  const failures = []
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    const adb = join(dir, binary)
    if (!existsSync(adb)) continue
    let installedVersion
    try {
      installedVersion = version(adb)
    } catch (error) {
      failures.push(adb + ': ' + error.message)
      continue
    }
    if (install && dir === managed) addToPath(dir, home, env.SHELL || '')
    return { adb, version: installedVersion }
  }
  if (failures.length) throw new Error(failures.join('\n'))
  if (!install) return null
  if (!archives[process.platform] || (process.platform === 'linux' && process.arch !== 'x64')) {
    throw new Error('Unsupported Platform-Tools package for this OS/CPU')
  }
  await download(root, managed)
  const adb = join(managed, binary)
  addToPath(managed, home, env.SHELL || '')
  return { adb, version: version(adb), installed: true }
}
