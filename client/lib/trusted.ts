// Trusted Types: script and worker addresses must be vetted by the page's one
// policy (same origin only). main.tsx installs it; other modules ask here.
let make: (url: string) => string = (u) => u;

export function setScriptUrlMaker(fn: (url: string) => string): void {
  make = fn;
}

/** A same-origin script address the page's Trusted Types policy accepts. */
export function scriptUrl(url: string): string {
  return make(url);
}
