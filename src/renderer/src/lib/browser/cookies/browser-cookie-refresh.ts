import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store/index'
import type {
  BrowserCookieImportExecutionResult,
  BrowserPageCookieImportRoute
} from '@/store/slices/browser/browser-slice-contract'
import { retainCookieImportExecutionHost } from '@/store/slices/browser/hosts/browser-host-state'
import { clientHostCookieImportTarget } from '@/store/slices/browser/profiles/browser-page-cookie-import-route'
import type { BrowserImportDestinationRoute } from '@/components/browser-pane/import/browser-data-import-model'
import { BROWSER_FAMILY_LABELS } from '../../../../../shared/browser/browser-family-labels'
import type {
  BrowserCookieRefreshSource,
  BrowserCookieRefreshTarget
} from '../../../../../shared/browser/cookies/browser-cookie-refresh'
import type { BrowserCookieImportResult } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { notifyCookieRefreshSourcesChanged } from './browser-cookie-refresh-events'

export type BrowserCookieRefreshRoute = {
  profileId: string
  pageRoute?: BrowserPageCookieImportRoute
  destinationRoute?: BrowserImportDestinationRoute
}

export type CookieRefreshPairingRevision = ReturnType<
  typeof captureRuntimeEnvironmentRequestRevision
>

const SHORT_FAMILY_LABELS: Partial<Record<string, string>> = { chrome: 'Chrome', edge: 'Edge' }

export function formatCookieRefreshSourceLabel(
  source: Pick<BrowserCookieRefreshSource, 'browserFamily' | 'profileName'>,
  short = false
): string {
  const family =
    (short ? SHORT_FAMILY_LABELS[source.browserFamily] : undefined) ??
    BROWSER_FAMILY_LABELS[source.browserFamily] ??
    source.browserFamily
  return source.profileName ? `${family} (${source.profileName})` : family
}

export function cookieRefreshRouteKey({
  profileId,
  pageRoute,
  destinationRoute
}: BrowserCookieRefreshRoute): string {
  if (pageRoute?.kind === 'ssh') {
    return `ssh:${pageRoute.sshTargetId}:${profileId}`
  }
  if (pageRoute?.kind === 'client-host') {
    return `client-host:${pageRoute.environmentId}:${pageRoute.browserPageId}:${profileId}`
  }
  if (destinationRoute?.kind === 'ssh') {
    return `ssh:${destinationRoute.sshTargetId}:${profileId}`
  }
  return destinationRoute?.kind === 'remote-runtime'
    ? `runtime:${destinationRoute.environmentId}:${profileId}`
    : `local:${profileId}`
}

export const captureCookieRefreshPairingRevision = (
  route: BrowserCookieRefreshRoute
): CookieRefreshPairingRevision | undefined =>
  route.destinationRoute?.kind === 'remote-runtime'
    ? captureRuntimeEnvironmentRequestRevision(route.destinationRoute.environmentId)
    : undefined

function resolveRefreshRoute({
  profileId,
  pageRoute,
  destinationRoute
}: BrowserCookieRefreshRoute): {
  target: BrowserCookieRefreshTarget
  hostId: ExecutionHostId
  hostLabel: string
  fallbackEnvironmentId: string | null
} {
  const state = useAppStore.getState()
  const ssh =
    pageRoute?.kind === 'ssh'
      ? pageRoute
      : destinationRoute?.kind === 'ssh'
        ? destinationRoute
        : null
  if (ssh) {
    return {
      target: { profileId, sshTargetId: ssh.sshTargetId },
      hostId: toSshExecutionHostId(ssh.sshTargetId),
      hostLabel: ssh.hostLabel,
      fallbackEnvironmentId: null
    }
  }
  const envId =
    pageRoute?.kind === 'client-host'
      ? pageRoute.environmentId
      : destinationRoute?.kind === 'remote-runtime'
        ? destinationRoute.environmentId
        : null
  if (envId) {
    const hostId = toRuntimeExecutionHostId(envId)
    return {
      target: clientHostCookieImportTarget(
        state,
        envId,
        profileId,
        pageRoute?.kind === 'client-host' ? pageRoute : undefined
      ),
      hostId,
      hostLabel: selectExecutionHostDisplayLabel(state, hostId),
      fallbackEnvironmentId: pageRoute?.kind === 'client-host' ? null : envId
    }
  }
  return {
    target: { profileId },
    hostId: LOCAL_EXECUTION_HOST_ID,
    hostLabel: selectExecutionHostDisplayLabel(state, LOCAL_EXECUTION_HOST_ID),
    fallbackEnvironmentId: null
  }
}

export async function readBrowserCookieRefreshSource(
  route: BrowserCookieRefreshRoute
): Promise<BrowserCookieRefreshSource | null> {
  const { target, fallbackEnvironmentId } = resolveRefreshRoute(route)
  const pairingRevision = captureCookieRefreshPairingRevision(route)
  try {
    const desktop = await window.api.browser.sessionCookieRefreshSource(target)
    if (desktop !== null) {
      return desktop.source
    }
    if (!fallbackEnvironmentId) {
      return null
    }
    return (
      (
        await callRuntimeRpc<{ source: BrowserCookieRefreshSource | null }>(
          { kind: 'environment', environmentId: fallbackEnvironmentId },
          'browser.profileCookieRefreshSource',
          { profileId: route.profileId },
          {
            background: true,
            timeoutMs: 15_000,
            expectedEnvironmentPairingRevision: pairingRevision
          }
        )
      ).source ?? null
    )
  } catch {
    return null
  }
}

export async function runBrowserCookieRefresh(
  route: BrowserCookieRefreshRoute,
  options: {
    includeChanged?: boolean
    expectedPairingRevision?: CookieRefreshPairingRevision
  } = {}
): Promise<BrowserCookieImportExecutionResult> {
  const { target, hostId, hostLabel, fallbackEnvironmentId } = resolveRefreshRoute(route)
  const includeChanged = options.includeChanged === true
  const pairingRevision =
    options.expectedPairingRevision ?? captureCookieRefreshPairingRevision(route)
  let ranOnClient = true
  const finish = (res: BrowserCookieImportResult) =>
    retainCookieImportExecutionHost(res, hostId, hostLabel, ranOnClient ? 'client' : 'remote')
  try {
    const desktop = await window.api.browser.sessionRefreshCookies({ ...target, includeChanged })
    let result: BrowserCookieImportResult
    if (desktop !== null) {
      result = desktop
    } else if (fallbackEnvironmentId) {
      ranOnClient = false
      result = await callRuntimeRpc<BrowserCookieImportResult>(
        { kind: 'environment', environmentId: fallbackEnvironmentId },
        'browser.profileRefreshCookies',
        { profileId: route.profileId, includeChanged },
        { timeoutMs: 30_000, expectedEnvironmentPairingRevision: pairingRevision }
      ).catch((error: unknown) => {
        if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
          return {
            ok: false as const,
            reason: translate(
              'browser.cookieRefresh.errors.serverCantRefresh',
              'Update Orca on this server to refresh imported cookies.'
            )
          }
        }
        throw error
      })
    } else {
      result = { ok: false, reasonCode: 'noRefreshSource', reason: 'No refresh source.' }
    }
    if (result.ok) {
      if (ranOnClient) {
        useAppStore.getState().recordFeatureInteraction?.('cookie-import')
      }
      await useAppStore
        .getState()
        .fetchBrowserSessionProfiles(hostId)
        .catch(() => {})
      notifyCookieRefreshSourcesChanged()
    }
    return finish(result)
  } catch (error) {
    return finish({ ok: false as const, reason: errorMessage(error) })
  }
}
