// Content script (isolated world): relays requests from the page's provider to the background and
// events back. It holds nothing secret and cannot do anything the page itself could not ask for.
const ORIGIN = location.origin && location.origin !== 'null' ? location.origin : '*'

window.addEventListener('message', (e: MessageEvent) => {
  if (e.source !== window || e.data?.target !== 'qday-wallet-cs') return
  const { id, chain, method, params } = e.data
  if (typeof id !== 'string' || typeof method !== 'string') return
  chrome.runtime
    .sendMessage({ type: 'dapp', chain, method, params })
    .then((r) => window.postMessage({ target: 'qday-wallet-page', id, ok: !!r?.ok, result: r?.result, error: r?.error, code: r?.code, data: r?.data }, ORIGIN))
    .catch((err) => window.postMessage({ target: 'qday-wallet-page', id, ok: false, error: String(err?.message || err), code: 4900 }, ORIGIN))
})

chrome.runtime.onMessage.addListener((m) => {
  if (m?.type === 'qday-event') window.postMessage({ target: 'qday-wallet-page', event: m.event, data: m.data }, ORIGIN)
})
