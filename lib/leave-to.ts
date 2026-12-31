let leave = (url: string): void => window.location.assign(url)

/** Sends the browser to another site. */
export const leaveTo = (url: string): void => leave(url)

/** Replaces how the browser leaves, which a test cannot follow. Returns the previous way. */
export function setLeaveTo(next: (url: string) => void): (url: string) => void {
  const previous = leave
  leave = next
  return previous
}
