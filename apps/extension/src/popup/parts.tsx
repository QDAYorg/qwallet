// Small layout pieces for the wallet list additions and the staking screen (the same look as App.tsx).
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { I } from './ui'
import './wallets.css'

export const errText = (e: unknown) => String((e as Error)?.message || e)
export const short = (a?: string) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '')
const trimUi = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/\.$/, '') : ui)
/** Amount for a list: 4 decimals from 1 up, up to 6 below. */
export const amt = (x: string) => (Number(x) >= 1 ? trimUi(Number(x).toFixed(4)) : trimUi(x))

/** A full page (header with back, scrolling body, buttons at the bottom). `over` lays it over the current screen. */
export function Page({ title, back, children, footer, over }: { title: string; back?: () => void; children: ReactNode; footer?: ReactNode; over?: boolean }) {
  // a page over the current one is drawn at the top of the document, out of any menu that opened it
  const page = (
    <div className={`app${over ? ' over' : ''}`}>
      <div className="bar">
        {back && (
          <button className="ib" onClick={back} aria-label="Back">
            {I.back()}
          </button>
        )}
        <div className="title">{title}</div>
      </div>
      <div className="scroll">{children}</div>
      {footer && <div style={{ padding: '0 16px 16px', display: 'grid', gap: 10 }}>{footer}</div>}
    </div>
  )
  return over ? createPortal(page, document.getElementById('root') || document.body) : page
}

export const Note = ({ level = 'info', children }: { level?: string; children: ReactNode }) => (
  <div className={`note ${level === 'block' || level === 'err' ? 'block' : level}`}>
    {level === 'ok' ? I.check(16) : level === 'info' ? I.shield(16) : I.alert(16)}
    <div>{children}</div>
  </div>
)

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const t = document.createElement('textarea')
    t.value = text
    document.body.append(t)
    t.select()
    document.execCommand('copy')
    t.remove()
  }
}
