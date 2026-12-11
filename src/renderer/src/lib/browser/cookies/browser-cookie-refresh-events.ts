const sourceListeners = new Set<() => void>()
const activeKeys = new Set<string>()
const activeListeners = new Set<() => void>()

const subscribe = (set: Set<() => void>, fn: () => void): (() => void) => {
  set.add(fn)
  return () => void set.delete(fn)
}
const emit = (set: Set<() => void>): void => set.forEach((fn) => fn())

export const subscribeCookieRefreshSources = (fn: () => void): (() => void) =>
  subscribe(sourceListeners, fn)
export const notifyCookieRefreshSourcesChanged = (): void => emit(sourceListeners)
export const isCookieRefreshActive = (routeKey: string): boolean => activeKeys.has(routeKey)
export const subscribeCookieRefreshActive = (fn: () => void): (() => void) =>
  subscribe(activeListeners, fn)

export function tryStartCookieRefresh(routeKey: string): boolean {
  if (activeKeys.has(routeKey)) {
    return false
  }
  activeKeys.add(routeKey)
  emit(activeListeners)
  return true
}

export const finishCookieRefreshActive = (routeKey: string): void => {
  if (activeKeys.delete(routeKey)) {
    emit(activeListeners)
  }
}
