// The same app runs as the toolbar popup (popup.html), as Chrome's side panel (panel.html) and as approval
// windows (popup.html#/approve/<id>).
export const PANEL = location.pathname.endsWith('/panel.html')

/** The side panel listens for website requests of its browser window: they open here instead of a new window.
 *  The port is reconnected when the background restarts. */
export function connectPanel() {
  if (!PANEL) return
  const link = (windowId: number) => {
    const port = chrome.runtime.connect({ name: 'panel:' + windowId })
    port.onMessage.addListener((m: any) => {
      if (m?.type === 'approve' && typeof m.id === 'string') location.hash = '#/approve/' + m.id
    })
    port.onDisconnect.addListener(() => setTimeout(() => link(windowId), 500))
  }
  void chrome.windows.getCurrent().then((w) => w.id !== undefined && link(w.id))
}

/** After a decision on a website request: the approval window closes; in the side panel the wallet comes back. */
export const leaveApproval = () => (PANEL ? void (location.hash = '') : window.close())
