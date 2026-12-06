// Explorer links open in the app's browser: only https pages get there, and only through the opener the home screen
// set. Nothing else happens on the way (no site is connected): the opener receives the address and that is all.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inAppUrl, openInApp, setLinkOpener } from '../src/links'

const TX = 'ab'.repeat(32)

describe('explorer links', () => {
  let stop: (() => void) | null = null
  afterEach(() => (stop?.(), (stop = null)))

  it('takes the https pages the wallet links to', () => {
    for (const u of [
      `https://solscan.io/tx/${TX}?cluster=devnet`,
      `https://explorer.solana.com/address/example?cluster=devnet`,
      `https://etherscan.io/tx/0x${TX}`,
      `https://nile.tronscan.org/#/transaction/${TX}`,
      `https://testnet.tonviewer.com/transaction/${TX}`,
      `https://mempool.space/testnet4/tx/${TX}`,
      `https://blockchair.com/zcash/transaction/${TX}`,
      'https://explorer.example:8443/tx/1'
    ])
      expect(inAppUrl(u)).toBe(u)
    expect(inAppUrl(`  https://etherscan.io/tx/0x${TX}\n`)).toBe(`https://etherscan.io/tx/0x${TX}`)
  })

  it('refuses everything that is not a plain https page', () => {
    for (const u of [
      `http://etherscan.io/tx/0x${TX}`,
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'intent://scan/#Intent;scheme=zxing;end',
      'file:///sdcard/x.html',
      'mailto:someone@example.com',
      'tel:+10000000000',
      'about:blank',
      'https://',
      'https:///tx/1',
      'https:\\\\evil.example/tx/1',
      'https://etherscan.io@evil.example/tx/1',
      'https://user:pass@evil.example/',
      'https://ether scan.io/tx/1',
      'https://etherscan.io/tx/1\n2',
      '',
      undefined,
      null,
      42
    ])
      expect(inAppUrl(u)).toBeNull()
  })

  it('hands an https page to the opener and nothing else', () => {
    const opened = vi.fn()
    stop = setLinkOpener(opened)
    expect(openInApp(`https://solscan.io/tx/${TX}`)).toBe(true)
    expect(opened).toHaveBeenCalledWith(`https://solscan.io/tx/${TX}`)
    expect(openInApp(`http://solscan.io/tx/${TX}`)).toBe(false)
    expect(openInApp('javascript:alert(1)')).toBe(false)
    expect(openInApp(undefined)).toBe(false)
    expect(opened).toHaveBeenCalledTimes(1)
  })

  it('opens nothing without a home screen, and an old opener cannot remove a newer one', () => {
    expect(openInApp(`https://solscan.io/tx/${TX}`)).toBe(false)
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = setLinkOpener(first)
    stop = setLinkOpener(second)
    stopFirst()
    expect(openInApp(`https://solscan.io/tx/${TX}`)).toBe(true)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    stop()
    stop = null
    expect(openInApp(`https://solscan.io/tx/${TX}`)).toBe(false)
  })
})
