import { ConsoleProvider } from './lib/store'
import { SaasConsole, type View } from './variants/SaasConsole'
import { CarbonConsole } from './variants/CarbonConsole'

const params = new URLSearchParams(location.search)
const variant = (params.get('v') ?? 'a').toLowerCase() === 'b' ? 'b' : 'a'
const KNOWN_VIEWS = ['dashboard', 'browser', 'detail', 'trace'] as const
const rawView = (params.get('view') ?? 'dashboard').toLowerCase()
// An unknown view used to render a blank page; fall back to the dashboard instead.
const view = (KNOWN_VIEWS as readonly string[]).includes(rawView) ? rawView as View : 'dashboard'
// Detail tabs are deep-linkable so each data-reading surface can be reviewed on its own.
const tab = (params.get('tab') ?? 'steps').toLowerCase()

export default function App() {
  return (
    <ConsoleProvider>
      <div id="app-root" className={`variant-${variant} h-full`}>
        {variant === 'b'
          ? <CarbonConsole view={view} tab={tab} />
          : <SaasConsole view={view} tab={tab} />}
      </div>
    </ConsoleProvider>
  )
}
