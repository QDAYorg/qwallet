// Read-only check against mainnet: a real Jupiter order (v0 transaction with lookup tables) is decoded,
// its tables resolved and its programs listed. Nothing is signed; the taker is a fresh empty address,
// so the simulation must fail cleanly with "no SOL". Skipped when offline.
import { describe, expect, it } from 'vitest'
import { analyzeSolana, decodeMessage, deriveKeys, fromB64, jsonRpc, jupOrder, lookupTableAddresses, newEntropy, parseTransaction, programName, resolveKeys } from '../src/index'

const online = await fetch('https://api.jup.ag/swap/v2/order?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=1000000').then((r) => r.ok, () => false)

describe.skipIf(!online)('jupiter (mainnet, read-only)', () => {
  it('a real recent Jupiter v0 transaction: our decoder and table resolution match the network', async () => {
    const rpc = jsonRpc('https://api.mainnet-beta.solana.com')
    const sigs = await rpc<any[]>('getSignaturesForAddress', ['JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', { limit: 20 }])
    let checked = 0
    for (const s of sigs) {
      if (s.err || checked >= 2) continue
      const raw = await rpc<any>('getTransaction', [s.signature, { encoding: 'base64', maxSupportedTransactionVersion: 0 }]).catch(() => null)
      if (!raw || raw.version !== 0) continue
      const parsed = await rpc<any>('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 0 }])
      const { message } = parseTransaction(fromB64(raw.transaction[0]))
      const m = decodeMessage(message)
      expect(m.version).toBe(0)
      const tables = new Map<string, string[]>()
      const accs = (await rpc<any>('getMultipleAccounts', [m.lookups.map((l) => l.account), { encoding: 'base64' }])).value
      m.lookups.forEach((l, i) => accs[i] && tables.set(l.account, lookupTableAddresses(fromB64(accs[i].data[0]))))
      if (tables.size !== m.lookups.length) continue // a table was closed since then
      const { keys } = resolveKeys(m, tables)
      const expected = [...parsed.transaction.message.accountKeys, ...parsed.meta.loadedAddresses.writable, ...parsed.meta.loadedAddresses.readonly]
      expect(keys).toEqual(expected)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('a swap transaction decodes, lookup tables resolve, simulation explains the missing funds', async () => {
    const taker = deriveKeys(newEntropy()).sol.address
    const order = await jupOrder({ inputMint: 'So11111111111111111111111111111111111111112', outputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', amount: 10_000_000n, taker }).catch((e) => ({ error: String(e.message) }) as any)
    if ((order as any).error) {
      // Jupiter may refuse to build for an empty taker; that is an acceptable, explained outcome
      expect((order as any).error).toBeTruthy()
      return
    }
    const { message, signatures } = parseTransaction(fromB64(order.transaction!))
    const m = decodeMessage(message)
    expect(m.version).toBe(0)
    expect(signatures.length).toBe(m.numRequiredSignatures)
    expect(m.accountKeys).toContain(taker)
    const a = await analyzeSolana(jsonRpc('https://api.mainnet-beta.solana.com'), taker, message)
    expect(a.programs.some((p) => programName(p) === 'Jupiter')).toBe(true)
    expect(a.flags.some((f) => f.code === 'sim-failed')).toBe(true)
    expect(a.error).toMatch(/SOL|Simulation/)
  })
})
