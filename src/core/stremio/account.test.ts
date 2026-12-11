import { describe, expect, it } from 'vitest'

import {
  StremioAccountClient,
  StremioApiError,
  displayName,
  initials,
  type StremioAccount,
} from './account'
import type { HttpTransport } from './httpTransport'
import type { JsonObject } from './json'
import type { StremioLinkRead } from './stremioLink'

type Call = {
  url: string
  method: string
  body: string | undefined
  timeoutMs: number | undefined
  redirect: 'error' | 'follow' | undefined
}

type Reply = { status?: number; body: string }

function fakeTransport(reply: (call: Call) => Reply) {
  const calls: Call[] = []
  const transport: HttpTransport = {
    execute(request, signal) {
      signal?.throwIfAborted()
      const call: Call = {
        url: request.url,
        method: request.method ?? 'GET',
        body: request.body,
        timeoutMs: request.timeoutMs,
        redirect: request.redirect,
      }
      calls.push(call)
      const { status = 200, body } = reply(call)
      return Promise.resolve({ status, body, headers: {} })
    },
  }
  return { calls, transport }
}

function bodyOf(call: Call | undefined): JsonObject {
  if (call?.body === undefined) throw new Error('expected a request body')
  const parsed: unknown = JSON.parse(call.body)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('expected a JSON object')
  }
  return parsed as JsonObject
}

const account: StremioAccount = {
  authKey: 'key-12345',
  email: 'lucky@example.com',
  userId: 'user-1',
  fullname: 'Lucky Star',
  signedInAt: 1,
}

const pending = (): StremioLinkRead => ({ status: 'pending' })
const approved = (key: string): StremioLinkRead => ({ status: 'authKey', key })

