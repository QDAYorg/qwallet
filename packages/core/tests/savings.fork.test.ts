// "Savings" on Aave end to end on a local fork (never a real network): deposit with the exact approval, a part
// back, "All" back, the native coin in and back with the unwrap. Each step is planned and simulated by the wallet's
// own code, then signed with a throwaway key and mined by the fork.
// Run: anvil --fork-url <an RPC of the chain> --port 8547, then SAVINGS_FORK=http://127.0.0.1:8547 vitest run savings.fork
// (Ethereum and Base were run this way on 01.12.2026).
import { describe, expect, it } from 'vitest'
import { encodeAbiParameters, erc20Abi, keccak256, pad, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { fromHex } from '../src/bytes'
import { client, signAndSendEvm, waitEvm } from '../src/evm/ops'
import { aavePlan, approveTx } from '../src/savings/aave'
import { aaveMarket, savingsCoin, type SavingsRequest } from '../src/savings/catalog'

const URL = process.env.SAVINGS_FORK
const chainId = URL ? await fetch(URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) }).then((r) => r.json()).then((j) => Number(j.result), () => 0) : 0
/** balanceOf mapping slots: Circle's FiatToken (USDC) 9, Tether's USDT 2 */
const SLOT: Record<string, bigint> = { USDC: 9n, USDT: 2n }

describe.skipIf(!chainId || !aaveMarket(chainId))('Aave savings on a fork', () => {
  const c = () => client(chainId, [URL!])
  const pk = generatePrivateKey()
  const me = privateKeyToAccount(pk).address
  const key = fromHex(pk.slice(2))
  const give = async (symbol: string, amount: bigint) => {
    const coin = savingsCoin(`evm:${chainId}:${symbol}`)!
    const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [me, SLOT[symbol]]))
    await c().request({ method: 'anvil_setStorageAt' as any, params: [coin.asset, slot, pad(toHex(amount))] as any })
  }
  const bal = (token: string) => c().readContract({ address: token as `0x${string}`, abi: erc20Abi, functionName: 'balanceOf', args: [me] })
  /** runs a request and every step after it; returns the titles of the steps */
  const run = async (req: SavingsRequest) => {
    const steps: string[] = []
    for (let r: SavingsRequest | undefined = req; r; ) {
      const p = await aavePlan(r, savingsCoin(r.coin)!, me)
      expect(p.flags.filter((f) => f.level === 'block')).toEqual([])
      if (p.sign?.family !== 'evm') throw new Error('blocked')
      expect(await waitEvm(chainId, await signAndSendEvm(key, p.sign.tx, p.sign.analysis))).toBe('confirmed')
      steps.push(p.title)
      r = p.next
    }
    return steps
  }

  it('a stablecoin: in with an exact approval, a part back, everything back', async () => {
    c()
    await c().request({ method: 'anvil_setBalance' as any, params: [me, toHex(10n ** 19n)] as any })
    const usdc = savingsCoin(`evm:${chainId}:USDC`)!
    const one = 10n ** BigInt(usdc.decimals)
    await give('USDC', 250n * one)
    expect(await run({ op: 'deposit', coin: usdc.key, venue: 'aave', amount: '100' })).toEqual(['Approval for Aave', 'To savings'])
    expect(await c().readContract({ address: usdc.asset as `0x${string}`, abi: erc20Abi, functionName: 'allowance', args: [me, aaveMarket(chainId)!.pool] })).toBe(0n)
    expect(await bal(usdc.asset)).toBe(150n * one)
    await run({ op: 'withdraw', coin: usdc.key, venue: 'aave', amount: '30.5' })
    expect(await bal(usdc.asset)).toBe(180n * one + one / 2n)
    await run({ op: 'withdraw', coin: usdc.key, venue: 'aave', amount: 'max' })
    // everything is back, less Aave's rounding of a unit or two
    expect(await bal(usdc.asset)).toBeGreaterThanOrEqual(250n * one - 3n)
  })

  it('the native coin: in through the gateway, back with the unwrap', async () => {
    const m = aaveMarket(chainId)!
    const before = await c().getBalance({ address: me })
    expect(await run({ op: 'deposit', coin: `evm:${chainId}:native`, venue: 'aave', amount: '1.25' })).toEqual(['To savings'])
    expect(await run({ op: 'withdraw', coin: `evm:${chainId}:native`, venue: 'aave', amount: 'max' })).toEqual(['Withdraw from savings', `${m.wrapped.symbol} to ${m.native}`])
    const lost = before - (await c().getBalance({ address: me }))
    expect(lost).toBeLessThan(10n ** 16n) // gas only
    expect(await bal(m.wrapped.address)).toBeLessThan(10n)
  })

  it.skipIf(chainId !== 1)('USDT on Ethereum: an older allowance is reset to zero first', async () => {
    const usdt = savingsCoin('evm:1:USDT')!
    await give('USDT', 50n * 10n ** 6n)
    const old = approveTx(aaveMarket(1)!, me, aaveMarket(1)!.stables.find((t) => t.symbol === 'USDT')!, 10n ** 6n)
    const { analyzeEvm } = await import('../src/evm/ops')
    await waitEvm(1, await signAndSendEvm(key, old, await analyzeEvm(old)))
    expect(await run({ op: 'deposit', coin: usdt.key, venue: 'aave', amount: '5' })).toEqual(['Reset approval', 'Approval for Aave', 'To savings'])
  })
})
