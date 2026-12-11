import { once } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import { appImageAwareRelaunch } from './appimage-aware-relaunch'

const { relaunch, spawned } = vi.hoisted(() => ({
  relaunch: vi.fn(),
  spawned: [] as ChildProcess[]
}))

vi.mock('electron', () => ({ app: { relaunch } }))
vi.mock('@orca/process-host', async (importActual) => {
  const actual = await importActual<typeof ProcessHost>()
  return {
    spawnProcess: vi.fn((...args: Parameters<typeof actual.spawnProcess>) => {
      const child = actual.spawnProcess(...args)
      spawned.push(child)
      return child
    })
  }
})

const MOUNT = '/tmp/.mount_orcaAbc'
const original = {
  platform: process.platform,
  execPath: process.execPath,
  env: { ...process.env }
}
let scratch = ''

function simulate(platform: NodeJS.Platform, execPath: string, env: NodeJS.ProcessEnv): void {
  Object.defineProperty(process, 'platform', { value: platform })
  Object.defineProperty(process, 'execPath', { value: execPath })
  process.env = { ...original.env, ...env }
}

beforeEach(() => {
  relaunch.mockReset()
  scratch = mkdtempSync(join(tmpdir(), 'orca-appimage-relaunch-'))
})

afterEach(() => {
  for (const child of spawned.splice(0)) {
    child.stdin?.end()
    child.kill()
  }
  Object.defineProperty(process, 'platform', { value: original.platform })
  Object.defineProperty(process, 'execPath', { value: original.execPath })
  process.env = { ...original.env }
  rmSync(scratch, { recursive: true, force: true })
})

const keepsElectronRelaunch: [
  string,
  NodeJS.Platform,
  string,
  NodeJS.ProcessEnv,
  Electron.RelaunchOptions?
][] = [
  ['a deb install', 'linux', '/opt/Orca/orca-ide', {}],
  ['a mount without APPIMAGE', 'linux', `${MOUNT}/orca-ide`, { APPIMAGE: '' }],
  ['a caller execPath', 'linux', `${MOUNT}/orca-ide`, {}, { execPath: '/opt/Orca/orca-ide' }],
  ['macOS', 'darwin', `${MOUNT}/orca-ide`, {}]
]

it.each(keepsElectronRelaunch)(
  'keeps app.relaunch for %s',
  (_, platform, execPath, env, options) => {
    simulate(platform, execPath, { APPIMAGE: '/home/u/orca.AppImage', ...env })
    relaunch.mockReturnValue(false)

    expect(appImageAwareRelaunch(options)).toBe(false)
    expect(relaunch).toHaveBeenCalledExactlyOnceWith(options)
    expect(spawned).toHaveLength(0)
  }
)

// The helper's POSIX shell only ever runs on Linux.
describe.skipIf(process.platform === 'win32')('AppImage file relaunch', () => {
  let output = ''

  async function startRelaunch(env: NodeJS.ProcessEnv, execPath: string): Promise<ChildProcess> {
    const appImage = join(scratch, 'orca.AppImage')
    output = join(scratch, 'relaunched')
    writeFileSync(
      appImage,
      `#!/bin/sh\n{ printf '%s\\n' "$@"; printf '%s\\n' "\${APPDIR-unset}" "$PATH"; } > '${output}'\n`
    )
    chmodSync(appImage, 0o755)
    simulate('linux', execPath, { APPIMAGE: appImage, ...env })

    expect(appImageAwareRelaunch({ args: ['--flag', '/home/u/my repo'] })).toBe(true)
    expect(relaunch).not.toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(existsSync(output)).toBe(false)
    return spawned[0]!
  }

  it('runs a FUSE-mounted AppImage file with the original args and a clean env only after this process exits', async () => {
    const helper = await startRelaunch(
      { APPDIR: MOUNT, PATH: `${MOUNT}/usr/bin:/usr/bin:/bin` },
      `${MOUNT}/orca-ide`
    )

    // Closing stdin stands in for this process exiting.
    helper.stdin!.end()
    await once(helper, 'exit')
    expect(readFileSync(output, 'utf8').split('\n')).toEqual([
      '--flag',
      '/home/u/my repo',
      'unset',
      '/usr/bin:/bin',
      ''
    ])
  })

  it('re-extracts an extract-and-run AppImage only after the old runtime removed its dir', async () => {
    const extracted = join(scratch, 'appimage_extracted_abc')
    mkdirSync(extracted)
    const helper = await startRelaunch(
      { APPDIR: extracted, PATH: '/usr/bin:/bin' },
      join(extracted, 'orca-ide')
    )

    helper.stdin!.end()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(existsSync(output)).toBe(false)

    rmSync(extracted, { recursive: true })
    await once(helper, 'exit')
    expect(readFileSync(output, 'utf8').split('\n')).toEqual([
      '--appimage-extract-and-run',
      '--flag',
      '/home/u/my repo',
      'unset',
      '/usr/bin:/bin',
      ''
    ])
  })
})
