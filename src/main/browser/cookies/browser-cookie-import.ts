import type { BrowserCookieImportResult } from '../../../shared/browser/workspaces/browser-workspace-types'
import type { DetectedBrowser } from './sources/browser-cookie-source-profiles'
import type { CookieImportOptions } from './imports/cookie-import-contracts'
import { importChromiumCookies } from './chromium/import-cookies'
import { importCookiesFromFirefox } from './sources/browser-cookie-firefox-import'
import { importCookiesFromSafari } from './sources/browser-cookie-safari-import'
import { saveSessionCookiesAfterImport } from './session-restore/browser-session-cookie-save-now'

/** Every import from a browser lands here: it records what it wrote, or runs a refresh. */
export async function importCookiesFromBrowser(
  browser: DetectedBrowser,
  targetPartition: string,
  options: CookieImportOptions = {}
): Promise<BrowserCookieImportResult> {
  if (options.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const { prepareCookieRefresh, finishCookieRefresh, recordBrowserCookieImport } =
    await import('./refresh/browser-cookie-refresh')
  const refreshPlan = options.refresh
    ? await prepareCookieRefresh(browser, targetPartition, options.refresh.includeChanged)
    : null
  if (refreshPlan && 'result' in refreshPlan) {
    return refreshPlan.result
  }
  const effectiveOptions: CookieImportOptions = refreshPlan
    ? { ...options, refresh: undefined, sites: refreshPlan.targets }
    : options
  const generation = refreshPlan
    ? refreshPlan.generation
    : (await import('./refresh/browser-cookie-import-record')).readCookieImportPartitionGeneration(
        targetPartition
      )
  const result: BrowserCookieImportResult | null =
    refreshPlan && refreshPlan.targets.length === 0
      ? null
      : browser.family === 'firefox'
        ? await importCookiesFromFirefox(browser, targetPartition, effectiveOptions)
        : browser.family === 'safari'
          ? await importCookiesFromSafari(browser, targetPartition, effectiveOptions)
          : await importChromiumCookies(browser, targetPartition, effectiveOptions)
  if (result?.ok && result.summary.importedCookies > 0 && options.saveSessionCookies !== false) {
    await saveSessionCookiesAfterImport(targetPartition)
  }
  if (refreshPlan) {
    return finishCookieRefresh(targetPartition, refreshPlan, result)
  }
  if (result?.ok && result.summary.importedCookies > 0) {
    try {
      await recordBrowserCookieImport(
        browser,
        targetPartition,
        options,
        result.summary.domains,
        generation
      )
    } catch {
      // The import landed; losing its record only loses Refresh for it.
    }
  }
  return result ?? { ok: false, reason: 'Import did not produce a result.' }
}
