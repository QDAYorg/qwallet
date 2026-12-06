import { createRoot } from 'react-dom/client'
import { App } from './App'
import { PANEL, connectPanel } from './mode'
import { installCrashReports } from './crash-hook'
import './styles.css'

// interface scale (Settings → Scale): the last value is applied before the first paint
try {
  const z = Number(localStorage.getItem('uiScale') || 1)
  if (z >= 1 && z <= 1.5) document.documentElement.style.setProperty('--ui-scale', String(z))
} catch {
  /* storage may be unavailable */
}

if (PANEL) document.body.classList.add('panel')
connectPanel()
installCrashReports(PANEL ? 'panel' : 'popup')

createRoot(document.getElementById('root')!).render(<App />)