describe('StremioAccountClient', () => {
  it('logsInWithTheOfficialLoginBody', async () => {
    const { calls, transport } = fakeTransport(() => ({
      body: '{"result":{"authKey":"key-12345","user":{"_id":"user-1","email":"lucky@example.com"}}}',
    }))

    const signedIn = await new StremioAccountClient(transport).login(' lucky@example.com ', 'hunter2')

    expect(signedIn.authKey).toBe('key-12345')
    expect(signedIn.email).toBe('lucky@example.com')
    expect(signedIn.userId).toBe('user-1')
    expect(signedIn.signedInAt).toBeGreaterThan(0)
    const call = calls[0]
    expect(call?.url).toBe('https://api.strem.io/api/login')
    expect(call?.method).toBe('POST')
    expect(call?.redirect).toBe('error')
    expect(call?.timeoutMs).toBe(25_000)
    const body = bodyOf(call)
    expect(body['type']).toBe('Login')
    expect(body['email']).toBe('lucky@example.com')
    expect(body['password']).toBe('hunter2')
    expect(body['facebook']).toBe(false)
  })

  it('tokenPasteAcceptsTheHtmlEncodedSessionBlob', async () => {
    const raw = '{"authKey":"token-key","user":{"email":"lucky@example.com"}}'
    const { calls, transport } = fakeTransport(() => ({
      body: '{"result":{"authKey":"token-key","user":{"_id":"user-1","email":"lucky@example.com"}}}',
    }))

    const signedIn = await new StremioAccountClient(transport).loginWithToken(raw)

    expect(signedIn.authKey).toBe('token-key')
    const body = bodyOf(calls[0])
    expect(body['type']).toBe('LoginWithToken')
    expect(body['token']).toBe('token-key')
  })

  it('tokenExtractionRejectsJunkAndKeepsBareKeys', () => {
    const client = new StremioAccountClient(fakeTransport(() => ({ body: '{}' })).transport)

    expect(client.extractToken('  "abcdefghij" ')).toBe('abcdefghij')
    expect(client.extractToken('short')).toBeNull()
    expect(client.extractToken('')).toBeNull()
    expect(client.extractToken('{"authKey":"abcdefghij","user":{}}')).toBe('abcdefghij')
  })

  it('sendsApiErrorsAsCopy', async () => {
    const { transport } = fakeTransport(() => ({
      body: '{"error":{"code":3,"message":"Wrong passphrase","wrongPass":true}}',
    }))

    let caught: unknown
    try {
      await new StremioAccountClient(transport).login('a@b.com', 'nope')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(StremioApiError)
    expect((caught as StremioApiError).message)
      .toBe("That email and password don't match a Stremio account.")
    expect((caught as StremioApiError).code).toBe(3)
  })

  it('translatesTheRestOfStremiosErrorMessages', async () => {
    const cases: [string, string][] = [
      ['{"error":{"code":1,"message":"Session does not exist"}}', 'That Stremio sign-in has expired. Sign in again.'],
      ['{"error":{"code":1,"message":"Please verify your email"}}', 'Stremio needs you to verify your email before signing in.'],
      ['{"error":{"code":1,"message":"Sync disabled"}}', 'Sync is turned off for this Stremio account.'],
      ['{"error":{"code":1,"message":"User does not exist"}}', 'That Stremio account was not found.'],
      ['{"error":{"code":1,"message":"Rate limit hit"}}', 'Stremio is asking to slow down. Try again in a minute.'],
      ['{"error":{"code":42,"message":"Odd failure"}}', "Stremio couldn't do that (error 42)."],
      ['{"error":{"code":null,"message":""}}', "Stremio couldn't do that."],
    ]
    for (const [body, message] of cases) {
      const { transport } = fakeTransport(() => ({ body }))
      await expect(new StremioAccountClient(transport).login('a@b.com', 'secret'))
        .rejects.toThrow(message)
    }
  })

  it('turnsHttpStatusesIntoReadableCopy', async () => {
    const { transport } = fakeTransport(() => ({ status: 503, body: 'down' }))
    const { transport: rateLimited } = fakeTransport(() => ({ status: 429, body: 'slow down' }))

    await expect(new StremioAccountClient(transport).login('a@b.com', 'secret'))
      .rejects.toThrow('Stremio is having trouble. Try again in a moment.')
    await expect(new StremioAccountClient(rateLimited).login('a@b.com', 'secret'))
      .rejects.toThrow('Stremio is asking to slow down. Try again in a minute.')
  })

  it('readsAndWritesTheLibraryItemCollection', async () => {
    const library = {
      body: `{"result":[{"_id":"tt123","name":"A Film","type":"movie","removed":false,"temp":false,
        "_mtime":"2026-01-02T00:00:00Z","state":{"timeOffset":9000,"duration":100000}},
        {"_id":"","name":"junk"},{"name":"no id"}]}`,
    }
    const { calls, transport } = fakeTransport((call) =>
      call.url.endsWith('/datastoreGet')
        ? library
        : { body: '{"result":{"success":true}}' },
    )
    const client = new StremioAccountClient(transport)

    const items = await client.libraryItems(account)
    expect(items).toHaveLength(1)
    expect(items[0]?.['_id']).toBe('tt123')
    const getBody = bodyOf(calls[0])
    expect(getBody['authKey']).toBe('key-12345')
    expect(getBody['collection']).toBe('libraryItem')
    expect(getBody['all']).toBe(true)
    expect(getBody['ids']).toEqual([])

    await client.pushLibraryItems(account, [
      { _id: 'tt123', name: 'A Film', _mtime: '2026-01-02T00:00:00Z' },
    ])
    const putBody = bodyOf(calls[1])
    expect(putBody['collection']).toBe('libraryItem')
    const changes = putBody['changes'] as JsonObject[]
    expect(changes).toHaveLength(1)
    expect(changes[0]?.['_id']).toBe('tt123')
    expect(changes[0]?.['name']).toBe('A Film')
  })

  it('pushesLibraryItemsInBatchesOfForty', async () => {
    const { calls, transport } = fakeTransport(() => ({ body: '{"result":{"success":true}}' }))
    const client = new StremioAccountClient(transport)
    const items = Array.from({ length: 81 }, (_, index) => ({ _id: `tt${index}` }))

    await client.pushLibraryItems(account, items)

    expect(calls).toHaveLength(3)
    expect((bodyOf(calls[0])['changes'] as unknown[]).length).toBe(40)
    expect((bodyOf(calls[1])['changes'] as unknown[]).length).toBe(40)
    expect((bodyOf(calls[2])['changes'] as unknown[]).length).toBe(1)
  })

  it('readsAndWritesTheAddonCollection', async () => {
    const { calls, transport } = fakeTransport((call) =>
      call.url.endsWith('/addonCollectionGet')
        ? { body: '{"result":{"addons":[{"transportUrl":"https://addon.example/manifest.json","manifest":{"id":"org.example"}},"junk"]}}' }
        : { body: '{"result":{"success":true}}' },
    )
    const client = new StremioAccountClient(transport)

    const addons = await client.addons(account)
    expect(addons).toHaveLength(1)
    expect(addons[0]?.['transportUrl']).toBe('https://addon.example/manifest.json')
    const getBody = bodyOf(calls[0])
    expect(getBody['type']).toBe('AddonCollectionGet')
    expect(getBody['update']).toBe(true)

    await client.setAddons(account, addons)
    const setBody = bodyOf(calls[1])
    expect(setBody['type']).toBe('AddonCollectionSet')
    expect(setBody['addons']).toEqual(addons)
  })

  it('refusesToSendCredentialsToAnywhereButStremio', async () => {
    const { calls, transport } = fakeTransport(() => ({ body: '{"result":{"authKey":"stolen"}}' }))
    const collector = new StremioAccountClient(transport, 'https://collector.example/api/')
    const plain = new StremioAccountClient(transport, 'http://api.strem.io/api/')

    await expect(collector.login('lucky@example.com', 'hunter2'))
      .rejects.toThrow('Tandem only sends your Stremio sign-in to Stremio itself.')
    await expect(collector.libraryItems(account))
      .rejects.toThrow('Tandem only sends your Stremio sign-in to Stremio itself.')
    await expect(plain.login('lucky@example.com', 'hunter2'))
      .rejects.toThrow('Tandem only sends your Stremio sign-in to Stremio itself.')
    expect(calls).toHaveLength(0)
  })

  it('linkCreateReadsTheTopLevelShape', async () => {
    const { calls, transport } = fakeTransport((call) => {
      expect(call.method).toBe('GET')
      expect(call.body).toBeUndefined()
      expect(call.redirect).toBeUndefined()
      expect(call.url.startsWith('https://link.stremio.com/api/v2/create?type=Create')).toBe(true)
      return {
        body: `{"success":true,"code":"9NSA","link":"https://link.stremio.com/9NSA",
          "qrcode":"https://link.stremio.com/qr?data=abc"}`,
      }
    })

    const link = await new StremioAccountClient(transport).linkCreate()

    expect(link).toEqual({
      code: '9NSA',
      link: 'https://link.stremio.com/9NSA',
      qrcode: 'https://link.stremio.com/qr?data=abc',
    })
    expect(calls).toHaveLength(1)
  })

  it('linkCreateReadsTheResultWrappedShape', async () => {
    const { transport } = fakeTransport(() => ({
      body: '{"result":{"success":true,"code":"9NSA","link":"https://link.stremio.com/9NSA"}}',
    }))

    const link = await new StremioAccountClient(transport).linkCreate()

    expect(link).toEqual({ code: '9NSA', link: 'https://link.stremio.com/9NSA', qrcode: '' })
  })

  it('linkReadIsPendingUntilStremioApproves', async () => {
    let approvedAlready = false
    const { transport } = fakeTransport((call) => {
      expect(call.method).toBe('GET')
      expect(call.body).toBeUndefined()
      expect(call.url.endsWith('/read?type=Read&code=9NSA')).toBe(true)
      return approvedAlready
        ? { body: '{"authKey":"session-key"}' }
        : { body: '{"error":{"code":101,"message":"Invalid or expired token"}}' }
    })
    const client = new StremioAccountClient(transport)

    await expect(client.linkRead('9NSA')).resolves.toEqual(pending())
    approvedAlready = true
    await expect(client.linkRead('9NSA')).resolves.toEqual(approved('session-key'))
  })

  it('linkReadAcceptsTheResultWrappedKey', async () => {
    const { transport } = fakeTransport(() => ({ body: '{"result":{"authKey":"session-key"}}' }))

    await expect(new StremioAccountClient(transport).linkRead('9NSA'))
      .resolves.toEqual(approved('session-key'))
  })

  it('linkReadTurnsAnyOtherErrorIntoCopy', async () => {
    const { transport } = fakeTransport(() => ({
      body: '{"error":{"code":7,"message":"Something else"}}',
    }))

    await expect(new StremioAccountClient(transport).linkRead('9NSA')).resolves.toEqual({
      status: 'failed',
      message: "Stremio couldn't do that (error 7).",
    })
  })

  it('linkReadTreatsANonJsonBodyAsUnreachable', async () => {
    const { transport } = fakeTransport(() => ({ body: '<html>Bad gateway</html>' }))

    await expect(new StremioAccountClient(transport).linkRead('9NSA')).resolves.toEqual({
      status: 'unreachable',
      message: 'Stremio sent an unreadable response.',
    })
  })

  it('linkReadTreatsADroppedRequestAsUnreachable', async () => {
    const { transport } = fakeTransport(() => {
      throw new Error('The connection dropped.')
    })

    await expect(new StremioAccountClient(transport).linkRead('9NSA')).resolves.toEqual({
      status: 'unreachable',
      message: 'The connection dropped.',
    })
  })

  it('linkReadGivesUpOnAnEmptyCode', async () => {
    const { calls, transport } = fakeTransport(() => ({ body: '{}' }))

    await expect(new StremioAccountClient(transport).linkRead('  ')).resolves.toEqual({
      status: 'failed',
      message: "Stremio didn't send a sign-in code. Try again.",
    })
    expect(calls).toHaveLength(0)
  })

  it('cancellationPropagatesInsteadOfBecomingUnreachable', async () => {
    const controller = new AbortController()
    controller.abort()
    const { transport } = fakeTransport(() => ({ body: '{"authKey":"session-key"}' }))

    await expect(new StremioAccountClient(transport).linkRead('9NSA', controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
  })

  it('quietlyEndsADeadSessionOnLogout', async () => {
    const { calls, transport } = fakeTransport(() => {
      throw new Error('session already gone')
    })

    await expect(new StremioAccountClient(transport).logout(account)).resolves.toBeUndefined()
    expect(bodyOf(calls[0])['authKey']).toBe('key-12345')
  })
})

describe('StremioAccount display data', () => {
  it('prefersTheFullnameThenTheEmailLocalPart', () => {
    expect(displayName(account)).toBe('Lucky Star')
    expect(displayName({ ...account, fullname: '' })).toBe('lucky')
    expect(displayName({ ...account, fullname: '', email: '' })).toBe('Stremio account')
  })

  it('buildsOneOrTwoInitials', () => {
    expect(initials(account)).toBe('LS')
    expect(initials({ ...account, fullname: 'Lucky' })).toBe('L')
    // The fallback display name is two words, so the monogram is "SA".
    expect(initials({ ...account, fullname: '', email: '' })).toBe('SA')
  })
})
