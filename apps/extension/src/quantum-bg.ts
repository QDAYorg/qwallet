// The Quantum tab's requests (Robinhood Chain Testnet only): the post-quantum account of the active phrase wallet.
// The work is in @qwallet/core pq/testnet.ts; here the keys are taken for one request and wiped after it.
import { pq, wipe, type Keys } from '@qwallet/core'

export interface QuantumDeps {
  needKeys: () => Promise<Keys>
  /** quantum keys of the active wallet; refuses a wallet that is not on the phrase */
  quantumKeys: () => Promise<pq.QuantumKeys>
}

export interface QLog {
  t: number
  kind: 'publish' | 'fund' | 'create' | 'send'
  tx: string
  amount?: string
  to?: string
}

const logKey = (account: string) => `quantum:log:${account.toLowerCase()}`
async function addLog(account: string, e: QLog) {
  const k = logKey(account)
  const cur = ((await chrome.storage.local.get(k))[k] as QLog[] | undefined) || []
  await chrome.storage.local.set({ [k]: [e, ...cur].slice(0, 30) })
}

export function quantumRouter(d: QuantumDeps) {
  // one setup or send at a time: a second press while the first runs gets a clear refusal
  let busy = false
  const once = async <T>(f: () => Promise<T>): Promise<T> => {
    if (busy) throw new Error('Still working on the last step')
    busy = true
    try {
      return await f()
    } finally {
      busy = false
    }
  }
  const withKeys = async <T>(f: (q: pq.QuantumKeys, eoa: Uint8Array, regular: `0x${string}`) => Promise<T>): Promise<T> => {
    const q = await d.quantumKeys()
    const k = await d.needKeys()
    const eoa = Uint8Array.from(k.evm.key)
    try {
      return await f(q, eoa, k.evm.address)
    } finally {
      pq.wipeQuantumKeys(q)
      wipe(eoa)
    }
  }
  return async (m: { type: string; [k: string]: any }): Promise<unknown> => {
    switch (m.type) {
      case 'quantum:state':
        return withKeys(async (q, _e, regular) => {
          const o = await pq.qtestOverview(q, regular)
          const k = logKey(o.account)
          const log = ((await chrome.storage.local.get(k))[k] as QLog[] | undefined) || []
          return { ...o, log, explorer: pq.QTEST.explorer, faucet: pq.QTEST.faucet }
        })
      case 'quantum:publish':
        return once(() => withKeys(async (q, eoa) => {
          const tx = await pq.qtestPublish(q, eoa)
          if (tx) await addLog(pq.qtestAccount(q).address, { t: Date.now(), kind: 'publish', tx })
          return tx
        }))
      case 'quantum:fund':
        return once(() => withKeys(async (q, eoa) => {
          const tx = await pq.qtestFund(q, eoa)
          if (tx) await addLog(pq.qtestAccount(q).address, { t: Date.now(), kind: 'fund', tx, amount: '0.002' })
          return tx
        }))
      case 'quantum:activate':
        return once(() => withKeys(async (q) => {
          const r = await pq.qtestActivate(q)
          await addLog(pq.qtestAccount(q).address, { t: Date.now(), kind: 'create', tx: r.txHash })
          return { tx: r.txHash, cost: r.cost.toString() }
        }))
      case 'quantum:send':
        return once(() => withKeys(async (q) => {
          const r = await pq.qtestSend(q, String(m.to), String(m.amount))
          await addLog(pq.qtestAccount(q).address, { t: Date.now(), kind: 'send', tx: r.txHash, amount: String(m.amount), to: String(m.to) })
          return { tx: r.txHash, cost: r.cost.toString() }
        }))
    }
    return undefined
  }
}
