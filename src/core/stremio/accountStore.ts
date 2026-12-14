import type { StremioAccount } from './account'
import { isObject, parseUrl, stringAt } from './json'

export interface AccountCredentials {
  read(): Promise<string | null>
  save(authKey: string): Promise<void>
  clear(): Promise<void>
}

interface ProfileStorage {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

const profileKey = 'stremio.profile'

type AccountProfile = Omit<StremioAccount, 'authKey'>

function readProfile(raw: string | null): AccountProfile {
  const empty = { email: '', userId: '', fullname: '', signedInAt: 0 }
  if (!raw) return empty
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isObject(parsed)) return empty
    const avatar = parseUrl(stringAt(parsed, 'avatar') ?? '')
    return {
      email: stringAt(parsed, 'email') ?? '',
      userId: stringAt(parsed, 'userId') ?? '',
      fullname: stringAt(parsed, 'fullname') ?? '',
      avatar: avatar?.protocol === 'https:' ? avatar.href : undefined,
      signedInAt: typeof parsed.signedInAt === 'number' && Number.isFinite(parsed.signedInAt) ? parsed.signedInAt : 0,
    }
  } catch {
    return empty
  }
}

export class AccountStore {
  constructor(private readonly credentials: AccountCredentials, private readonly profile: ProfileStorage) {}

  async load(): Promise<StremioAccount | undefined> {
    const authKey = await this.credentials.read()
    if (authKey?.trim()) return { authKey, ...readProfile(this.profile.get(profileKey)) }
  }

  async save({ authKey, email, userId, fullname, avatar, signedInAt }: StremioAccount): Promise<void> {
    await this.credentials.save(authKey)
    this.profile.set(profileKey, JSON.stringify({ email, userId, fullname, avatar, signedInAt }))
  }

  async clear(): Promise<void> {
    await this.credentials.clear()
    this.profile.remove(profileKey)
  }
}
