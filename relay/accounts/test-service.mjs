// Loopback-only provider simulator. This entry point is never bundled into
// the deployed Worker or the desktop app. No real provider traffic is allowed.
import { runtime, Response } from './runtime.mjs'
import { randomBytes, createHash } from 'node:crypto'
import http from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const base = 'https://accounts.example.test'
const names = ['Alex', 'Ben', 'Mia']
export async function testService() {
  const grants = new Map(),
    cookies = new Map()
  const { mf, db } = await runtime(
    {
      PUBLIC_ORIGIN: base,
      GITHUB_ID: 'demo',
      GOOGLE_ID: 'demo',
      GITHUB_SECRET: 'test',
      GOOGLE_SECRET: 'test',
    },
    async (request) => {
      const url = new URL(request.url)
      if (request.method === 'POST') {
        const params = new URLSearchParams(await request.text())
        const code = params.get('code')
        const grant = grants.get(code)
        if (!grant) return new Response('invalid grant', { status: 400 })
        assert.equal(
          createHash('sha256').update(params.get('code_verifier')).digest('base64url'),
          grant.challenge,
        )
        assert.equal(url.host, grant.provider === 'github' ? 'github.com' : 'oauth2.googleapis.com')
        return Response.json({ access_token: code })
      }
      const token = request.headers.get('authorization')?.slice(7)
      const grant = grants.get(token)
      grants.delete(token)
      assert.equal(
        url.host,
        grant.provider === 'github' ? 'api.github.com' : 'openidconnect.googleapis.com',
      )
      return Response.json({
        id: grant.person + 1,
        sub: String(grant.person + 1),
        name: names[grant.person],
        login: names[grant.person],
      })
    },
  )
  const send = (path, init) => mf.dispatchFetch(base + path, { ...init, redirect: 'manual' })
  const call = async (data, token) => {
    const body = JSON.stringify(data)
    return send('/api', {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
    })
  }
  async function start(path) {
    const r = await send(path)
    assert.equal(r.status, 302)
    const target = new URL(r.headers.get('location'))
    const state = target.searchParams.get('state')
    cookies.set(state, {
      cookie: r.headers.get('set-cookie').split(';')[0],
      provider: target.searchParams.get('redirect_uri').split('/').pop(),
      challenge: target.searchParams.get('code_challenge'),
    })
    return state
  }
  async function finish(state, person) {
    const grant = cookies.get(state)
    cookies.delete(state)
    assert(grant && names[person])
    const code = randomBytes(32).toString('hex')
    grants.set(code, { ...grant, person })
    const r = await send('/callback/' + grant.provider + '?state=' + state + '&code=' + code, {
      headers: { cookie: grant.cookie },
    })
    assert.equal(r.status, 302)
    return r.headers.get('location')
  }
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host) throw Error('loopback only')
      res.setHeader('cache-control', 'no-store')
      res.setHeader(
        'content-security-policy',
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      )
      const url = new URL(req.url, origin)
      if (req.method === 'GET' && url.pathname === '/health') {
        const r = await send('/health')
        res.writeHead(r.status, { 'content-type': 'application/json' })
        return res.end(await r.text())
      }
      if (req.method === 'POST' && url.pathname === '/api') {
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > 4096) throw Error()
        }
        const r = await call(JSON.parse(body), req.headers.authorization?.slice(7))
        res.writeHead(r.status, { 'content-type': 'application/json' })
        return res.end(await r.text())
      }
      if (url.pathname.startsWith('/start/')) {
        const state = await start(req.url)
        const provider = cookies.get(state).provider === 'github' ? 'GitHub' : 'Google'
        res.setHeader('content-type', 'text/html; charset=utf-8')
        return res.end(
          `<title>CollabCode test sign-in</title><body style="background:#171820;color:#eeedff;font:16px system-ui;margin:12vh auto;max-width:460px"><h2>Simulated ${provider} sign-in</h2><p>Local test only. No real credentials or provider access.</p>${names.map((name, i) => '<a style="display:block;color:#dfd6ff;background:#343047;padding:14px;margin:12px 0;border-radius:10px" href="/choose?state=' + state + '&person=' + i + '">' + name + '</a>').join('')}</body>`,
        )
      }
      if (url.pathname === '/choose') {
        const location = await finish(
          url.searchParams.get('state'),
          Number(url.searchParams.get('person')),
        )
        res.writeHead(302, { location })
        return res.end()
      }
      res.writeHead(404)
      res.end()
    } catch (error) {
      console.error(error.message)
      res.writeHead(400)
      res.end('Test sign-in expired.')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    send,
    call,
    start,
    finish,
    db,
    stop: async () => {
      server.close()
      await mf.dispose()
    },
  }
}
