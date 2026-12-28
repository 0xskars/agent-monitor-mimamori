import { assert, test } from 'orca/testing'
import { resolveCli } from './cli'

const layouts = [
  {
    name: 'Windows', platform: 'win32', app: 'C:\\Program Files\\Orca\\Orca.exe',
    resources: 'C:\\Program Files\\Orca\\resources', launcher: 'bin\\orca.exe', runtime: 'runtime\\bun-aot\\orca-runtime.exe'
  },
  {
    name: 'Linux AppImage', platform: 'linux', app: '/tmp/.mount_orca-X/orca-ide',
    resources: '/tmp/.mount_orca-X/resources', launcher: 'bin/orca-ide', runtime: 'runtime/bun-aot/orca-runtime'
  },
  {
    name: 'Linux deb', platform: 'linux', app: '/opt/Orca/orca-ide',
    resources: '/opt/Orca/resources', launcher: 'bin/orca-ide', runtime: 'runtime/bun-aot/orca-runtime'
  },
  {
    name: 'macOS', platform: 'darwin', app: '/Applications/Orca.app/Contents/MacOS/Orca',
    resources: '/Applications/Orca.app/Contents/Resources', launcher: 'bin/orca', runtime: 'runtime/bun-aot/orca-runtime'
  }
]

for (const { name, platform, app, resources, launcher, runtime } of layouts) {
  const separator = platform === 'win32' ? '\\' : '/'
  const cli = resources + separator + launcher
  const aot = resources + separator + runtime
  const cwd = () => app.slice(0, app.lastIndexOf(separator))
  const files = new Set([app, cli, aot, resources + separator + 'app.asar'])
  const exists = (file: string) => files.has(file)

  test(`${name}: the Electron host finds the packaged CLI, not the app`, () => {
    assert.equal(resolveCli({ platform, execPath: app, env: {}, cwd }, exists), cli)
  })

  test(`${name}: the bundled runtime finds the same CLI without an override`, () => {
    assert.equal(resolveCli({ platform, execPath: aot, env: {}, cwd }, exists), cli)
  })

  test(`${name}: the host's resources path works even when the runtime moves`, () => {
    const execPath = platform === 'win32' ? 'D:\\other\\host.exe' : '/elsewhere/host'
    const env = { ORCA_APP_RESOURCES_PATH: resources }
    assert.equal(resolveCli({ platform, execPath, env, cwd: () => '/' }, exists), cli)
  })

  test(`${name}: a downloaded runtime uses Orca's resources, not its own folder`, () => {
    const profile = platform === 'win32' ? 'C:\\Users\\me\\Orca' : '/home/me/Orca'
    const execPath = [profile, 'runtime', 'bun-aot', '1.4.313', runtime.split(separator).pop()].join(separator)
    const env = { ORCA_APP_RESOURCES_PATH: resources }
    assert.equal(resolveCli({ platform, execPath, env, cwd: () => profile }, exists), cli)
    assert.equal(resolveCli({ platform, execPath, env: { ORCA_USER_DATA_PATH: profile }, cwd }, exists), cli)
  })

  test(`${name}: missing launcher never selects the app or searches outside the package`, () => {
    const missing = (file: string) => !file.startsWith(resources + separator + 'bin' + separator)
    for (const execPath of [app, aot]) {
      assert.equal(resolveCli({ platform, execPath, env: {}, cwd }, missing), null)
    }
    assert.equal(resolveCli({ platform, execPath: aot, env: { ORCA_CLI_COMMAND: app }, cwd }, exists), null)
  })
}

test('ORCA_CLI_COMMAND wins over both the resources directory and the executable layout', () => {
  const override = '/home/me/.config/Orca/linux-orca-cli-shim/orca'
  const env = { ORCA_CLI_COMMAND: override, ORCA_APP_RESOURCES_PATH: '/opt/Orca/resources' }
  const worker = { platform: 'linux', execPath: '/opt/Orca/orca-ide', env, cwd: () => '/opt/Orca' }
  const exists = (file: string) => [override, '/opt/Orca/resources/bin/orca-ide'].includes(file)
  assert.equal(resolveCli(worker, exists), override)
  for (const command of ['/missing/orca', 'orca-ide', 'orca']) {
    assert.equal(resolveCli({ ...worker, env: { ...env, ORCA_CLI_COMMAND: command } }, exists), null)
  }
})

test('Linux still accepts an older packaged orca launcher, never one above a mount', () => {
  const worker = { platform: 'linux', execPath: '/tmp/.mount_orca-X/orca-ide', env: {}, cwd: () => '/tmp' }
  const legacy = '/tmp/.mount_orca-X/resources/bin/orca'
  assert.equal(resolveCli(worker, (file) => file === legacy), legacy)
  assert.equal(resolveCli(worker, (file) => file === '/tmp/resources/bin/orca-ide'), null)
  assert.equal(resolveCli({ ...worker, execPath: '/tmp/unknown/orca-runtime' }, () => true), null)
})
