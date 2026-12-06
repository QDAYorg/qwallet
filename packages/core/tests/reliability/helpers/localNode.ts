// Local chain nodes for the send tests: find the binary, start it hidden (no console window on Windows),
// wait until its RPC answers, stop it and remove its data. A missing binary means "skip", never "fail".
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

// taken before any test stubs the global fetch: node control calls must always reach the node itself
const realFetch = globalThis.fetch
const home = homedir()
export const SEARCH = {
  solana: [join(home, '.local/share/solana/install/active_release/bin'), join(home, '.cargo/bin'), 'C:/solana/bin'],
  foundry: [join(home, '.foundry/bin')],
  bitcoin: ['C:/Program Files/Bitcoin/daemon', 'C:/Program Files (x86)/Bitcoin/daemon', join(home, 'bitcoin/bin'), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin']
}

/** Path from `envVar`, else the first `name` (or name.exe) on PATH or in `dirs`; undefined when there is none. */
export function findBinary(name: string, dirs: string[] = [], envVar?: string): string | undefined {
  const fromEnv = envVar ? process.env[envVar] : undefined
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : undefined
  const names = process.platform === 'win32' ? [name + '.exe', name] : [name]
  for (const d of [...(process.env.PATH || '').split(delimiter), ...dirs]) {
    if (!d) continue
    for (const n of names) {
      const p = join(d, n)
      if (existsSync(p)) return p
    }
  }
  return undefined
}

/** Explains a skip in the test name and once on stderr, so a skipped suite is never mistaken for a pass. */
export function skipNote(binary: string, envVar: string, install: string): string {
  const msg = `SKIPPED: ${binary} not found (PATH, usual install folders or $${envVar}). ${install}`
  process.stderr.write(`[reliability] ${msg}\n`)
  return msg
}

export interface LocalNode {
  proc: ChildProcess
  dataDir: string
  /** last lines the node wrote to stderr/stdout, for error messages */
  output(): string
  stop(): Promise<void>
}

export function tempDir(prefix: string) {
  return mkdtempSync(join(tmpdir(), `qwallet-${prefix}-`))
}

/** Starts `bin` hidden, with its own data folder (removed on stop). */
export function startNode(bin: string, args: string[], dataDir: string): LocalNode {
  const proc = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: false })
  let tail = ''
  const keep = (b: Buffer) => (tail = (tail + b.toString()).slice(-4000))
  proc.stdout?.on('data', keep)
  proc.stderr?.on('data', keep)
  proc.on('error', (e) => keep(Buffer.from(String(e))))
  return {
    proc,
    dataDir,
    output: () => tail,
    async stop() {
      if (proc.exitCode === null && proc.pid) {
        const exited = new Promise((r) => proc.once('exit', r))
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        else proc.kill('SIGTERM')
        await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))])
      }
      // Windows may hold the ledger files a moment longer
      for (let i = 0; i < 10; i++) {
        try {
          rmSync(dataDir, { recursive: true, force: true })
          return
        } catch {
          await new Promise((r) => setTimeout(r, 500))
        }
      }
    }
  }
}

/** Polls `check` until it returns true; throws with `what` and the node output after `ms`. */
export async function waitUntil(check: () => Promise<boolean>, ms: number, what: string, node?: LocalNode) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (node && node.proc.exitCode !== null) throw new Error(`${what}: the node exited (code ${node.proc.exitCode}). Output:\n${node.output()}`)
    if (await check().catch(() => false)) return
    await new Promise((r) => setTimeout(r, 300))
  }
  throw new Error(`${what}: not ready after ${ms} ms${node ? `. Output:\n${node.output()}` : ''}`)
}

/** A TCP port nothing listens on right now. */
export async function freePort(): Promise<number> {
  const { createServer } = await import('node:net')
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port
      s.close(() => resolve(port))
    })
  })
}

/** Plain JSON-RPC POST to a local node (no retries: the tests want to see every failure). */
export async function rawRpc<T = any>(url: string, method: string, params: unknown[] = [], auth?: string): Promise<T> {
  const r = await realFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: 'Basic ' + Buffer.from(auth).toString('base64') } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(30_000)
  })
  const j = (await r.json()) as any
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`)
  return j.result as T
}
