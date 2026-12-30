// The account directory is independent of the project relay. No workspace
// documents, device invite codes or provider tokens are stored in this database.
const headers = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
}
const cookieName = '__Host-collab-login'
const json = (data, status = 200) => Response.json(data, { status, headers })
const fail = (message, status = 400) => {
  throw json({ error: message }, status)
}
const redirect = (location, cookie) =>
  new Response(null, {
    status: 302,
    headers: {
      ...headers,
      location,
      'set-cookie':
        cookieName +
        '=' +
        cookie +
        '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' +
        (cookie ? 300 : 0),
    },
  })
const encode = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
const random = (n = 32) => encode(crypto.getRandomValues(new Uint8Array(n)))
const hash = async (value) =>
  encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
const key = /^[\w-]{43}$/
const publicId = /^[\w-]{16}$/
const day = 86400000
const rememberedLifetime = 30 * day
const github = /^https:\/\/github\.com\/[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i
function config(env, provider) {
  const g = provider === 'google'
  if (!g && provider !== 'github') fail('Unsupported provider.')
  const client_id = g ? env.GOOGLE_ID : env.GITHUB_ID
  const client_secret = g ? env.GOOGLE_SECRET : env.GITHUB_SECRET
  if (!client_id || !client_secret) fail('This provider is not configured.', 503)
  return {
    client_id,
    client_secret,
    redirect_uri: env.PUBLIC_ORIGIN + '/callback/' + provider,
    authorize: g
      ? 'https://accounts.google.com/o/oauth2/v2/auth'
      : 'https://github.com/login/oauth/authorize',
    token: g
      ? 'https://oauth2.googleapis.com/token'
      : 'https://github.com/login/oauth/access_token',
    profile: g ? 'https://openidconnect.googleapis.com/v1/userinfo' : 'https://api.github.com/user',
    scope: g ? 'openid profile' : '',
  }
}

async function start(env, url, q, provider) {
  const { authorize, client_id, redirect_uri, scope } = config(env, provider)
  const challenge = url.searchParams.get('challenge'),
    port = Number(url.searchParams.get('port'))
  if (!key.test(challenge) || !Number.isInteger(port) || port < 1024 || port > 65535)
    fail('Invalid sign-in request.')
  const state = random(),
    verifier = random(),
    browser = await hash(verifier)
  await q(
    'INSERT INTO signins VALUES(?,?,?,?,?,?)',
    await hash(state),
    provider,
    challenge,
    browser,
    port,
    Date.now() + 300000,
  ).run()
  const params = new URLSearchParams({
    client_id,
    redirect_uri,
    scope,
    state,
    response_type: 'code',
    code_challenge: browser,
    code_challenge_method: 'S256',
  })
  return redirect(authorize + '?' + params, verifier)
}

async function callback(req, env, url, q, provider) {
  const { token, profile, client_id, client_secret, redirect_uri } = config(env, provider)
  const code = url.searchParams.get('code'),
    state = url.searchParams.get('state')
  const cookie = req.headers
    .get('cookie')
    ?.split(/; */)
    .find((c) => c.startsWith(cookieName + '='))
    ?.split('=')[1]
  if (!code || !key.test(cookie) || !key.test(state))
    fail('Sign-in cancelled or expired. Return to CollabCode and retry.')
  const flow = await q(
    'DELETE FROM signins WHERE hash=? AND browser=? AND provider=? AND expires>? RETURNING challenge,port',
    await hash(state),
    await hash(cookie),
    provider,
    Date.now(),
  ).first()
  if (!flow) fail('This sign-in has expired.')
  const outbound = { accept: 'application/json', 'user-agent': 'CollabCode' }
  const exchange = await fetch(token, {
    method: 'POST',
    redirect: 'manual',
    headers: outbound,
    body: new URLSearchParams({
      client_id,
      client_secret,
      redirect_uri,
      code,
      grant_type: 'authorization_code',
      code_verifier: cookie,
    }),
  })
  if (!exchange.ok) fail('Provider rejected sign-in.', 401)
  const grant = await exchange.json()
  if (!grant.access_token) fail('Could not verify sign-in.', 401)
  const response = await fetch(profile, {
    redirect: 'manual',
    headers: { ...outbound, authorization: 'Bearer ' + grant.access_token },
  })
  if (!response.ok) fail('Could not verify identity.', 401)
  const body = await response.json()
  const subject = provider === 'github' ? body.id : body.sub
  if (!subject) fail('Missing provider identity.')
  const name = String(body.login || body.name || 'Member').slice(0, 48)
  const ticket = random()
  await q(
    'INSERT INTO tickets VALUES(?,?,?,?,?,?)',
    await hash(ticket),
    flow.challenge,
    provider,
    String(subject),
    name,
    Date.now() + 60000,
  ).run()
  return redirect('http://127.0.0.1:' + flow.port + '/account/complete?ticket=' + ticket, '')
}

async function exchange(env, q, data, session) {
  if (!key.test(data.verifier) || !key.test(data.ticket)) fail('Invalid sign-in.')
  const t = await q(
    'DELETE FROM tickets WHERE hash=? AND challenge=? AND expires>? RETURNING provider,subject,name',
    await hash(data.ticket),
    await hash(data.verifier),
    Date.now(),
  ).first()
  if (!t) fail('Sign-in expired. Please try again.')
  const existing = await q(
    'SELECT user_id FROM identities WHERE provider=? AND subject=?',
    t.provider,
    t.subject,
  ).first()
  let id = existing?.user_id
  if (data.link) {
    if (!session || session.created < Date.now() - 600000)
      fail('Sign out and sign in again before linking.', 401)
    if (id && id !== session.user_id) fail('That sign-in already belongs to another account.', 409)
    if (!id) {
      const added = await q(
        'INSERT OR IGNORE INTO identities VALUES(?,?,?)',
        t.provider,
        t.subject,
        session.user_id,
      ).run()
      if (!added.meta.changes) fail('Provider already linked.', 409)
    }
    return json({ linked: true })
  }
  if (!id) {
    id = random(12)
    await env.DB.batch([
      q('INSERT INTO users VALUES(?,?)', id, t.name),
      q('INSERT INTO identities VALUES(?,?,?)', t.provider, t.subject, id),
    ])
  }
  const token = random()
  const digest = await hash(token)
  const now = Date.now()
  const remembered = data.remember === true
  const expires = now + (remembered ? rememberedLifetime : day)
  const insert = q('INSERT INTO sessions VALUES(?,?,?,?)', digest, id, now, expires)
  if (remembered) {
    const platform = ['Mac', 'Windows', 'Linux'].includes(data.platform) ? data.platform : 'Desktop'
    await env.DB.batch([
      insert,
      q('INSERT INTO remembered_devices VALUES(?,?,?)', random(12), digest, platform),
    ])
  } else await insert.run()
  return json({ token, remembered, expires })
}

async function account(env, q, action, data, session) {
  const id = session.user_id,
    peer = data.peer,
    repo = data.repo
  if (action === 'renew') {
    if (
      typeof data.nextHash !== 'string' ||
      !key.test(data.nextHash) ||
      data.nextHash === session.hash
    )
      fail('Invalid renewal.')
    // Compare and replace atomically. Keep the original authentication time
    // for the separate ten-minute provider-linking check.
    const now = Date.now()
    const expires = now + rememberedLifetime
    const changed = await q(
      `UPDATE sessions SET hash=?, expires=? WHERE hash=? AND expires>?
       AND EXISTS (SELECT 1 FROM remembered_devices WHERE session_hash=sessions.hash)`,
      data.nextHash,
      expires,
      session.hash,
      now,
    ).run()
    if (!changed.meta.changes) fail('Please sign in again.', 401)
    return json({ renewed: true, expires })
  }
  if (action === 'revokeDevice') {
    if (typeof data.device !== 'string' || !publicId.test(data.device)) fail('Invalid device.')
    const deleted = await q(
      `DELETE FROM sessions WHERE user_id=? AND hash<>?
       AND hash=(SELECT session_hash FROM remembered_devices WHERE id=?)`,
      id,
      session.hash,
      data.device,
    ).run()
    if (!deleted.meta.changes) fail('Device unavailable. Refresh your account.', 404)
    return json({})
  }
  if (action === 'logout' || action === 'logoutAll') {
    await (
      action === 'logout'
        ? q('DELETE FROM sessions WHERE hash=?', session.hash)
        : q('DELETE FROM sessions WHERE user_id=?', id)
    ).run()
    return json({})
  }
  if (action === 'me') {
    const [user, providers, friends, projects, shares, devices] = await env.DB.batch([
      q('SELECT id,name FROM users WHERE id=?', id),
      q('SELECT provider FROM identities WHERE user_id=?', id),
      q(
        `SELECT u.id,u.name,f.accepted,f.sender,
        (SELECT max(id) FROM direct_messages WHERE recipient=? AND sender=u.id) AS latest
        FROM friendships f JOIN users u
         ON u.id=CASE WHEN f.sender=? THEN f.recipient ELSE f.sender END
         WHERE f.sender=? OR f.recipient=? ORDER BY u.name`,
        id,
        id,
        id,
        id,
      ),
      q(
        `SELECT b.owner,b.name,b.repo,u.name AS author FROM bookmarks b JOIN users u ON u.id=b.owner
         WHERE b.owner=? OR EXISTS(SELECT 1 FROM shared_links s WHERE s.owner=b.owner AND s.repo=b.repo AND s.recipient=?)
         ORDER BY b.name`,
        id,
        id,
      ),
      q('SELECT recipient,repo FROM shared_links WHERE owner=?', id),
      q(
        `SELECT d.id, d.platform, s.created, s.expires, s.hash=? AS current
         FROM sessions s JOIN remembered_devices d ON d.session_hash=s.hash
         WHERE s.user_id=? AND s.expires>? ORDER BY current DESC, s.expires DESC`,
        session.hash,
        id,
        Date.now(),
      ),
    ])
    return json({
      user: user.results[0],
      providers: providers.results.map((r) => r.provider),
      friends: friends.results,
      projects: projects.results,
      shares: shares.results,
      devices: devices.results.map(({ id, platform, created, expires, current }) => ({
        id,
        platform,
        created,
        lastUsed: expires - rememberedLifetime,
        current: !!current,
      })),
    })
  }
  if (
    ['request', 'accept', 'remove', 'share', 'unshare', 'messages', 'message'].includes(action) &&
    (typeof peer !== 'string' || !publicId.test(peer) || peer === id)
  )
    fail('Enter another person’s friend code.')
  if (
    ['save', 'forget', 'share', 'unshare'].includes(action) &&
    (typeof repo !== 'string' || !github.test(repo) || /\/\.+$/.test(repo))
  )
    fail('Use a GitHub repository URL.')
  if (action === 'message' || action === 'messages') {
    const accepted = `EXISTS (SELECT 1 FROM friendships WHERE accepted=1 AND
      ((sender=? AND recipient=?) OR (sender=? AND recipient=?)))`
    const pair = [id, peer, peer, id]
    const denied = () => fail('Only accepted friends can exchange messages.', 403)
    if (action === 'message') {
      const body = typeof data.text === 'string' ? data.text.trim() : ''
      if (!body || body.length > 1000 || body.includes('\0'))
        fail('Enter a message up to 1,000 characters.')
      const result = await q(
        `INSERT INTO direct_messages(sender,recipient,sent,body)
        SELECT ?,?,?,? WHERE ${accepted}`,
        id,
        peer,
        Date.now(),
        body,
        ...pair,
      ).run()
      if (!result.meta.changes) denied()
      return json({ ok: true })
    }
    const before = data.before ?? Number.MAX_SAFE_INTEGER
    if (!Number.isSafeInteger(before) || before < 1) fail('Invalid message position.')
    const [allowed, rows] = await env.DB.batch([
      q(`SELECT ${accepted} AS allowed`, ...pair),
      q(
        `SELECT id,sender,sent,body FROM direct_messages
        WHERE ((sender=? AND recipient=?) OR (sender=? AND recipient=?))
        AND id < ? AND ${accepted} ORDER BY id DESC LIMIT 51`,
        ...pair,
        before,
        ...pair,
      ),
    ])
    if (!allowed.results[0]?.allowed) denied()
    return json({ messages: rows.results.slice(0, 50).reverse(), more: rows.results.length > 50 })
  }
  let stmt
  switch (action) {
    case 'request':
      stmt = q(
        'INSERT OR IGNORE INTO friendships(sender,recipient) SELECT ?,id FROM users WHERE id=?',
        id,
        peer,
      )
      break
    case 'accept':
      stmt = q(
        'UPDATE friendships SET accepted=1 WHERE sender=? AND recipient=? AND accepted=0',
        peer,
        id,
      )
      break
    case 'remove':
      stmt = q(
        'DELETE FROM friendships WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?)',
        id,
        peer,
        peer,
        id,
      )
      break
    case 'save':
      if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 48)
        fail('Enter a project name.')
      stmt = q(
        'INSERT INTO bookmarks VALUES(?,?,?) ON CONFLICT(owner,repo) DO UPDATE SET name=excluded.name',
        id,
        repo,
        data.name,
      )
      break
    case 'forget':
      stmt = q('DELETE FROM bookmarks WHERE owner=? AND repo=?', id, repo)
      break
    case 'share':
      stmt = q(
        `INSERT OR IGNORE INTO shared_links SELECT owner,repo,? FROM bookmarks WHERE owner=? AND repo=? AND
        EXISTS(SELECT 1 FROM friendships WHERE accepted=1 AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?)))`,
        peer,
        id,
        repo,
        id,
        peer,
        peer,
        id,
      )
      break
    case 'unshare':
      stmt = q('DELETE FROM shared_links WHERE owner=? AND repo=? AND recipient=?', id, repo, peer)
      break
    default:
      fail('Unknown action.', 404)
  }
  const result = await stmt.run()
  if (!result.meta.changes)
    fail('No change. Check the code, friendship or project and refresh.', 409)
  return json({ ok: true })
}

