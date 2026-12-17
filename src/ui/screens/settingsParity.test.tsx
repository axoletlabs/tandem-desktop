import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import settings from '../../../tests/parity/settings.json'
import { Settings } from './Settings'

vi.mock('../../native', () => ({ native: { window: {}, preferences: { get: () => null }, supportsLanRooms: true } }))

test('Settings renders the shared Android labels', () => {
  const html = renderToStaticMarkup(<Settings enabledAddons={2} onAccount={() => {}} onNavigate={() => {}} />)
  for (const label of settings.labels) expect(html).toContain(`>${label.replaceAll('&', '&amp;')}<`)
})

test('About describes the current open source license', () => {
  const html = renderToStaticMarkup(<Settings enabledAddons={2} onAccount={() => {}} onNavigate={() => {}} />)
  const about = html.split('id="settings-panel-about"')[1].split('</section>')[0]
  expect(about).toContain('Open source under the MIT License')
})
