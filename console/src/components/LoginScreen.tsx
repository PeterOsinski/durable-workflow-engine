import { useState } from 'react'
import { Theme, TextInput, Button, Tile } from '@carbon/react'
import { useConsole } from '../lib/store'

/**
 * Password gate. The password is checked by the API server (CONSOLE_PASSWORD),
 * not here — this screen only collects it and stores the returned token.
 */
export function LoginScreen() {
  const c = useConsole()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)

  return (
    <div
      className="variant-b flex min-h-screen items-center justify-center"
      style={{ background: 'var(--c-bg)' }}
    >
      <Theme theme="g10">
        <Tile style={{ width: 380, padding: 32 }}>
          <div className="text-[13px] font-semibold" style={{ letterSpacing: 0.16 }}>
            durable-workflow-engine
          </div>
          <div className="text-[11px] uppercase tracking-[0.08em]" style={{ color: 'var(--c-muted)' }}>
            console
          </div>
          <p className="mt-5 text-[13px]" style={{ color: 'var(--c-muted)' }}>
            Sign in to the read-only workflow console.
          </p>

          <form
            className="mt-5"
            onSubmit={async e => {
              e.preventDefault()
              if (!password || busy) return
              setBusy(true)
              await c.login(password)
              setBusy(false)
            }}
          >
            <TextInput
              id="console-password"
              type="password"
              labelText="Password"
              value={password}
              autoFocus
              autoComplete="current-password"
              invalid={Boolean(c.authError)}
              invalidText={c.authError}
              onChange={e => setPassword(e.target.value)}
            />
            <div className="mt-5">
              <Button type="submit" kind="primary" disabled={busy || password.length === 0}>
                {busy ? 'Signing in…' : 'Sign in'}
              </Button>
            </div>
          </form>
        </Tile>
      </Theme>
    </div>
  )
}
