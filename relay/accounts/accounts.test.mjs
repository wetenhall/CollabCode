import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { testService } from './test-service.mjs'
test('Provider proof, one-time exchange, linking, friends, project access and revocation', async (t) => {
  const service = await testService()
  t.after(service.stop)
  const { call, send, start, finish } = service
  assert.deepEqual(await (await send('/health')).json(), {
    service: 'collabcode-accounts',
    providers: { google: true, github: true },
  })
  async function check(action, token, params = {}, status = 200) {
    const r = await call({ action, ...params }, token)
    const result = await r.json()
    assert.equal(r.status, status, action + ' ' + (result.error || ''))
    return result
  }
  async function signin(provider, person, linkToken, status = 200) {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const state = await start('/start/' + provider + '?challenge=' + challenge + '&port=47831')
    assert.equal((await send('/callback/' + provider + '?code=wrong&state=' + state)).status, 400)
    const ticket = new URL(await finish(state, person)).searchParams.get('ticket')
    await check('exchange', null, { ticket, verifier: challenge }, 400)
    const result = await check(
      'exchange',
      linkToken,
      { ticket, verifier, link: !!linkToken },
      status,
    )
    await check('exchange', null, { ticket, verifier }, 400)
    return result.token
  }
  await check('me', null, {}, 401)
  const alex = await signin('github', 0),
    ben = await signin('google', 1),
    mia = await signin('github', 2)
  const a = (await check('me', alex)).user.id,
    b = (await check('me', ben)).user.id
  await signin('google', 1, alex, 409)
  await signin('google', 0, alex)
  const second = await signin('google', 0)
  assert.equal((await check('me', second)).user.id, a)
  await check('request', alex, { peer: b })
  await check('accept', alex, { peer: b }, 409)
  const repo = 'https://github.com/example/test'
  await check('save', alex, { repo: 'https://evil.invalid/test', name: 'Wrong' }, 400)
  await check('save', alex, { repo, name: 'Plan' })
  await check('share', alex, { repo, peer: b }, 409)
  await check('messages', alex, { peer: b }, 403)
  await check('message', ben, { peer: a, text: 'early' }, 403)
  await check('accept', ben, { peer: a })
  await check('message', alex, { peer: b, text: '  ' }, 400)
  await check('message', alex, { peer: b, text: 'x'.repeat(1001) }, 400)
  await check('message', alex, { peer: b, sender: b, text: 'Hello Ben' })
  await check('message', ben, { peer: a, text: 'Hi Alex' })
  const history = (await check('messages', second, { peer: b })).messages
  assert.deepEqual(
    history.map((m) => [m.sender, m.body]),
    [
      [a, 'Hello Ben'],
      [b, 'Hi Alex'],
    ],
  )
  assert.equal((await check('me', ben)).friends[0].latest, history[0].id)
  assert.equal(
    (await check('messages', ben, { peer: a, before: history[1].id })).messages.length,
    1,
  )
  await check('messages', mia, { peer: b, sender: a }, 403)
  await check('message', mia, { peer: b, text: 'no' }, 403)
  await check('messages', null, { peer: b }, 401)
  assert.equal((await check('me', second)).friends[0].accepted, 1)
  assert.equal((await check('me', ben)).projects.length, 0)
  await check('share', alex, { repo, peer: b })
  assert.equal((await check('me', ben)).projects[0].repo, repo)
  assert.equal((await check('me', mia)).projects.length, 0)
  await check('forget', ben, { repo }, 409)
  await check('remove', ben, { peer: a })
  await check('messages', alex, { peer: b }, 403)
  await check('message', ben, { peer: a, text: 'after' }, 403)
  await check('request', alex, { peer: b })
  await check('accept', ben, { peer: a })
  assert.deepEqual((await check('messages', ben, { peer: a })).messages, [])
  await check('remove', ben, { peer: a })
  assert.equal((await check('me', ben)).projects.length, 0)
  await check('logoutAll', alex)
  await check('me', second, {}, 401)
  await check('me', alex, {}, 401)
})
