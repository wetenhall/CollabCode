// Optional per-user association for the portable Windows package. The shell
// opens node.exe directly, so the link is never interpreted as a command.
const { execFileSync } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { homedir } = require('node:os')
const { join } = require('node:path')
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
  set('\\shell\\open\\command', ['/ve'], '"' + process.execPath + '" "' + __filename + '" "%1"')
  console.log(
    'Invitation links enabled for this Windows user. Keep the extracted app in its current location.',
  )
} else if (process.argv.length === 3 && /^collabcode:\/\/join\/#[-\w]{60,7900}$/.test(arg)) {
  const home = join(homedir(), '.collabcode')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'pending-invite'), arg)
  const probe = require('node:net').connect(47831, '127.0.0.1')
  probe.once('connect', () => probe.end())
  probe.once('error', () => {
    process.argv = ['node', 'server.cjs', '--open']
    require('./server.cjs')
  })
}
