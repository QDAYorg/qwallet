// Native staking: instruction bytes against the stake program's bincode layout and known vectors, the account
// parser, the state by epochs, and the choice of a default validator.
import { describe, expect, it } from 'vitest'
import {
  STAKE_CONFIG,
  STAKE_PROGRAM,
  SYSVAR_CLOCK,
  SYSVAR_RENT,
  SYSVAR_STAKE_HISTORY,
  VOTE_PROGRAM,
  b58,
  buildStake,
  compileMessage,
  createWithSeed,
  decodeMessage,
  listStakeAccounts,
  mergeValidators,
  parseStakeAccount,
  parseStakewiz,
  pickValidator,
  stakeIx,
  stakeState,
  toHex,
  type Validator
} from '../src/index'

const hex = (b: Uint8Array) => toHex(b)
// synthetic addresses: 32 bytes of one value each, nobody's wallet
const addr = (n: number) => b58.encode(new Uint8Array(32).fill(n))
const OWNER = addr(1)
const VOTE = addr(2)
const STAKE = addr(3)

describe('program and sysvar ids', () => {
  it('decode to the ids in the Solana SDK', () => {
    expect(hex(b58.decode(STAKE_PROGRAM))).toBe('06a1d8179137542a983437bdfe2a7ab2557f535c8a78722b68a49dc000000000')
    expect(hex(b58.decode(SYSVAR_CLOCK))).toBe('06a7d51718c774c928566398691d5eb68b5eb8a39b4b6d5c73555b2100000000')
    expect(hex(b58.decode(SYSVAR_RENT))).toBe('06a7d517192c5c51218cc94c3d4af17f58daee089ba1fd44e3dbd98a00000000')
    expect(hex(b58.decode(SYSVAR_STAKE_HISTORY))).toBe('06a7d517193584d0feed9bb3431d13206be544281b57b8566cc5375ff4000000')
    expect(hex(b58.decode(STAKE_CONFIG))).toBe('06a1d817a502050b680791e6ce6db88e1e5b7150f61fc6790a4eb4d100000000')
    expect(b58.decode(VOTE_PROGRAM).length).toBe(32)
  })
})

describe('createWithSeed', () => {
  it('matches the vector from the Solana SDK tests', () => {
    expect(createWithSeed('11111111111111111111111111111111', 'limber chicken: 4/45', '11111111111111111111111111111111')).toBe('9h1HyLCW5dZnBVap8C5egQ9Z6pHyjsh5MNy83iPqqRuq')
  })
  it('refuses seeds over 32 bytes', () => {
    expect(() => createWithSeed(OWNER, 'x'.repeat(33), STAKE_PROGRAM)).toThrow()
  })
})

