/**
 * Which section the reader is in while a scrolling pane moves. `offsets` are the
 * section tops measured from the pane's top edge.
 *
 * Normally that is the last section to have crossed the activation line. At the
 * end of the scroll the last sections can no longer be brought up to that line,
 * so there the first section still whole at the top wins while it sits in the
 * upper half of the pane. Without that a short final section could never be
 * reached by scrolling, only by clicking it.
 */
export function sectionInView(
  offsets: readonly number[], atEnd: boolean, line: number, half: number,
): number {
  if (offsets.length === 0) return -1
  if (atEnd) {
    const whole = offsets.findIndex((offset) => offset >= -1)
    if (whole >= 0 && (offsets[whole] ?? Infinity) < half) return whole
  }
  let active = 0
  for (const [index, offset] of offsets.entries()) {
    if (offset <= line) active = index
  }
  return active
}

/** The activation line sits a little under the pane's top edge and never far into a short pane. */
export function activationLine(paneHeight: number): number {
  return Math.min(96, paneHeight * .2)
}
