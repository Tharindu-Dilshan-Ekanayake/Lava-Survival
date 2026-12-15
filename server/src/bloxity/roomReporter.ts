/**
 * Boxity's cross-pod room directory: this pod's live rooms are pushed to the matchmaker every 2 s, which
 * is what fills "Open Rooms" (with a Join button) on the game's Boxity page, friend joins and join-by-id
 * across pods (the Boxity starter's legion-room-reporter, with private worlds left out).
 *
 * A no-op unless Boxity hosting gave this pod MATCHMAKER_REPORT_URL, BLOXITY_REPORT_TOKEN and
 * BLOXITY_GAME_ID (so nothing runs in local dev). Best effort: a failed push is tried again 2 s later and
 * never reaches the game; the first refusal is logged once so a wrong token is not silent.
 */
import { matchMaker } from 'colyseus'

const INTERVAL_MS = 2000
const TIMEOUT_MS = 4000

export function installRoomReporter(): void {
  const base = process.env.MATCHMAKER_REPORT_URL
  const token = process.env.BLOXITY_REPORT_TOKEN
  const gameId = process.env.BLOXITY_GAME_ID
  const podName = process.env.POD_NAME || process.env.HOSTNAME || ''
  if (!base || !token || !gameId) return

  const url = `${base.replace(/\/$/, '')}/${gameId}/rooms`
  let told = false

  const tick = async () => {
    try {
      const listings = await matchMaker.query({})
      const rooms = listings
        // a private world (Join by address) is never listed
        .filter(l => !(l.metadata as { unlisted?: boolean } | undefined)?.unlisted)
        .map(l => ({
          colyseusRoomId: l.roomId,
          name: l.name || undefined,
          clients: l.clients ?? 0,
          maxClients: l.maxClients ?? 0,
          locked: !!l.locked,
          private: !!l.private,
          started: !!(l.metadata as { started?: boolean } | undefined)?.started,
          metadata: l.metadata || undefined
        }))
      const players = rooms.reduce((total, r) => total + (r.clients || 0), 0)
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ podName, players, rooms }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      if (!res.ok && !told) {
        told = true
        console.warn(`[rooms] the room directory refused the report (${res.status}); Open Rooms stays empty until it accepts`)
      }
    } catch {
      /* best effort; the directory tolerates gaps */
    }
  }

  setInterval(() => void tick(), INTERVAL_MS).unref()
  void tick()
}
