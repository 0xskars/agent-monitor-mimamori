import { posix, win32 } from 'node:path'

type WorkerProcess = {
  platform: string
  execPath: string
  env: Record<string, string | undefined>
  cwd(): string
}

/** Never search PATH: both Windows and the Linux AppImage can find the desktop app first. */
export function resolveCli(worker: WorkerProcess, exists: (file: string) => boolean): string | null {
  const { platform, env } = worker
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const command = env.ORCA_CLI_COMMAND
  if (command) {
    if (!path.isAbsolute(command) || !exists(command)) return null
    // Refuse the desktop executable even if explicitly named instead of its launcher.
    const folder = path.dirname(command)
    if (platform === 'darwin' ? folder.endsWith('.app/Contents/MacOS') : exists(path.join(folder, 'resources', 'app.asar'))) return null
    return command
  }

  const resources = env.ORCA_APP_RESOURCES_PATH || packagedResources(worker, exists)
  if (!resources || !path.isAbsolute(resources)) return null
  const bin = path.join(resources, 'bin')
  const names = windows ? ['orca.exe'] : platform === 'linux' ? ['orca-ide', 'orca'] : ['orca']
  for (const name of names) {
    const file = path.join(bin, name)
    if (exists(file)) return file
  }
  return null
}

/** Older workers have only their executable and, for early downloads, the app's working directory. */
function packagedResources(worker: WorkerProcess, exists: (file: string) => boolean): string | null {
  const { platform, execPath, env } = worker
  const windows = platform === 'win32'
  const path = windows ? win32 : posix
  const folder = path.dirname(execPath)
  const program = path.basename(execPath)
  if (program === (windows ? 'orca-runtime.exe' : 'orca-runtime')) {
    const parent = path.dirname(folder)
    if (path.basename(folder) === 'bun-aot' && path.basename(parent) === 'runtime') {
      const resources = path.dirname(parent)
      return path.basename(resources) === (platform === 'darwin' ? 'Resources' : 'resources') ? resources : null
    }
    // Before 1.4.314, downloaded hosts got no resources path, but started beside the app.
    const profile = env.ORCA_USER_DATA_PATH
    if (!profile || parent !== path.join(profile, 'runtime', 'bun-aot')) return null
    const cwd = worker.cwd()
    if (platform === 'darwin' && !cwd.endsWith('.app/Contents/MacOS')) return null
    const resources = platform === 'darwin' ? path.join(cwd, '..', 'Resources') : path.join(cwd, 'resources')
    return exists(path.join(resources, 'app.asar')) ? resources : null
  }
  if (platform === 'darwin') {
    const bundle = /^(.*?\.app\/Contents)\//.exec(execPath)?.[1]
    return bundle ? path.join(bundle, 'Resources') : null
  }
  const desktop = windows ? /^orca\.exe$/i : /^(orca-ide|orca|Orca)$/
  return desktop.test(program) ? path.join(folder, 'resources') : null
}