describe('stake instructions', () => {
  it('CreateAccountWithSeed: tag 3, base, seed (u64 length + bytes), lamports, space, owner; one signer when base = funder', () => {
    const i = stakeIx.createAccountWithSeed(OWNER, STAKE, OWNER, 'stake:0', 1_002_282_880n, 200, STAKE_PROGRAM)
    expect(i.programId).toBe('11111111111111111111111111111111')
    expect(i.keys).toEqual([
      { pubkey: OWNER, isSigner: true, isWritable: true },
      { pubkey: STAKE, isSigner: false, isWritable: true }
    ])
    expect(hex(i.data)).toBe(
      '03000000' + // CreateAccountWithSeed
        '01'.repeat(32) + // base
        '0700000000000000' + // seed length 7
        hex(new TextEncoder().encode('stake:0')) +
        '809fbd3b00000000' + // 1 002 282 880 lamports = 0x3bbd9f80
        'c800000000000000' + // 200 bytes
        '06a1d8179137542a983437bdfe2a7ab2557f535c8a78722b68a49dc000000000' // owner: Stake program
    )
    const other = stakeIx.createAccountWithSeed(OWNER, STAKE, VOTE, 's', 1n, 200, STAKE_PROGRAM)
    expect(other.keys[2]).toEqual({ pubkey: VOTE, isSigner: true, isWritable: false })
  })

  it('Initialize: tag 0, staker, withdrawer, empty lockup (48 zero bytes); stake account and the rent sysvar', () => {
    const i = stakeIx.initialize(STAKE, OWNER, VOTE)
    expect(i.programId).toBe(STAKE_PROGRAM)
    expect(hex(i.data)).toBe('00000000' + '01'.repeat(32) + '02'.repeat(32) + '00'.repeat(48))
    expect(i.data.length).toBe(116)
    expect(i.keys.map((k) => [k.pubkey, k.isSigner, k.isWritable])).toEqual([
      [STAKE, false, true],
      [SYSVAR_RENT, false, false]
    ])
  })

  it('DelegateStake: tag 2; stake, vote, clock, stake history, config, authority (signer)', () => {
    const i = stakeIx.delegate(STAKE, VOTE, OWNER)
    expect(hex(i.data)).toBe('02000000')
    expect(i.keys.map((k) => [k.pubkey, k.isSigner, k.isWritable])).toEqual([
      [STAKE, false, true],
      [VOTE, false, false],
      [SYSVAR_CLOCK, false, false],
      [SYSVAR_STAKE_HISTORY, false, false],
      [STAKE_CONFIG, false, false],
      [OWNER, true, false]
    ])
  })

  it('Deactivate: tag 5; stake, clock, authority (signer)', () => {
    const i = stakeIx.deactivate(STAKE, OWNER)
    expect(hex(i.data)).toBe('05000000')
    expect(i.keys.map((k) => [k.pubkey, k.isSigner, k.isWritable])).toEqual([
      [STAKE, false, true],
      [SYSVAR_CLOCK, false, false],
      [OWNER, true, false]
    ])
  })

  it('Withdraw: tag 4 + u64 lamports; stake, recipient, clock, stake history, authority (signer)', () => {
    const i = stakeIx.withdraw(STAKE, OWNER, OWNER, 1_000_000_000n)
    expect(hex(i.data)).toBe('04000000' + '00ca9a3b00000000')
    expect(i.keys.map((k) => [k.pubkey, k.isSigner, k.isWritable])).toEqual([
      [STAKE, false, true],
      [OWNER, false, true],
      [SYSVAR_CLOCK, false, false],
      [SYSVAR_STAKE_HISTORY, false, false],
      [OWNER, true, false]
    ])
  })

  it('a stake transaction has the wallet as its only signer', () => {
    const seed = 'stake:0'
    const s = createWithSeed(OWNER, seed, STAKE_PROGRAM)
    const msg = compileMessage(OWNER, [stakeIx.createAccountWithSeed(OWNER, s, OWNER, seed, 5_000_000n, 200, STAKE_PROGRAM), stakeIx.initialize(s, OWNER, OWNER), stakeIx.delegate(s, VOTE, OWNER)], addr(9))
    const m = decodeMessage(msg)
    expect(m.numRequiredSignatures).toBe(1)
    expect(m.accountKeys[0]).toBe(OWNER)
    expect(m.isWritable(m.accountKeys.indexOf(s))).toBe(true)
    expect(m.isWritable(m.accountKeys.indexOf(VOTE))).toBe(false)
  })
})

/** A stake account as the program stores it (200 bytes). */
function stakeData(o: { tag: number; staker?: number; withdrawer?: number; voter?: number; stake?: bigint; act?: bigint; deact?: bigint; lockTs?: bigint; lockEpoch?: bigint; custodian?: number }) {
  const d = new Uint8Array(200)
  const v = new DataView(d.buffer)
  v.setUint32(0, o.tag, true)
  v.setBigUint64(4, 2_282_880n, true)
  d.fill(o.staker ?? 1, 12, 44)
  d.fill(o.withdrawer ?? 1, 44, 76)
  v.setBigInt64(76, o.lockTs ?? 0n, true)
  v.setBigUint64(84, o.lockEpoch ?? 0n, true)
  d.fill(o.custodian ?? 0, 92, 124)
  if (o.tag === 2) {
    d.fill(o.voter ?? 2, 124, 156)
    v.setBigUint64(156, o.stake ?? 0n, true)
    v.setBigUint64(164, o.act ?? 0n, true)
    v.setBigUint64(172, o.deact ?? 0xffffffffffffffffn, true)
    v.setFloat64(180, 0.25, true)
  }
  return d
}

