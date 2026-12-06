// Fast socket data of the «Perps» window (trades, the order book, marks of the open positions) kept outside React
// state: a feed holds the last value and only the small parts that show it re-render, at most every `ms`.
import { useEffect, useRef, useState } from 'react'

export class Feed<T> {
  private subs = new Set<() => void>()
  constructor(private v: T) {}
  get = () => this.v
  set = (v: T) => {
    this.v = v
    this.subs.forEach((f) => f())
  }
  sub = (f: () => void) => (this.subs.add(f), () => void this.subs.delete(f))
}

/** The feed's value, re-read at most every `ms` (the last change always shows). */
export function useFeed<T>(feed: Feed<T>, ms = 250): T {
  const [v, setV] = useState(feed.get())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const at = useRef(0)
  useEffect(() => {
    setV(feed.get())
    const off = feed.sub(() => {
      if (timer.current) return
      const wait = Math.max(0, at.current + ms - Date.now())
      timer.current = setTimeout(() => {
        timer.current = null
        at.current = Date.now()
        setV(feed.get())
      }, wait)
    })
    return () => {
      off()
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }
  }, [feed, ms])
  return v
}

/** A value that changes once a second (countdowns). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}
