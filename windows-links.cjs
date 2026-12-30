// Optional per-user association for the portable Windows package. The shell
// opens the desktop host directly. Keep compatibility with old node.exe registrations.
const { execFileSync } = require('node:child_process')
const { spawn } = require('node:child_process')
const { join } = require('node:path')
const app = join(__dirname, 'CollabCode.exe')
const arg = process.argv[2]
if (process.platform !== 'win32') process.exit(1)
if (arg === '--install') {
  const root = 'HKCU\\Software\\Classes\\collabcode'
  const reg = join(process.env.SystemRoot, 'System32', 'reg.exe')
  function set(path, key, value) {
    execFileSync(reg, ['add', root + path, ...key, '/t', 'REG_SZ', '/d', value, '/f'])
  }
  set('', ['/ve'], 'URL:CollabCode invitation')
  set('', ['/v', 'URL Protocol'], '')
  set('\\DefaultIcon', ['/ve'], '"' + join(__dirname, 'CollabCode.ico') + '",0')
  set('\\shell\\open\\command', ['/ve'], '"' + app + '" "%1"')
  console.log(
    'Invitation links enabled for this Windows user. Keep the extracted app in its current location.',
  )
} else if (process.argv.length === 3 && /^collabcode:\/\/join\/#[-\w]{60,7900}$/.test(arg)) {
  spawn(app, [arg], { detached: true, stdio: 'ignore' }).unref()
}