describe('stake accounts', () => {
  const MAX = 0xffffffffffffffffn
  it('state by epochs', () => {
    expect(stakeState(100n, MAX, 100n)).toBe('activating')
    expect(stakeState(99n, MAX, 100n)).toBe('active')
    expect(stakeState(90n, 100n, 100n)).toBe('deactivating')
    expect(stakeState(90n, 99n, 100n)).toBe('inactive')
    expect(stakeState(100n, 100n, 100n)).toBe('inactive') // deactivated in the epoch it was delegated
    expect(stakeState(undefined, undefined, 100n)).toBe('inactive')
  })

  it('parses a delegated account', () => {
    const a = parseStakeAccount(STAKE, 1_002_282_880n, stakeData({ tag: 2, stake: 1_000_000_000n, act: 700n }), 701n)!
    expect(a).toMatchObject({ address: STAKE, staker: OWNER, withdrawer: OWNER, voter: VOTE, stake: 1_000_000_000n, rentReserve: 2_282_880n, state: 'active', activationEpoch: 700n })
    expect(a.lockedUntil).toBeUndefined()
  })

  it('parses an initialized (never delegated) account as inactive, and sees a lockup in force', () => {
    const a = parseStakeAccount(STAKE, 5_000_000n, stakeData({ tag: 1 }), 701n)!
    expect(a.state).toBe('inactive')
    expect(a.voter).toBeUndefined()
    const locked = parseStakeAccount(STAKE, 5_000_000n, stakeData({ tag: 1, custodian: 7, lockEpoch: 900n }), 701n)!
    expect(locked.lockedUntil?.epoch).toBe(900n)
    const expired = parseStakeAccount(STAKE, 5_000_000n, stakeData({ tag: 1, custodian: 7, lockEpoch: 600n, lockTs: 1n }), 701n)!
    expect(expired.lockedUntil).toBeUndefined()
  })

  it('ignores other data', () => {
    expect(parseStakeAccount(STAKE, 1n, new Uint8Array(10), 1n)).toBeNull()
    expect(parseStakeAccount(STAKE, 1n, stakeData({ tag: 0 }), 1n)).toBeNull()
    expect(parseStakeAccount(STAKE, 1n, stakeData({ tag: 3 }), 1n)).toBeNull()
  })
})

describe('validators', () => {
  const v = (n: number, o: Partial<Validator> = {}): Validator => ({ vote: addr(n), node: addr(n + 100), commission: 5, activatedStake: 1_000_000n * 10n ** 9n, delinquent: false, credits: 6_000_000, superminority: false, ...o })

  it('default: no delinquent, no superminority, low commission, good votes; Stakewiz score first when known', () => {
    const list = [
      v(10, { commission: 0, delinquent: true }),
      v(11, { commission: 0, superminority: true, activatedStake: 9_000_000n * 10n ** 9n }),
      v(12, { commission: 2, credits: 3_000_000 }), // votes badly
      v(13, { commission: 4 }),
      v(14, { commission: 3 }),
      v(15, { commission: 100 }),
      v(16, { commission: 0, activatedStake: 1n }) // too small to be solid
    ]
    expect(pickValidator(list)?.vote).toBe(addr(14))
    const scored = mergeValidators(list, new Map([[addr(13), { score: 97, name: 'Test', apy: 0.07 }], [addr(14), { score: 90 }]]), 0.065)
    expect(pickValidator(scored)?.vote).toBe(addr(13))
    expect(scored.find((x) => x.vote === addr(13))?.apy).toBe(0.07)
    expect(scored.find((x) => x.vote === addr(14))?.apy).toBeCloseTo(0.065 * 0.97)
    expect(scored.find((x) => x.vote === addr(10))?.apy).toBeUndefined() // delinquent: no yield promised
    expect(pickValidator([])).toBeUndefined()
  })

  it('reads Stakewiz rows defensively', () => {
    const m = parseStakewiz([
      { vote_identity: addr(20), name: '  Name  ', image: 'https://media.example/x.png', total_apy: 6.8, wiz_score: 95.5, above_halt_line: false },
      { vote_identity: addr(21), name: 'x', image: 'javascript:alert(1)', total_apy: 'NaN', website: 'http://plain' },
      { vote_identity: 'not-a-key' },
      null
    ])
    expect(m.size).toBe(2)
    expect(m.get(addr(20))).toMatchObject({ name: 'Name', image: 'https://media.example/x.png', apy: 0.068, score: 95.5 })
    expect(m.get(addr(21))).toMatchObject({ image: undefined, apy: undefined, website: undefined })
    expect(parseStakewiz({ error: 1 }).size).toBe(0)
  })
})

