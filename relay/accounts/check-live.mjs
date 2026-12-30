// Exercise only the public readiness endpoint and initial redirects. Stop
// before following either redirect or using any real provider account.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accounts } from '../../src/accounts.js'

const base = 'https://collabcode-accounts.collabcode-relay.workers.dev'
const request = (path, opts = {}) =>
  fetch(base + path, { ...opts, redirect: 'manual', signal: AbortSignal.timeout(10000) })
const response = await request('/health')
assert.equal(response.status, 200)
const health = await response.json()
assert.equal(health.service, 'collabcode-accounts')
assert.equal(
  (
    await request('/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'me' }),
    })
  ).status,
  401,
)
console.log('D1 read succeeded. Anonymous account requests rejected.')
for (const port of [47831, 47833]) {
  const client = accounts(mkdtempSync(join(tmpdir(), 'cc-ready-')), port)
  const state = await client.handle({ op: 'me' })
  assert.equal(state.configured, true)
  assert(!state.offline)
  for (const [provider, host] of [
    ['github', 'github.com'],
    ['google', 'accounts.google.com'],
  ]) {
    const active = health.providers[provider]
    assert.equal(state.available.includes(provider), active)
    if (!active) {
      console.log('Client', port, provider, 'awaiting credentials')
      continue
    }
    const { url } = await client.handle({ op: 'start', provider })
    assert(new URL(url).origin === base)
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
    assert.equal(r.status, 302)
    const target = new URL(r.headers.get('location'))
    assert.equal(target.hostname, host)
    assert.equal(target.protocol, 'https:')
    assert.equal(target.searchParams.get('redirect_uri'), base + '/callback/' + provider)
    assert.equal(target.searchParams.get('code_challenge_method'), 'S256')
    assert(target.searchParams.get('client_id')?.length > 10)
    assert(!target.searchParams.has('client_secret'))
    assert.match(r.headers.get('set-cookie') || '', /HttpOnly; Secure; SameSite=Lax/)
    console.log('Client', port, provider, 'redirect and callback verified')
  }
}
