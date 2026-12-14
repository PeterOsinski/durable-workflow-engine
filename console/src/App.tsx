import { ConsoleProvider } from './lib/store'
import { CarbonConsole } from './variants/CarbonConsole'
import { VIEWS, type View } from './lib/view'

const params = new URLSearchParams(location.search)
const rawView = (params.get('view') ?? 'dashboard').toLowerCase()
// Unknown views fall back rather than rendering an empty page.
const view: View = (VIEWS as readonly string[]).includes(rawView) ? (rawView as View) : 'dashboard'
// Detail tabs are deep-linkable so each data-reading surface can be reviewed alone.
const tab = (params.get('tab') ?? 'steps').toLowerCase()
const id = params.get('id') ?? undefined
const stepView = (params.get('stepview') ?? 'table').toLowerCase() === 'per-step' ? 'per-step' : 'table'

export default function App() {
  return (
    <ConsoleProvider initialId={id}>
      <div id="app-root" className="variant-b h-full">
        <CarbonConsole view={view} tab={tab} stepView={stepView} />
      </div>
    </ConsoleProvider>
  )
}
