import { useCallback, useEffect, useState } from 'react'
import { getTeamCreditBalance, type TeamCreditBalance } from './api'

export function useTeamCreditBalance(scope: string | null, route: string) {
  const [snapshot, setSnapshot] = useState<{ scope: string; balance: TeamCreditBalance } | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(previous => previous + 1), [])

  useEffect(() => {
    if (!scope) {
      setSnapshot(null)
      return
    }
    let active: AbortController | undefined
    const load = () => {
      if (document.hidden || active) return
      const controller = new AbortController()
      active = controller
      void getTeamCreditBalance(controller.signal)
        .then(balance => { if (!controller.signal.aborted) setSnapshot({ scope, balance }) })
        .catch(() => { /* Keep the last confirmed balance if a refresh fails. */ })
        .finally(() => { if (active === controller) active = undefined })
    }

    load()
    const interval = window.setInterval(load, 30_000)
    window.addEventListener('focus', load)
    document.addEventListener('visibilitychange', load)
    return () => {
      active?.abort()
      window.clearInterval(interval)
      window.removeEventListener('focus', load)
      document.removeEventListener('visibilitychange', load)
    }
  }, [scope, route, revision])

  return { balance: snapshot?.scope === scope ? snapshot.balance : null, refresh }
}
