import { spawnProcess } from '@orca/process-host'
import { app } from 'electron'
import { appImageEphemeralRootOf } from '../../../shared/desktop-distribution/appimage/appimage-ephemeral-root'
import { envWithoutAppImageRuntime } from '../../pty/shell-startup/appimage-terminal-env'

// stdin reaches EOF only once this process has exited and released the single-instance lock.
const EXEC_AFTER_PARENT_EXIT = 'read -r _; exec "$@" </dev/null'

/** app.relaunch, except a FUSE-mounted AppImage relaunches through its file. Returns false when nothing was scheduled. */
export function relaunchProcess(options?: Electron.RelaunchOptions): boolean {
  const appImagePath = options?.execPath ? undefined : mountedAppImagePath()
  if (!appImagePath) {
    // Typed void, but Electron returns false when it cannot start the relauncher.
    const registered: unknown = app.relaunch(options)
    return registered !== false
  }
  // Electron's relauncher would run the binary in this mount after the mount is torn down, and its
  // helper sets NO_NEW_PRIVS, so even the AppImage file could not mount again through setuid fusermount.
  const helper = spawnProcess({
    program: '/bin/sh',
    args: [
      '-c',
      EXEC_AFTER_PARENT_EXIT,
      'orca-relaunch',
      appImagePath,
      ...(options?.args ?? process.argv.slice(1))
    ],
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
    env: envWithoutAppImageRuntime(process.env)
  })
  helper.once('error', () => {})
  helper.unref()
  return helper.pid !== undefined
}

function mountedAppImagePath(): string | undefined {
  return process.platform === 'linux' && appImageEphemeralRootOf(process.execPath)?.kind === 'mount'
    ? process.env.APPIMAGE || undefined
    : undefined
}
