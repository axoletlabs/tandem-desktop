export function startTimings(): void {
  // Desktop-only startup timing marks are disabled in the static web bundle.
}

export function mark(stage: string): void {
  void stage
}