describe('buildStake against a fake node', () => {
  it('creates stake:0 from the wallet, funds amount + rent, delegates; refuses below the minimum and non-vote accounts', async () => {
    const calls: string[] = []
    const rpc = async (method: string, params: any[] = []): Promise<any> => {
      calls.push(method)
      switch (method) {
        case 'getMinimumBalanceForRentExemption':
          return 2_282_880
        case 'getStakeMinimumDelegation':
          return { value: 1_000_000 }
        case 'getBalance':
          return { value: 5_000_000_000 }
        case 'getAccountInfo':
          return { value: params[0] === VOTE ? { owner: VOTE_PROGRAM, lamports: 1, data: ['', 'base64'] } : { owner: '11111111111111111111111111111111', lamports: 1, data: ['', 'base64'] } }
        case 'getMultipleAccounts':
          return { value: params[0].map(() => null) }
        case 'getLatestBlockhash':
          return { value: { blockhash: addr(9), lastValidBlockHeight: 1000 } }
        case 'simulateTransaction':
          return { value: { err: null, unitsConsumed: 9000, logs: [] } }
      }
      throw new Error('unexpected ' + method)
    }
    const r = await buildStake(rpc as any, { owner: OWNER, vote: VOTE, amount: 1_000_000_000n, priority: false })
    expect(r.stakeAccount).toBe(createWithSeed(OWNER, 'stake:0', STAKE_PROGRAM))
    expect(r.lamports).toBe(1_002_282_880n)
    const m = decodeMessage(r.message)
    expect(m.numRequiredSignatures).toBe(1)
    const progs = m.instructions.map((i) => i.programId)
    expect(progs).toEqual(['ComputeBudget111111111111111111111111111111', '11111111111111111111111111111111', STAKE_PROGRAM, STAKE_PROGRAM])
    expect(hex(m.instructions[3].data)).toBe('02000000')
    await expect(buildStake(rpc as any, { owner: OWNER, vote: VOTE, amount: 999n, priority: false })).rejects.toThrow(/staking minimum/)
    await expect(buildStake(rpc as any, { owner: OWNER, vote: addr(5), amount: 1_000_000_000n, priority: false })).rejects.toThrow(/Not a validator/)
    await expect(buildStake(rpc as any, { owner: OWNER, vote: VOTE, amount: 4_999_000_000n, priority: false })).rejects.toThrow(/Not enough SOL/)
  })
})

describe('listStakeAccounts', () => {
  const account = (data: Uint8Array) => ({ owner: STAKE_PROGRAM, lamports: 1_002_282_880, data: [Buffer.from(data).toString('base64'), 'base64'] })
  it('uses getProgramAccounts with a memcmp on the withdrawer, and keeps only this owner', async () => {
    let filters: any
    const rpc = async (method: string, params: any[] = []): Promise<any> => {
      if (method === 'getEpochInfo') return { epoch: 701 }
      if (method === 'getProgramAccounts') {
        filters = params[1].filters
        return [
          { pubkey: STAKE, account: account(stakeData({ tag: 2, stake: 1_000_000_000n, act: 700n })) },
          { pubkey: addr(4), account: account(stakeData({ tag: 2, withdrawer: 8 })) } // a node that ignored the filter
        ]
      }
      throw new Error(method)
    }
    const r = await listStakeAccounts(rpc as any, OWNER)
    expect(filters).toEqual([{ dataSize: 200 }, { memcmp: { offset: 44, bytes: OWNER } }])
    expect(r.partial).toBe(false)
    expect(r.accounts.map((a) => [a.address, a.state])).toEqual([[STAKE, 'active']])
  })
  it('falls back to the stake:N addresses when the node refuses indexed requests', async () => {
    const mine = createWithSeed(OWNER, 'stake:3', STAKE_PROGRAM)
    const rpc = async (method: string, params: any[] = []): Promise<any> => {
      if (method === 'getEpochInfo') return { epoch: 701 }
      if (method === 'getProgramAccounts') throw new Error('Indexed requests require a personal token')
      if (method === 'getMultipleAccounts') return { value: params[0].map((a: string) => (a === mine ? account(stakeData({ tag: 2, stake: 5n, act: 650n, deact: 700n })) : null)) }
      throw new Error(method)
    }
    const r = await listStakeAccounts(rpc as any, OWNER)
    expect(r.partial).toBe(true)
    expect(r.accounts.map((a) => [a.address, a.state])).toEqual([[mine, 'inactive']])
  })
})
