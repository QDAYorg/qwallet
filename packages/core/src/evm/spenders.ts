// Names of well-known contracts that spend tokens on the owner's behalf: the approvals manager lists them by name,
// and an approval or a permit for one of them names it next to the address ("Uniswap Permit2 (0x0000…8BA3)").
// Its own module, without imports: ops.ts (the approval checks) and approvals.ts both use it.

/** Well-known spenders, the same address on every chain where it exists (lowercase). */
const KNOWN: Record<string, string> = {
  '0x000000000022d473030f116ddee9f6b43ac78ba3': 'Uniswap Permit2',
  '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad': 'Uniswap Universal Router',
  '0xef1c6e67703c7bd7107eed8303fbe6ec2554bf6b': 'Uniswap Universal Router (old)',
  '0x66a9893cc07d91d95644aedd05d03f95e1dba8af': 'Uniswap Universal Router v4',
  '0xe592427a0aece92de3edee1f18e0157c05861564': 'Uniswap V3 Router',
  '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45': 'Uniswap V3 Router 2',
  '0x1111111254eeb25477b68fb85ed929f73a960582': '1inch v5',
  '0x111111125421ca6dc452d289314280a0f8842a65': '1inch v6',
  '0x1111111254fb6c44bac0bed2854e76f90643097d': '1inch v4',
  '0xdef1c0ded9bec7f1a1670819833240f027b25eff': '0x Exchange Proxy',
  '0x00000000000000adc04c56bf30ac9d3c0aaf14dc': 'OpenSea Seaport 1.5',
  '0x0000000000000068f116a894984e2db1123eb395': 'OpenSea Seaport 1.6',
  '0x1e0049783f008a0085193e00003d00cd54003c71': 'OpenSea Conduit',
  '0xba12222222228d8ba445958a75a0704d566bf2c8': 'Balancer Vault',
  '0xc92e8bdf79f0507f65a392b0ab4667716bfe0110': 'CoW Swap',
  '0xdef171fe48cf0115b1d80b88dc8eab59176fee57': 'ParaSwap v5',
  '0x216b4b4ba9f3e719726886d34a177484278bfcae': 'ParaSwap v5 (proxy)',
  '0x6a000f20005980200259b80c5102003040001068': 'ParaSwap v6.2',
  '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae': 'LI.FI',
  '0x6131b5fae19ea4f9d964eac0408e4408b66337b5': 'KyberSwap',
  '0x00000000000111abe46ff893f3b2fdf1f759a8a8': 'Blur',
  '0x794a61358d6845594f94dc1db02a252b5b4814ad': 'Aave V3'
}
const KNOWN_ON: Record<number, Record<string, string>> = {
  1: { '0x7a250d5630b4cf539739df2c5dacb4c659f2488d': 'Uniswap V2 Router', '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2': 'Aave V3', '0xcf5540fffcdc3d510b18bfca6d2b9987b0772559': 'Odos', '0x5c7bcd6e7de5423a257d81b442095a1a6ced35c5': 'Across' },
  8453: { '0xa238dd80c259a72e81d7e4664a9801593f98d1c5': 'Aave V3' },
  56: { '0x10ed43c718714eb63d5aa57b78b54704e256024e': 'PancakeSwap V2', '0x13f4ea83d0bd40e75c8222255bc855a974568dd4': 'PancakeSwap Smart Router' }
}
/** A protocol name for a spender when it is one of the well-known contracts. */
export function spenderLabel(chainId: number, spender: string): string | undefined {
  const a = spender.toLowerCase()
  return KNOWN_ON[chainId]?.[a] || KNOWN[a]
}
/** Every well-known spender on a chain (lowercase). */
export const knownSpenders = (chainId: number) => [...new Set([...Object.keys(KNOWN), ...Object.keys(KNOWN_ON[chainId] || {})])] as `0x${string}`[]
