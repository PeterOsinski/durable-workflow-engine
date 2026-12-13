import { ConsoleProvider } from './lib/store'
import { SaasConsole, type View } from './variants/SaasConsole'
import { CarbonConsole } from './variants/CarbonConsole'
import { CommandConsole } from './variants/CommandConsole'

const params = new URLSearchParams(location.search)
const variant = (params.get('v') ?? 'a').toLowerCase()
const view = (params.get('view') ?? 'dashboard').toLowerCase() as View

export default function App() {
  const cls = variant === 'b' ? 'variant-b' : variant === 'c' ? 'variant-c' : 'variant-a'
  return (
    <ConsoleProvider>
      <div id="app-root" className={`${cls} h-full`}>
        {variant === 'b'
          ? <CarbonConsole view={view} />
          : variant === 'c'
            ? <CommandConsole view={view} />
            : <SaasConsole view={view} />}
      </div>
    </ConsoleProvider>
  )
}
