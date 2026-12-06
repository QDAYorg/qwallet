// Settings → About → «Send error reports» (off by default), as a row of that group.
import { Bug } from 'lucide-react'
import { useEffect, useState } from 'react'
import { crashReportsAvailable, crashReportsOn, setCrashReports } from '../crash-setting'

export function CrashToggle() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => void crashReportsOn().then(setOn, () => setOn(false)), [])
  if (!crashReportsAvailable || on === null) return null
  const flip = () => {
    setOn(!on)
    void setCrashReports(!on)
  }
  return (
    <div className="opt">
      <Bug size={18} strokeWidth={1.75} aria-hidden="true" />
      <div className="grow">
        <div className="t">Send error reports</div>
        <div className="dim">Error text, version and system. No addresses, amounts or keys</div>
      </div>
      <button className={`switch${on ? ' on' : ''}`} aria-label="Send error reports" onClick={flip} />
    </div>
  )
}
