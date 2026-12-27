import { useEffect, useState, useRef } from 'react'
import { LockKeyhole, X } from 'lucide-react'
export function OwnerLogin({
  destination,
  tryDemo,
  close,
  unlock,
}: {
  destination: string
  tryDemo?: () => void
  close?: () => void
  unlock: () => void
}) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  const expected = local ? 'owner.key' : 'release.key'
  const [error, warn] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="ownerDialog"
      ref={dialog}
      aria-labelledby="access-title"
      onCancel={(e) => {
        e.preventDefault()
        close?.()
      }}
    >
      <div className="pad stack">
        <div className="actions">
          <h2 id="access-title">
            <LockKeyhole />
            {tryDemo ? destination : 'Owner sign in'}
          </h2>
          {close && (
            <button className="icon" aria-label="Close sign in" onClick={close}>
              <X />
            </button>
          )}
        </div>
        {tryDemo && (
          <>
            <p>
              Experiment in your own 30-minute workspace with simulated models and synthetic data.
            </p>
            <button className="primary" onClick={tryDemo}>
              Try demo controls
            </button>
            <h3>Owner sign in</h3>
          </>
        )}
        <p>
          Open <b>{destination}</b> with your {local ? 'local' : 'release'} owner file. Select{' '}
          <code>{expected}</code>.
        </p>
        {local ? (
          <code className="keyPath">.local / owner.key</code>
        ) : (
          <p>
            Restricted to the operator. Never use a local owner file on a hosted site. Close to keep
            exploring the demo.
          </p>
        )}
        <label className="secondary picker">
          Choose owner file
          <input
            type="file"
            accept=".key"
            aria-label="Choose owner file"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              if (file.name !== expected || file.size > 80)
                return warn('Choose only ' + expected + '.')
              const key = (await file.text()).trim()
              if (!/^[a-f0-9]{64}$/.test(key)) return warn('Invalid owner file.')
              try {
                const r = await fetch('/api/session', {
                  method: 'POST',
                  headers: { 'X-Tomato-Local': 'console' },
                  body: key,
                })
                if (r.ok) unlock()
                else
                  warn(
                    r.status === 429
                      ? 'Try again in one minute.'
                      : 'File rejected. Check the workspace.'
                  )
              } catch {
                warn('Could not reach the server.')
              }
            }}
          />
        </label>
        <p>Never select your provider credentials. The session expires in one hour.</p>
        {error && (
          <div className="danger" role="alert">
            {error}
          </div>
        )}
      </div>
    </dialog>
  )
}
