/**
 * The multiplayer menu's HTTP calls (My Worlds, Browse, private rename / pin, Join Friend).
 * Boxity: <id>.host.bloxity.io is for HTTP API calls only; the game socket always goes through
 * the matchmaker (network/index.ts). Locally: the dev server (port 2567, or ?server=).
 */
import { boxity, HOSTING_ID } from '../bloxity'
import type { GameMode } from '../saves'
import { difficultyOf, type Difficulty } from '../../../server/src/sim/difficulty.ts'

/**
 * Local dev server (no Boxity hosting id configured): the Colyseus server
 * on the page's host, port 2567. Never a <id>.host.bloxity.io address.
 */
export const localServerUrl = () => {
  // dev only: ?server=ws://host:port points the client at another local server
  const override = import.meta.env.DEV ? new URLSearchParams(location.search).get('server') : null
  if (override && /^wss?:\/\//.test(override)) return override
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:2567`
}

/**
 * The channel this page was served for, as a host part ('.dev'), or '' (prod). Boxity serves a channel's
 * page at <id>.<channel>.play.bloxity.io (prod: <id>.play.bloxity.io) and that channel's server's HTTP at
 * <id>.<channel>.host.bloxity.io; the matchmaker sends the game socket by the page's address the same
 * way. (2026-12-14: the dev page called prod's server, and while prod was scaled to zero it never got
 * past loading.) The platform tells the game nothing else of its channel (BLOXITY_ENV is the platform's).
 */
const channelHost = () => {
  const m = /^([a-z0-9-]+)\.([a-z0-9-]+)\.play\.bloxity\.io$/i.exec(location.hostname)
  return m && m[1].toLowerCase() === HOSTING_ID ? `.${m[2].toLowerCase()}` : ''
}

/** base URL of the game server's HTTP API: hosted, the server of this page's channel */
export const apiBase = () => (HOSTING_ID ? `https://${HOSTING_ID}${channelHost()}.host.bloxity.io` : localServerUrl().replace(/^ws/, 'http'))

/** a world as everyone sees it */
export type WorldInfo = { worldId: string; publicName: string; online: number; mode?: GameMode; difficulty?: Difficulty }
/** a listed world's game mode (servers from before creative send none: survival) */
export const modeOfWorld = (w: { mode?: string }): GameMode => (w.mode === 'creative' || w.mode === 'oneblock' || w.mode === 'lava' ? w.mode : 'survival')
/** a listed world's difficulty (only Survival worlds can be Peaceful; older servers send none: normal) */
export const difficultyOfListed = (w: { mode?: string; difficulty?: string }): Difficulty =>
  modeOfWorld(w) === 'survival' ? difficultyOf(w.difficulty) : 'normal'
/** one of the player's worlds, with what only they see */
export type MyWorld = WorldInfo & {
  nickname: string
  pinned: boolean
  lastPlayed: number
  playtime: number
  /** the creator's invite code ("W05-7KQ"); only sent to the creator */
  invite?: string
  /** a member: may take the reserved seats (2 h played, invited, or the creator) */
  member: boolean
  /** nobody played for 14 days: members only */
  inactive: boolean
  /** last visit while waiting for another world (visits do not change lastPlayed) */
  lastVisited: number
  /** a private server (never listed; joined with its address) */
  private?: boolean
}
/** maxOnline seats per world; publicSeats of them are open to anyone (the rest: members) */
export type WorldList<T> = { maxOnline: number; publicSeats: number; worlds: T[] }

/** where the player stands in a full world's queue */
export type QueueStatus = {
  worldId: string
  publicName: string
  position: number
  waiting: number
  member: boolean
  online: number
  maxOnline: number
  publicSeats: number
  /** a seat is held for the player until then (0 = not their turn yet) */
  offerUntil: number
  offerSeconds: number
  /** minutes until their turn (null = not known yet) */
  etaMinutes: number | null
  /** their seat offer ran out: they are out of the queue */
  missed?: boolean
}

/** why a call failed: 'signin' (no / refused token), 'offline' (server unreachable), 'error' */
export class ApiError extends Error {
  constructor(
    public kind: 'signin' | 'offline' | 'error',
    message: string
  ) {
    super(message)
  }
}

const TIMEOUT_MS = 8000
/** a wake is asked again only after this long */
const WAKE_GAP_MS = 10000
/**
 * the longest a call waits for the matchmaker's wake answer: it answers once the pod is up, about 31 s
 * after a cold start (2026-12-15; at 15 s the game gave up, said "Could not reach the server" in red
 * and started over, so a cold start took a minute)
 */
const WAKE_WAIT_MS = 50000
/** tries of the call after a wake, this far apart (a cold pod takes a moment to answer) */
const WAKE_TRIES = 4
const WAKE_PAUSE_MS = 1500

let waking: Promise<void> | null = null
let wokeAt = 0

/** index.html's wake, made at the page's first byte (hosted pages only) */
type EarlyWake = { at: number; done: Promise<{ cold: boolean; ms: number } | null>; used?: boolean }
const earlyWake = () => (window as unknown as { __wake?: EarlyWake }).__wake ?? null

/**
 * Told when a call starts waiting for the server to wake (since: when the wake was asked, ms) and
 * when that wait is over (0): the loading screen says so, instead of a long silent "Finding a lobby".
 */
export const wakeWatch: { on: ((since: number) => void) | null } = { on: null }

const sleep = (ms: number) => new Promise<void>(res => setTimeout(res, ms))

/**
 * Boxity scales an idle game to zero pods. Then <id>.host.bloxity.io answers 503 (without CORS
 * headers, so fetch throws) and does NOT start a pod; only the matchmaker does. One resolve (the
 * same call a join makes) starts the backend. The first wait is on index.html's wake, asked at the
 * page's first byte (already well on its way by now); later ones resolve again. null when there is
 * nothing to wake (local dev, no SDK) or a wake was asked a moment ago.
 */
const wakeBackend = (): Promise<void> | null => {
  if (!HOSTING_ID) return null
  if (waking) return waking
  const early = earlyWake()
  if (early && !early.used) {
    early.used = true
    wokeAt = early.at
    waking = Promise.race([early.done.then(() => undefined), sleep(Math.max(0, WAKE_WAIT_MS - (Date.now() - early.at)))]).finally(() => {
      waking = null
    })
    return waking
  }
  const sdk = boxity.sdk
  if (!sdk) return null
  if (Date.now() - wokeAt < WAKE_GAP_MS) return null
  wokeAt = Date.now()
  waking = Promise.race([
    sdk.net.resolveEndpoint(HOSTING_ID).then(
      () => undefined,
      e => console.warn('[api] could not wake the game server', e)
    ),
    sleep(WAKE_WAIT_MS)
  ]).finally(() => {
    waking = null
  })
  return waking
}

/** auth: true needs a token; 'optional' sends one when signed in */
const call = async <T>(path: string, opts: { auth?: boolean | 'optional'; body?: unknown } = {}): Promise<T> => {
  const headers: Record<string, string> = {}
  if (opts.auth) {
    const token = boxity.getToken()
    if (!token && opts.auth !== 'optional') throw new ApiError('signin', 'not signed in')
    if (token) headers.authorization = `Bearer ${token}`
  }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const send = async () => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    try {
      return await fetch(apiBase() + path, {
        method: opts.body !== undefined ? 'POST' : 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal
      })
    } finally {
      clearTimeout(timer)
    }
  }
  // no answer, or the gateway's "backend unreachable" (502 / 503 / 504)
  const reached = (r: Response | null): r is Response => !!r && r.status !== 502 && r.status !== 503 && r.status !== 504
  let res = await send().catch(() => null)
  if (!reached(res)) {
    // maybe a backend scaled to zero: wake it and try again
    const wake = wakeBackend()
    if (!wake) throw new ApiError('offline', 'server unreachable')
    wakeWatch.on?.(wokeAt || Date.now())
    try {
      await wake
      for (let i = 0; i < WAKE_TRIES && !reached(res); i++) {
        if (i) await sleep(WAKE_PAUSE_MS)
        res = await send().catch(() => null)
      }
    } finally {
      wakeWatch.on?.(0)
    }
    if (!reached(res)) throw new ApiError('offline', 'server unreachable')
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (res.status === 401) throw new ApiError('signin', data?.error ?? 'sign in to use this')
  if (res.status === 403 && data?.error === 'inactive') throw new ApiError('error', 'inactive')
  if (!res.ok || !data) throw new ApiError('error', data?.error ?? `error ${res.status}`)
  return data
}

/** active worlds, most online first */
export const browseWorlds = () => call<WorldList<WorldInfo>>('/api/worlds/browse')

/** these worlds (unknown ids are left out) */
export const worldInfo = (ids: string[]) => call<WorldList<WorldInfo>>(`/api/worlds/info?ids=${encodeURIComponent(ids.join(','))}`)

/** the signed-in player's worlds: pinned first, then by last played */
export const myWorlds = () => call<WorldList<MyWorld>>('/api/me/worlds', { auth: true })

/** a private name ('' = none) or pin for one of the player's worlds */
export const updateMyWorld = (worldId: string, patch: { nickname?: string; pinned?: boolean }) =>
  call<{ ok: true; entry: Pick<MyWorld, 'worldId' | 'nickname' | 'pinned'> }>('/api/me/world', { auth: true, body: { worldId, ...patch } })

/** the world each friend's room runs (Join Friend) */
export const roomWorlds = (roomIds: string[]) =>
  call<{ maxOnline: number; rooms: (WorldInfo & { roomId: string })[] }>(`/api/rooms/worlds?ids=${encodeURIComponent(roomIds.join(','))}`, { auth: true })

/** Quick Play's answer: a world to join (home: the one with the player's One Block island), or create: a new one */
export type QuickPick = { maxOnline: number; publicSeats: number; worldId?: string; publicName?: string; online?: number; create?: true; home?: true }

/** the busiest active world with a free public seat (no queue), or create: a new one is needed */
export const quickPlay = (exclude: string[] = [], mode: GameMode = 'survival') =>
  call<QuickPick>(`/api/quickplay?mode=${mode}${exclude.length ? `&exclude=${encodeURIComponent(exclude.join(','))}` : ''}`)

/**
 * One Block's Quick Join: the world with the player's island first (home: true): the account's (signed
 * in), else this browser guest's (`guestKey`, in the body, never in an address), else `home` (the One
 * Block world this browser remembers); then as Quick Play
 */
export const quickPlayOneBlock = (exclude: string[], home: string, guestKey: string) =>
  call<QuickPick>('/api/quickplay/oneblock', { auth: 'optional', body: { exclude, ...(home ? { home } : {}), ...(guestKey ? { guestKey } : {}) } })

/** wait for a seat in a full world (call every few seconds while waiting) */
/** a new private server, saved now: its address can be shown before it starts (signed in: you are its creator) */
export const reserveWorld = (publicName: string, mode: GameMode = 'survival', difficulty: Difficulty = 'normal') =>
  call<{ worldId: string; invite: string; publicName: string }>('/api/worlds/reserve', {
    auth: 'optional',
    body: { publicName, mode, ...(mode === 'survival' && difficulty === 'peaceful' ? { difficulty } : {}) }
  })

export const queueJoin = (worldId: string, invite?: string) => call<QueueStatus>('/api/queue', { auth: true, body: { worldId, ...(invite ? { invite } : {}) } })

/** stop waiting */
export const queueLeave = (worldId: string) => call<{ ok: true }>('/api/queue/leave', { auth: true, body: { worldId } })

/**
 * What the player typed into Join by Code: a world id ("W05") or an invite code ("W05-7KQ").
 * null when it is neither.
 */
export const parseWorldCode = (text: string): { worldId: string; invite?: string } | null => {
  const t = text.toUpperCase().replace(/\s+/g, '')
  const m = /^(W\d{2,6})(?:-?([A-Z0-9]{3}))?$/.exec(t)
  if (!m) return null
  return m[2] ? { worldId: m[1], invite: m[2] } : { worldId: m[1] }
}

/** worlds this device played (newest first): a guest's My Worlds (no account to keep them on) */
export type RecentWorld = { worldId: string; at: number; invite?: string }
const RECENT_KEY = 'mc-recent-worlds'
/** as many as the info call takes at once */
const RECENT_MAX = 20

export const recentWorlds = (): RecentWorld[] => {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as RecentWorld[]
    return Array.isArray(list) ? list.filter(w => w && /^W\d{2,6}$/.test(w.worldId) && typeof w.at === 'number').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

const saveRecent = (list: RecentWorld[]) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX)))
  } catch {
    /* no storage */
  }
}

/** a world joined on this device (a private server keeps its invite code: guests need it to come back) */
export const rememberWorld = (worldId: string, invite?: string) => {
  const old = recentWorlds().find(w => w.worldId === worldId)
  const code = invite ?? old?.invite
  saveRecent([{ worldId, at: Date.now(), ...(code ? { invite: code } : {}) }, ...recentWorlds().filter(w => w.worldId !== worldId)])
}

/** take a world off this device's list */
export const forgetWorld = (worldId: string) => saveRecent(recentWorlds().filter(w => w.worldId !== worldId))

/** what a world is called for this player: their private name, else its public name, else its id */
export const displayName = (w: { worldId: string; publicName?: string; nickname?: string }) => w.nickname || w.publicName || w.worldId
