import { expect, test } from '@playwright/test'

/**
 * The desktop half of "Use my computer": the Settings pane that starts the server phones pair
 * with. That pane exists only inside the Windows app, where no suite can reach it, so
 * `tests/panes/computer.html` mounts it with a stand-in server.
 *
 * The selectors and script strings are those of `checkComputer()` in
 * `src-tauri/ci/windows-smoke.mjs`, which drives the real pane on Windows. WebDriver runs a
 * script as a function body, so each is wrapped the same way here: a change that breaks them
 * fails here first.
 */

const pane = 'section[aria-labelledby="settings-computer"]'
const toggle = `${pane} label:has(input[role=switch])`

test('the Use my computer pane starts the server by its switch, shows the code and the phones, and stops it again', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const evaluate = (script: string) => page.evaluate(`(() => { ${script} })()`)
  const shownCode = () => evaluate(
    `return (document.querySelector(${JSON.stringify(`${pane} .computer-code`)})?.textContent ?? "").replaceAll(" ", "")`)
  const paneText = () => evaluate(`return document.querySelector(${JSON.stringify(pane)})?.textContent ?? ""`)
  const press = (text: string) => evaluate(
    `const button = [...document.querySelectorAll(${JSON.stringify(`${pane} button`)})].find((node) => node.textContent.includes(${JSON.stringify(text)})); if (button) button.click(); return Boolean(button);`)

  await page.goto('/tests/panes/computer.html')
  await expect(page.locator(`${pane} input[role=switch]`)).toBeEnabled()

  // A start that fails says so, leaves the switch off, and is not remembered as on.
  await evaluate('window.failNextStart()')
  await page.locator(toggle).click()
  await expect(page.locator(`${pane} [role=alert]`)).toHaveText('Could not start the computer server. Try again.')
  expect(await evaluate('return localStorage.getItem("tandem.computer-enabled")')).toBe(null)

  // The switch starts the server; the pane then shows the address and the pairing code.
  await page.locator(toggle).click()
  await expect.poll(shownCode).toBe('123456')
  expect(await paneText()).toContain('http://192.168.1.50:8988/')

  // Both ways in are named: the address for this Wi-Fi, and the relay for away from home,
  // which says whether the computer is connected to it.
  expect(await paneText()).toContain('On this Wi-Fi')
  expect(await paneText()).toContain('Away from home')
  expect(await paneText()).toContain('Through the Tandem relay')
  expect(await paneText()).toContain('Video played away from home travels through the Tandem relay.')
  await expect(page.locator(`${pane} #computer-relay`)).toHaveText('Not connected')
  await evaluate('window.relay(true)')
  await expect(page.locator(`${pane} #computer-relay`)).toHaveText('Connected')

  // The pane hears of a phone that paired, lists it, and shows the day it paired.
  await evaluate('window.pair("CI phone", Date.UTC(2026, 11, 15))')
  await expect.poll(paneText).toContain('CI phone')
  await expect.poll(paneText).toContain('Dec 15')

  // "New code" replaces the code on the pane.
  expect(await press('New code')).toBe(true)
  await expect.poll(shownCode).toBe('654321')

  // A code that ran out is not left on screen, and the pane says to ask for another.
  await evaluate('window.expire()')
  await expect.poll(shownCode).toBe('\u2014')
  expect(await paneText()).toContain('Ask for a new code')

  // "Forget all phones" asks for a second tap, then forgets.
  expect(await press('Forget all phones')).toBe(true)
  expect(await paneText()).toContain('CI phone')
  expect(await press('Forget every paired phone?')).toBe(true)
  await expect.poll(paneText).not.toContain('CI phone')

  // The switch stops the server, and the app remembers that for its next launch.
  await page.locator(toggle).click()
  await expect.poll(paneText).not.toContain('Pairing code')
  await expect.poll(paneText).not.toContain('Away from home')
  expect(await evaluate('return localStorage.getItem("tandem.computer-enabled")')).toBe('off')

  // Switched on earlier: after a launch the pane finds the server off and starts it itself.
  await evaluate('localStorage.setItem("tandem.computer-enabled", "on")')
  await page.reload()
  await expect(page.locator(`${pane} input[role=switch]`)).toBeEnabled()
  await expect.poll(shownCode).toBe('123456')

  expect(errors).toEqual([])
})
