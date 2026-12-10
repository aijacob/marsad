let forced = false;

/** Set from settings: true means reduce motion whatever the system says. */
export function forceReducedMotion(on: boolean): void {
  forced = on;
  document.documentElement.dataset.motion = on ? 'reduced' : '';
}

export function reducedMotion(): boolean {
  return forced || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
