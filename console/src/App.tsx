import { ConsoleProvider } from './lib/store'
import { CarbonConsole } from './variants/CarbonConsole'
import { LoginScreen } from './components/LoginScreen'
import { useConsole } from './lib/store'
import { VIEWS, type View } from './lib/view'

const params = new URLSearchParams(location.search)
const rawView = (params.get('view') ?? 'dashboard').toLowerCase()
// Unknown views fall back rather than rendering an empty page.
const view: View = (VIEWS as readonly string[]).includes(rawView) ? (rawView as View) : 'dashboard'
// Detail tabs are deep-linkable so each data-reading surface can be reviewed alone.
const tab = (params.get('tab') ?? 'steps').toLowerCase()
const id = params.get('id') ?? undefined
const stepView = (params.get('stepview') ?? 'table').toLowerCase() === 'per-step' ? 'per-step' : 'table'

function Gate({ children }: { children: React.ReactNode }) {
  const c = useConsole()
  // Only gates the UI: the same password is enforced by the API on every route,
  // so guessing past this screen gets nothing.
  if (c.authRequired && !c.authed) return <LoginScreen />
  return <>{children}</>
}

export default function App() {
  return (
    <ConsoleProvider initialId={id}>
      <div id="app-root" className="variant-b h-full">
        <Gate>
          <CarbonConsole view={view} tab={tab} stepView={stepView} />
        </Gate>
      </div>
    </ConsoleProvider>
  )
}
