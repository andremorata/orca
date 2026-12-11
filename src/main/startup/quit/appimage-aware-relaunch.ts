import { spawnProcess } from '@orca/process-host'
import { app } from 'electron'
import { appImageEphemeralRootOf } from '../../../shared/desktop-distribution/appimage/appimage-ephemeral-root'
import { envWithoutAppImageRuntime } from '../../pty/shell-startup/appimage-terminal-env'

// stdin reaches EOF only once this process has exited and released the single-instance lock.
// Then wait up to 30 s for the old runtime to delete the extract dir ($1) the new run reuses.
const EXEC_AFTER_PARENT_EXIT =
  'read -r _; d=$1; shift; n=0; while [ -n "$d" ] && [ -e "$d" ] && [ "$n" -lt 300 ]; do sleep 0.1; n=$((n+1)); done; exec "$@" </dev/null'

type AppImageRelaunch = { file: string; awaitRemoved: string; runtimeArgs: string[] }

/** app.relaunch, except an AppImage relaunches through its file. Returns false when nothing was scheduled. */
export function appImageAwareRelaunch(options?: Electron.RelaunchOptions): boolean {
  const appImage = options?.execPath ? undefined : runningAppImage()
  if (!appImage) {
    // Typed void, but Electron returns false when it cannot start the relauncher.
    const registered: unknown = app.relaunch(options)
    return registered !== false
  }
  // Electron's relauncher would run the binary in this mount or extract dir after it is torn down,
  // and its helper sets NO_NEW_PRIVS, so even the AppImage file could not mount again through setuid fusermount.
  try {
    const helper = spawnProcess({
      program: '/bin/sh',
      args: [
        '-c',
        EXEC_AFTER_PARENT_EXIT,
        'orca-relaunch',
        appImage.awaitRemoved,
        appImage.file,
        ...appImage.runtimeArgs,
        ...(options?.args ?? process.argv.slice(1))
      ],
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: envWithoutAppImageRuntime(process.env)
    })
    // An async spawn failure leaves pid undefined, which already reports false.
    helper.once('error', () => {})
    helper.unref()
    return helper.pid !== undefined
  } catch {
    return false
  }
}

function runningAppImage(): AppImageRelaunch | undefined {
  const root = process.platform === 'linux' ? appImageEphemeralRootOf(process.execPath) : null
  const file = process.env.APPIMAGE
  if (!root || !file) {
    return undefined
  }
  if (root.kind === 'mount') {
    return { file, awaitRemoved: '', runtimeArgs: [] }
  }
  // The runtime strips this flag from our argv; the same file re-extracts into this same dir.
  return {
    file,
    awaitRemoved: process.env.NO_CLEANUP === undefined ? root.path : '',
    runtimeArgs: ['--appimage-extract-and-run']
  }
}
