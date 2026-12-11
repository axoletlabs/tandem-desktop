import { expect, test } from 'vitest'
import { AccountStore } from './accountStore'

test('stores the session key in credentials and the profile separately', async () => {
  const preferences = new Map<string, string>()
  let secret: string | null = null
  const store = new AccountStore({
    read: () => Promise.resolve(secret),
    save(authKey) {
      secret = authKey
      return Promise.resolve()
    },
    clear() {
      secret = null
      return Promise.resolve()
    },
  }, {
    get: (name) => preferences.get(name) ?? null,
    set(name, value) { preferences.set(name, value) },
    remove(name) { preferences.delete(name) },
  })
  const account = { authKey: 'fixture-secret', email: 'tester@example.test', fullname: 'Tandem Tester', userId: 'test', signedInAt: 1 }
  await store.save(account)
  expect(secret).toBe(account.authKey)
  expect([...preferences.values()].join('')).not.toContain(account.authKey)
  expect(await store.load()).toEqual(account)
  await store.clear()
  expect(await store.load()).toBeUndefined()
  expect(preferences.size).toBe(0)
})
