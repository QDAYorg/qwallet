import './polyfills'
import { registerRootComponent } from 'expo'
import App from './App'
import { installCrashHandler } from './src/crash'

// error reports go out only when the «Send error reports» switch in Settings, About is on
installCrashHandler()
registerRootComponent(App)
