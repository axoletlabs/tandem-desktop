import { expect, test } from 'vitest'
import { activationLine, sectionInView } from './settingsHelpers'

test('the last section past the activation line is the one in view', () => {
  expect(sectionInView([0, 300, 700, 1100], false, 96, 320)).toBe(0)
  expect(sectionInView([-200, 60, 500, 900], false, 96, 320)).toBe(1)
  // A section that starts below the line has not arrived yet.
  expect(sectionInView([-200, 100, 500, 900], false, 96, 320)).toBe(0)
  expect(sectionInView([-900, -600, -300, 10], false, 96, 320)).toBe(3)
  expect(sectionInView([], false, 96, 320)).toBe(-1)
})

test('at the end of the scroll the first whole section is chosen while it sits high in the pane', () => {
  // A long tail of short sections: the line would still point at the section above.
  expect(sectionInView([-50, 150, 300, 520], true, 96, 320)).toBe(1)
  // The last section fills the pane, so the line already names it.
  expect(sectionInView([-700, -300, 40, 500], true, 96, 320)).toBe(2)
  // The first whole section starts below the middle: the line still decides.
  expect(sectionInView([-500, 340], true, 96, 320)).toBe(0)
  // Everything fits without scrolling.
  expect(sectionInView([0, 240, 480], true, 96, 320)).toBe(0)
})

test('the activation line stays near the top and follows a short pane', () => {
  expect(activationLine(800)).toBe(96)
  expect(activationLine(300)).toBe(60)
})
