import { randomBytes, createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sessionFile } from './session-file.js'

// Service discovery is operator-controlled. Never take this address from a
// project, invite, web page or shared document.
function serviceOrigin(home) {
  try {
    const override = join(home, 'accounts.json')
    const url =
      process.env.CC_ACCOUNTS_URL ??
      (existsSync(override)
        ? JSON.parse(readFileSync(override, 'utf8')).url
        : 'https://collabcode-accounts.collabcode-relay.workers.dev')
    if (
      /^https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(url) ||
      (url === process.env.CC_ACCOUNTS_URL && /^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(url))
    )
      return url
  } catch {}
  return null
}
export function accounts(home, port) {
  const origin = serviceOrigin(home)
  const file = sessionFile(home, origin)
  const platform = { darwin: 'Mac', win32: 'Windows', linux: 'Linux' }[process.platform]
  let saved = file.load()
  let token, pending, lastError, renewing
  let renewAt = 0
  function forget() {
    token = pending = null
    if (saved) {
      saved = null
      file.clear()
    }
  }
  async function signInOptions() {
    try {
      const response = await fetch(origin + '/health', {
        redirect: 'error',
        signal: AbortSignal.timeout(6500),
      })
      const data = await response.json()
      if (!response.ok || data.service !== 'collabcode-accounts') throw Error()
      return {
        configured: true,
        available: ['github', 'google'].filter((p) => data.providers[p] === true),
      }
    } catch {
      return { configured: true, offline: true, available: [] }
    }
  }
  async function request(data, auth = token) {
    const r = await fetch(origin + '/api', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(auth ? { authorization: 'Bearer ' + auth } : {}),
      },
      body: JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    const result = await r.json()
    if (!r.ok) {
      if (
        r.status === 401 &&
        !['exchange', 'renew'].includes(data.action) &&
        auth &&
        auth === token
      )
        forget()
      throw Object.assign(Error(result.error || 'Account service unavailable.'), {
        status: r.status,
      })
    }
    return result
  }
  async function renew() {
    // Journal the new credential before sending its digest. A crash or lost
    // response can leave either value current, never both. Try the successor
    // only when a previous interrupted attempt has already consumed the old one.
    const previous = saved
    const next = previous.next || randomBytes(32).toString('base64url')
    if (!previous.next) {
      file.save(previous.token, next)
      saved = { token: previous.token, next }
    }
    try {
      const nextHash = createHash('sha256').update(next).digest('base64url')
      const data = await request({ action: 'renew', nextHash }, previous.token)
      if (!data.renewed) throw Error('Could not verify saved session.')
    } catch (err) {
      if (err.status !== 401) throw err
      if (previous.next) {
        saved = { token: previous.next }
        return renew()
      }
      forget()
      return
    }
    file.save(next)
    token = next
    saved = { token }
    renewAt = Date.now() + 12 * 3600000
  }
  async function complete(ticket) {
    const flow = pending
    if (!flow || flow.until < Date.now() || flow.busy || !/^[\w-]{43}$/.test(ticket)) return false
    flow.busy = true
    try {
      const r = await request({
        action: 'exchange',
        ticket,
        verifier: flow.verifier,
        link: flow.link,
        remember: flow.remember,
        platform,
      })
      if (pending !== flow) return false
      if (!flow.link) {
        if (!/^[\w-]{43}$/.test(r.token)) throw Error('Invalid session.')
        if (flow.remember) {
          try {
            if (!r.remembered)
              throw Error('Remember me is unavailable. Update the account service.')
            file.save(r.token)
          } catch (err) {
            await request({ action: 'logout' }, r.token).catch(() => {})
            throw err
          }
          saved = { token: r.token }
          renewAt = Date.now() + 12 * 3600000
        }
        token = r.token
      }
      pending = null
      return true
    } catch (e) {
      if (pending === flow) {
        flow.busy = false
        lastError = e.message
      }
      return false
    }
  }
  function status() {
    return { configured: !!origin, signedIn: !!token, restoring: !!saved && !token }
  }
  async function handle({ op, provider, peer, repo, name, link, remember, device, text, before }) {
    if (!origin) return { configured: false }
    if (op === 'logout' || op === 'logoutAll') {
      if (renewing) await renewing.catch(() => {})
      const credentials = [...new Set([token, saved?.token, saved?.next].filter(Boolean))]
      let warning
      try {
        forget()
      } finally {
        for (const auth of credentials) {
          try {
            await request({ action: op }, auth)
            break
          } catch (err) {
            if (err.status !== 401)
              warning =
                'Signed out locally. Could not confirm remote sign-out. Check devices when back online.'
          }
        }
      }
      return { ...(await signInOptions()), warning }
    }
    if (saved && (!token || saved.next || Date.now() >= renewAt)) {
      try {
        renewing ??= renew().finally(() => {
          renewing = null
        })
        await renewing
      } catch (err) {
        if (!['restore', 'me'].includes(op)) throw err
        return { configured: true, restoreError: err.message, available: [] }
      }
    }
    if (op === 'restore') return status()
    if (op === 'start') {
      if (!['google', 'github'].includes(provider)) throw Error('Unknown sign-in method.')
      if (!!link !== !!token) throw Error('Your session changed. Reopen Friends & account.')
      const verifier = randomBytes(32).toString('base64url')
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      pending = {
        verifier,
        link: !!token,
        remember: !token && remember === true,
        until: Date.now() + 300000,
      }
      lastError = null
      const url = origin + '/start/' + provider + '?challenge=' + challenge + '&port=' + port
      if (process.platform === 'darwin' && process.argv.includes('--desktop')) {
        await promisify(execFile)('/usr/bin/open', [url])
        return {}
      }
      return { url }
    }
    if (op === 'cancel') {
      pending = null
      lastError = null
    }
    if (op === 'poll') {
      if (lastError) throw Error(lastError)
      if (pending && pending.until < Date.now()) throw Error('Sign-in expired. Try again.')
      return { waiting: !!pending }
    }
    if (op === 'messages' || op === 'message') {
      if (!token) throw Error('Please sign in again.')
      const auth = token
      const result = await request({ action: op, peer, text, before }, auth)
      if (auth !== token) throw Error('Your account changed.')
      return result
    }
    if (!token) return signInOptions()
    if (op === 'revokeDevice') await request({ action: op, device })
    if (['request', 'accept', 'remove', 'save', 'forget', 'share', 'unshare'].includes(op))
      await request({ action: op, peer, repo, name })
    const auth = token
    const account = await request({ action: 'me' })
    return auth === token ? { configured: true, ...account } : { configured: true }
  }
  return { handle, complete, status }
}
