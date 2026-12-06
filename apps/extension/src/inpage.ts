// Runs in the page (MAIN world). Exposes the wallet to websites the standard ways:
//   EVM: an EIP-1193 provider announced via EIP-6963 (window.ethereum is left to other wallets)
//   Solana: a Wallet Standard wallet (solana:signTransaction, signAndSendTransaction, signMessage)
// It only forwards requests; keys never come here.
;(() => {
  if ((window as any).__qdayWallet) return
  ;(window as any).__qdayWallet = true

  // the wallet mark: the graphite tile with a wallet (Phosphor "Wallet", MIT)
  const ICON =
    'data:image/svg+xml;base64,' +
    btoa(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect x="40" y="40" width="944" height="944" rx="220" fill="#fff" stroke="#0c0c0c" stroke-opacity=".12" stroke-width="8"/><g fill="#0c0c0c"><rect x="441" y="254" width="142" height="142"/><rect x="254" y="441" width="142" height="142"/><rect x="441" y="441" width="142" height="142"/><rect x="628" y="441" width="142" height="142"/><rect x="441" y="628" width="142" height="142"/></g></svg>'
    )
  const NAME = 'QWallet'
  let seq = 0
  const waiting = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>()
  const listeners: Record<string, Set<(d: any) => void>> = {}
  /** once() wrappers and the listener each wraps */
  const onceOf = new Map<(d: any) => void, (d: any) => void>()

  const call = (chain: 'evm' | 'solana', method: string, params?: unknown) =>
    new Promise<any>((resolve, reject) => {
      const id = `${Date.now()}-${++seq}-${Math.random().toString(36).slice(2)}`
      waiting.set(id, { resolve, reject })
      window.postMessage({ target: 'qday-wallet-cs', id, chain, method, params }, location.origin && location.origin !== 'null' ? location.origin : '*')
    })

  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window || e.data?.target !== 'qday-wallet-page') return
    const d = e.data
    if (d.event) return emit(d.event, d.data)
    const w = waiting.get(d.id)
    if (!w) return
    waiting.delete(d.id)
    if (d.ok) w.resolve(d.result)
    // `data`: a failed eth_call's revert data (EIP-1474 code 3), which dApps decode into their own error text
    else w.reject(Object.assign(new Error(d.error || 'Wallet error'), { code: d.code ?? 4001 }, d.data !== undefined ? { data: d.data } : {}))
  })
  const emit = (event: string, data: any) => {
    if (event === 'accountsChanged') void refreshAccounts()
    if (event === 'chainChanged') ((evmChain = data), evmEmit('chainChanged', data))
  }

  /* ---------------- EVM: EIP-1193 + EIP-6963 ---------------- */
  let evmAccounts: string[] = []
  let evmChain: string | null = null
  // In the wallet app's own browser there is no other wallet. Many dApps (PancakeSwap, most mobile sites)
  // only offer a fixed list and connect "MetaMask" through window.ethereum when it says isMetaMask, as
  // Trust and TokenPocket browsers do. The extension never claims that: real MetaMask may sit next to it.
  const inApp = !!(window as any).__qdayInApp
  const evmEmit = (ev: string, data: any) => listeners[ev]?.forEach((l) => {
    try {
      l(data)
    } catch {
      /* listener errors are the site's */
    }
  })
  const provider = {
    isQday: true,
    isMetaMask: inApp,
    // legacy fields some dApps still read
    get selectedAddress() {
      return evmAccounts[0] || null
    },
    get chainId() {
      return evmChain
    },
    isConnected: () => true,
    _metamask: { isUnlocked: async () => true },
    async request({ method, params }: { method: string; params?: unknown[] }) {
      const r = await call('evm', method, params)
      if (method === 'eth_chainId') evmChain = r
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') {
        const changed = JSON.stringify(r) !== JSON.stringify(evmAccounts)
        evmAccounts = r
        if (changed && method === 'eth_requestAccounts') {
          evmEmit('connect', { chainId: await call('evm', 'eth_chainId') })
          evmEmit('accountsChanged', r)
        }
      }
      return r
    },
    on(ev: string, l: (d: any) => void) {
      ;(listeners[ev] ||= new Set()).add(l)
      return provider
    },
    removeListener(ev: string, l: (d: any) => void) {
      listeners[ev]?.delete(l)
      // a listener added with once() is removed by the function the site passed
      for (const [w, orig] of onceOf) if (orig === l && listeners[ev]?.delete(w)) onceOf.delete(w)
      return provider
    },
    // the rest of Node's EventEmitter that dApps call on providers (ethers, web3.js, older wagmi)
    addListener(ev: string, l: (d: any) => void) {
      return provider.on(ev, l)
    },
    off(ev: string, l: (d: any) => void) {
      return provider.removeListener(ev, l)
    },
    once(ev: string, l: (d: any) => void) {
      const w = (d: any) => {
        provider.removeListener(ev, w)
        onceOf.delete(w)
        l(d)
      }
      onceOf.set(w, l)
      return provider.on(ev, w)
    },
    removeAllListeners(ev?: string) {
      if (ev) delete listeners[ev]
      else for (const k of Object.keys(listeners)) delete listeners[k]
      return provider
    },
    listenerCount(ev: string) {
      return listeners[ev]?.size || 0
    },
    enable: () => provider.request({ method: 'eth_requestAccounts' })
  }
  const info = Object.freeze({ uuid: crypto.randomUUID(), name: NAME, icon: ICON, rdns: 'xyz.qdaynft.wallet' })
  // the wallet app's own browser has no other wallet: there the provider is also window.ethereum,
  // which many mobile dApps look for first (the extension leaves window.ethereum to other wallets)
  if ((window as any).__qdayInApp && !(window as any).ethereum) {
    try {
      Object.defineProperty(window, 'ethereum', { value: provider, configurable: false, writable: false })
    } catch {
      /* someone defined it first */
    }
  }
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }))
  window.addEventListener('eip6963:requestProvider', announce)
  announce()

  /* ---------------- Solana: Wallet Standard ---------------- */
  const CHAINS = ['solana:mainnet', 'solana:devnet', 'solana:localnet'] as const
  const FEATURES = ['solana:signAndSendTransaction', 'solana:signTransaction', 'solana:signMessage'] as const
  const b64 = (u: Uint8Array) => {
    let s = ''
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
    return btoa(s)
  }
  const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
  let solAccount: any = null
  const changeListeners = new Set<(p: any) => void>()
  const makeAccount = (address: string, publicKey: string) => Object.freeze({ address, publicKey: unb64(publicKey), chains: CHAINS, features: FEATURES, label: NAME, icon: ICON })
  const solEmit = () => changeListeners.forEach((l) => l({ accounts: wallet.accounts }))

  async function refreshAccounts() {
    if (solAccount) {
      try {
        const r = await call('solana', 'connect', { silent: true })
        if (r.address !== solAccount.address) solAccount = makeAccount(r.address, r.publicKey)
      } catch {
        solAccount = null
      }
      solEmit()
    }
    if (evmAccounts.length) {
      const r = await call('evm', 'eth_accounts').catch(() => [])
      if (JSON.stringify(r) !== JSON.stringify(evmAccounts)) {
        evmAccounts = r
        evmEmit('accountsChanged', r)
      }
    }
  }

  const wallet = {
    version: '1.0.0' as const,
    name: NAME,
    icon: ICON,
    chains: CHAINS,
    get accounts() {
      return solAccount ? [solAccount] : []
    },
    features: {
      'standard:connect': {
        version: '1.0.0',
        async connect(input?: { silent?: boolean }) {
          const r = await call('solana', 'connect', { silent: !!input?.silent })
          solAccount = makeAccount(r.address, r.publicKey)
          solEmit()
          return { accounts: wallet.accounts }
        }
      },
      'standard:disconnect': {
        version: '1.0.0',
        async disconnect() {
          await call('solana', 'disconnect').catch(() => undefined)
          solAccount = null
          solEmit()
        }
      },
      'standard:events': {
        version: '1.0.0',
        on(event: string, listener: (p: any) => void) {
          if (event !== 'change') return () => undefined
          changeListeners.add(listener)
          return () => changeListeners.delete(listener)
        }
      },
      'solana:signAndSendTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        async signAndSendTransaction(...inputs: { transaction: Uint8Array; chain?: string; options?: any }[]) {
          const out = []
          for (const i of inputs) {
            const r = await call('solana', 'signAndSendTransaction', { transaction: b64(i.transaction), chain: i.chain, options: i.options })
            out.push({ signature: bs58decode(r.signature) })
          }
          return out
        }
      },
      'solana:signTransaction': {
        version: '1.0.0',
        supportedTransactionVersions: ['legacy', 0],
        async signTransaction(...inputs: { transaction: Uint8Array; chain?: string }[]) {
          const out = []
          for (const i of inputs) out.push({ signedTransaction: unb64((await call('solana', 'signTransaction', { transaction: b64(i.transaction), chain: i.chain })).signedTransaction) })
          return out
        }
      },
      'solana:signMessage': {
        version: '1.0.0',
        async signMessage(...inputs: { message: Uint8Array }[]) {
          const out = []
          for (const i of inputs) out.push({ signedMessage: i.message, signature: unb64((await call('solana', 'signMessage', { message: b64(i.message) })).signature) })
          return out
        }
      }
    }
  }

  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  function bs58decode(s: string) {
    let n = 0n
    for (const c of s) n = n * 58n + BigInt(A.indexOf(c))
    const bytes: number[] = []
    while (n > 0n) (bytes.unshift(Number(n & 0xffn)), (n >>= 8n))
    for (const c of s) if (c === '1') bytes.unshift(0)
    else break
    return Uint8Array.from(bytes)
  }

  // Wallet Standard registration (no dependency): https://github.com/wallet-standard/wallet-standard
  const register = (api: { register: (w: unknown) => void }) => api.register(wallet)
  class RegisterWalletEvent extends Event {
    readonly #detail: typeof register
    get detail() {
      return this.#detail
    }
    get type() {
      return 'wallet-standard:register-wallet'
    }
    constructor(cb: typeof register) {
      super('wallet-standard:register-wallet', { bubbles: false, cancelable: false, composed: false })
      this.#detail = cb
    }
  }
  try {
    window.dispatchEvent(new RegisterWalletEvent(register))
  } catch {
    /* ignore */
  }
  try {
    window.addEventListener('wallet-standard:app-ready', ((e: CustomEvent) => register(e.detail)) as EventListener)
  } catch {
    /* ignore */
  }
})()
