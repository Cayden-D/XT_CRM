import assert from 'node:assert/strict'

process.env.CORS_ORIGIN = 'https://crm.fixture.local'
const [{ buildApp }, { db }] = await Promise.all([import('../server/app.js'), import('../server/db.js')])
const app = await buildApp()
const originalFetch = globalThis.fetch
let platformCalls = 0
globalThis.fetch = async () => {
  platformCalls++
  throw new Error('Opening the marketplace entry must not exchange a platform code')
}

try {
  const fixtures = [
    '?spm=fixture&code=fixture-one-time-code',
    '?code=fixture-one-time-code&state=fixture&returnTo=https%3A%2F%2Funtrusted.invalid',
    '?error=access_denied',
    '',
  ]
  for (const query of fixtures) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/auth/1688/marketplace${query}`,
      headers: { host: 'untrusted.invalid', 'x-forwarded-host': 'untrusted.invalid' },
    })
    assert.equal(response.statusCode, 302)
    assert.equal(response.headers.location, 'https://crm.fixture.local/#/home/overview')
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.equal(response.headers['referrer-policy'], 'no-referrer')
    assert.equal(response.headers['set-cookie'], undefined)
    assert.equal(response.body, '')
  }
  assert.equal((await app.inject({ method: 'GET', url: '/api/auth/me' })).statusCode, 401)
  assert.equal(platformCalls, 0)
  console.log(JSON.stringify({ marketplaceEntry: 'ok', configuredOriginOnly: 'ok', callbackNotForwarded: 'ok', crmLoginRequired: 'ok', platformCalls }))
} finally {
  globalThis.fetch = originalFetch
  await app.close()
  await db.end()
}
