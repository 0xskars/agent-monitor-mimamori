// The few Node built-ins the worker uses; the plugin has no @types/node.
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: readonly string[],
    options: { timeout?: number; maxBuffer?: number; windowsHide?: boolean },
    callback: (error: (Error & { code?: string | number }) | null, stdout: string, stderr: string) => void
  ): unknown
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: URL, encoding: 'utf8'): string
}

declare module 'node:os' {
  export function cpus(): readonly unknown[]
}

declare module 'node:path' {
  type Paths = {
    basename(path: string): string
    dirname(path: string): string
    isAbsolute(path: string): boolean
    join(...parts: string[]): string
  }
  export const posix: Paths
  export const win32: Paths
}

declare const process: {
  readonly env: Record<string, string | undefined>
  readonly execPath: string
  cwd(): string
  readonly platform: string
  readonly pid: number
  kill(pid: number, signal: 'SIGTERM'): true
}

declare const Buffer: {
  from(text: string, encoding: 'utf16le'): { toString(encoding: 'base64'): string }
}
