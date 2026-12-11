import { afterEach, describe, expect, it, vi } from 'vitest'
import { findSourceControlAgentBinary } from './source-control-agent-launch'

const aliasOnly = vi.hoisted((): { path: string | null } => ({ path: null }))

vi.mock('../../wsl/filesystem/wsl-guest-windows-drive-path', () => ({
  // Store aliases fail stat(); the resolver finds them only when aliases are not skipped.
  resolveGuestNativeProgramAsync: async (
    command: string,
    options: { skipWindowsAppExecutionAliases?: boolean }
  ) => (aliasOnly.path && !options.skipWindowsAppExecutionAliases ? aliasOnly.path : command)
}))

describe('findSourceControlAgentBinary on Windows', () => {
  const platform = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    aliasOnly.path = null
  })

  it('finds an agent installed only as a Store alias, like the spawn it replaces', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    aliasOnly.path = '/WindowsApps/codex.exe'
    await expect(
      findSourceControlAgentBinary({ binary: 'codex', cwd: '/repo', env: { Path: '/bin' } })
    ).resolves.toBe('/WindowsApps/codex.exe')
  })

  it('returns null for an agent that is not installed', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    await expect(
      findSourceControlAgentBinary({ binary: 'grok', cwd: '/repo', env: { Path: '/bin' } })
    ).resolves.toBeNull()
  })
})
