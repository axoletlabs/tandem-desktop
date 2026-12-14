/**
 * Opens a modal sheet. On the touch shells focus stays on the sheet itself: Safari paints a
 * focus ring on the first control when a tap opens a dialog, and the sheet's own focus is what
 * VoiceOver announces first (through aria-labelledby) anyway.
 */
export function openSheet(element: HTMLDialogElement | null | undefined): void {
  if (!element) return
  element.showModal()
  if (typeof document !== 'undefined' && document.documentElement.dataset.shell === 'mobile') {
    element.focus({ preventScroll: true })
  }
}
