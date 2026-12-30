// Run a private copy outside the installation so Windows can move node.exe.
// Only the authenticated local service can initiate a handoff via fork IPC.
import { prepare, replace, waitForExit, launch } from './install-update.js'
import { writeFile, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { unlinkSync, rmdirSync } from 'node:fs'
process.umask(0o077)
if (!process.send) throw Error('This helper must be launched by CollabCode.')
// macOS can unlink the temporary runtime as it exits. Windows locks
// running executables, so its private runtime lives in the OS temp folder.
if (
  process.platform === 'darwin' &&
  /^collabcode-helper-[a-zA-Z0-9]{6}$/.test(basename(__dirname)) &&
  process.execPath === join(__dirname, 'node')
) {
  process.once('exit', () => {
    try {
      unlinkSync(process.execPath)
      unlinkSync(join(__dirname, 'updater.cjs'))
      rmdirSync(__dirname)
    } catch {}
  })
}
process.once('message', async (job) => {
  let stage
  try {
    stage = await prepare(job)
    const commit = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 30000)
      const finish = (v) => {
        clearTimeout(timer)
        resolve(v)
      }
      process.once('disconnect', () => finish(false))
      process.once('message', (m) => finish(m === 'install'))
      process.send('prepared')
    })
    if (!commit) {
      await rm(stage, { recursive: true, force: true })
      return
    }
    if (process.connected) process.disconnect()
    await waitForExit(job.pids)
    const backup = await replace(job, stage)
    await writeFile(
      job.report,
      JSON.stringify({ message: 'Updated to ' + job.version + '.', backup }),
    ).catch(() => {})
    await rm(job.archive, { force: true }).catch(() => {})
  } catch (err) {
    const message = err.code
      ? 'Could not install the update. Use a writable folder, check disk space and close other copies.'
      : err.message
    if (process.connected) {
      process.send({ error: message })
      process.disconnect()
    } else {
      await writeFile(job.report, JSON.stringify({ message, backup: stage })).catch(() => {})
      if (
        stage &&
        !message.includes('restored') &&
        !message.includes('did not quit') &&
        (await stat(job.target).catch(() => false))
      )
        await launch(job.target, job.platform).catch(() => {})
    }
  }
})
