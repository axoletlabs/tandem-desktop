const languages = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
const unknown = /^(?:und|unk|unknown|none|null|n\/a|---)?$/i

function languageName(raw: string): string | undefined {
  if (unknown.test(raw)) return
  if (!/^[a-z]{2,3}([_-][a-z0-9]{2,8})*$/i.test(raw)) return raw
  try {
    return languages.of(raw.replaceAll('_', '-')) ?? raw
  } catch {
    return raw
  }
}

/** Preserve edition names and track numbers when several tracks share a language. */
export function trackLabel(title: string, tag?: string) {
  const name = title.trim()
  const code = tag?.trim() ?? ''
  const language = languageName(code)
  if (unknown.test(name)) return { label: language ?? 'Unnamed track' }
  if (!language) return { label: name }
  if (name.toLowerCase() === code.toLowerCase()) return { label: language }
  if (/^(audio|subtitle|track) \d+$/i.test(name)) return { label: language, detail: name }
  const [label, ...provider] = name.split(' · ')
  if (label.toLowerCase() === language.toLowerCase()) {
    return { label, detail: provider.join(' · ') || undefined }
  }
  return { label: name, detail: language }
}