export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url)
      if (url.origin !== env.PUBLIC_ORIGIN) fail('Invalid account service address.', 403)
      const limit = await env.LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') || 'local' })
      if (!limit.success) fail('Too many requests. Retry in a minute.', 429)
      const q = (sql, ...values) => env.DB.prepare(sql).bind(...values)
      if (req.method === 'GET') {
        if (url.pathname === '/') {
          return new Response(
            'CollabCode · Account service\n\nTo sign in, open CollabCode and choose Friends above your profile.\n\nThe account service stores provider identifiers, display names, friendships, direct messages and the project links you choose to save. It does not store source code or provider passwords. Removing a friend deletes your conversation for both of you. Sharing a link does not grant access to the repository.',
            { headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' } },
          )
        }
        if (url.pathname === '/health') {
          await q('SELECT 1 FROM users LIMIT ?', 1).first()
          return json({
            service: 'collabcode-accounts',
            providers: {
              google: !!(env.GOOGLE_ID && env.GOOGLE_SECRET),
              github: !!(env.GITHUB_ID && env.GITHUB_SECRET),
            },
          })
        }
        const [, path, provider] = url.pathname.split('/')
        if (path === 'start') return await start(env, url, q, provider)
        if (path === 'callback') return await callback(req, env, url, q, provider)
      }
      if (
        req.method !== 'POST' ||
        url.pathname !== '/api' ||
        req.headers.get('content-type') !== 'application/json'
      )
        fail('Invalid request.', 400)
      const length = Number(req.headers.get('content-length'))
      if (!length || length > 4096) fail('Invalid request size.', 413)
      const data = await req.json()
      const token = req.headers.get('authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1]
      const session =
        token &&
        (await q(
          'SELECT * FROM sessions WHERE hash=? AND expires>?',
          await hash(token),
          Date.now(),
        ).first())
      if (data.action === 'exchange') return await exchange(env, q, data, session)
      if (!session) fail('Please sign in again.', 401)
      return await account(env, q, data.action, data, session)
    } catch (error) {
      if (error instanceof Response) return error
      return json({ error: 'Account service unavailable. Please retry.' }, 503)
    }
  },
  async scheduled(event, env) {
    await env.DB.batch(
      ['sessions', 'signins', 'tickets'].map((table) =>
        env.DB.prepare('DELETE FROM ' + table + ' WHERE expires<=?').bind(Date.now()),
      ),
    )
  },
}
