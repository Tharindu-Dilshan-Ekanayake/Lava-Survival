/**
 * Boxity leaderboard reports from the server (the boards: sim/boards.ts). Every amount comes from what
 * this server saw happen in its own matches (rooms/lavaMatch.ts: points given, a round won, minutes in
 * the room), never from a player's message.
 *
 * What players gain is kept per board and account and sent together every FLUSH_MS, at each round's end
 * and as a room closes (a deploy or scale-down too): POST {BLOXITY_API_URL}/v1/leaderboards/hosted/
 * {BLOXITY_GAME_ID}/report. The boards are all 'sum', so only the amount gained since the last report
 * is sent. Only Boxity accounts ('legion_<id>') rank: guests and bots are left out.
 *
 * Without BLOXITY_REPORT_TOKEN or BLOXITY_GAME_ID (local dev: Boxity hosting gives both to its pods)
 * nothing is kept or sent. A call that fails is tried again with the next report; a refusal for good
 * (a wrong token, or a dev channel server and production boards) is logged once and reports stop.
 * Nothing here ever throws into the game.
 */
import { BOARD_MINUTES, LAVA_BOARDS } from '../sim/boards.ts'
import { BLOXITY_API_URL } from './env.ts'

const TOKEN = (process.env.BLOXITY_REPORT_TOKEN || '').trim()
const GAME_ID = (process.env.BLOXITY_GAME_ID || '').trim()
/** reports on: Boxity hosting gave this pod its report token and game id */
export const boardsOn = !!(TOKEN && GAME_ID)

/** a report this often while anything is waiting (Boxity: every 10-30 s and at round end) */
const FLUSH_MS = 20_000
/** most scores in one call (Boxity's limit) */
const MAX_SCORES = 200
const TIMEOUT_MS = 8000
/** a player leaving with at least this many seconds past their last whole minute gets that minute */
const ROUND_UP_S = 30

type Score = { board: string; userId: string; score: number }
type Sent = 'ok' | 'retry' | 'drop' | 'stop'

/** amounts not sent yet: board -> account -> amount */
const pending = new Map<string, Map<string, number>>()
/** seconds played past the last whole minute, per account (forgotten as they leave: endPlaytime) */
const seconds = new Map<string, number>()
let timer: ReturnType<typeof setInterval> | null = null
/** reports go one after another */
let chain: Promise<void> = Promise.resolve()
let stopped = false

/** 'legion_<id>' without any '#m...' mode suffix; null for a guest, a bot or nobody */
const accountKey = (user: string | null | undefined) => {
  if (!user || !user.startsWith('legion_')) return null
  const k = user.split('#')[0]
  return k.length > 'legion_'.length ? k : null
}

/** an amount a player just gained on a board (sent with the next report) */
export function addScore(user: string | null | undefined, board: string, n: number) {
  if (!boardsOn || stopped || !Number.isFinite(n) || n <= 0) return
  const k = accountKey(user)
  if (!k) return
  let m = pending.get(board)
  if (!m) pending.set(board, (m = new Map()))
  m.set(k, (m.get(k) ?? 0) + n)
  if (!timer) {
    timer = setInterval(() => void flushBoards(), FLUSH_MS)
    timer.unref?.()
  }
}

/** seconds a player spent in a match: each whole minute goes on the Minutes Played board */
export function addPlaytime(user: string | null | undefined, s: number) {
  if (!boardsOn || stopped || !Number.isFinite(s) || s <= 0) return
  const k = accountKey(user)
  if (!k) return
  let t = (seconds.get(k) ?? 0) + s
  const whole = Math.floor(t / 60)
  if (whole > 0) {
    addScore(k, BOARD_MINUTES, whole)
    t -= whole * 60
  }
  seconds.set(k, t)
}

/** a player left: the part minute past their last whole one counts from ROUND_UP_S on */
export function endPlaytime(user: string | null | undefined) {
  const k = accountKey(user)
  if (!k) return
  const t = seconds.get(k) ?? 0
  seconds.delete(k)
  if (t >= ROUND_UP_S) addScore(k, BOARD_MINUTES, 1)
}

/** send everything waiting now (resolves once it is sent or failed; never rejects) */
export function flushBoards(): Promise<void> {
  if (!boardsOn || stopped) return chain
  chain = chain.then(send, send)
  return chain
}

async function send() {
  if (stopped || !pending.size) return
  const scores: Score[] = []
  for (const [board, m] of pending) for (const [userId, score] of m) scores.push({ board, userId, score })
  pending.clear()
  for (let i = 0; i < scores.length; i += MAX_SCORES) {
    const got = await post(scores.slice(i, i + MAX_SCORES))
    if (got === 'stop') {
      stopped = true
      pending.clear()
      seconds.clear()
      if (timer) clearInterval(timer)
      timer = null
      return
    }
    if (got === 'retry') {
      // (this part and the rest go with the next report, added to whatever was gained meanwhile)
      for (let j = i; j < scores.length; j++) addScore(scores[j].userId, scores[j].board, scores[j].score)
      return
    }
  }
}

async function post(scores: Score[]): Promise<Sent> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(`${BLOXITY_API_URL}/v1/leaderboards/hosted/${encodeURIComponent(GAME_ID)}/report`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ boards: LAVA_BOARDS, scores }),
      signal: ctrl.signal
    })
    const body = (await res.json().catch(() => null)) as { accepted?: number; dropped?: Record<string, number> } | null
    if (res.ok) {
      const dropped = body?.dropped ? Object.entries(body.dropped).filter(([, n]) => n > 0) : []
      console.log(`[boards] sent ${scores.length}: accepted ${body?.accepted ?? '?'}${dropped.length ? `, dropped ${dropped.map(([k, n]) => `${k} ${n}`).join(', ')}` : ''}`)
      return 'ok'
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      console.warn(`[boards] refused (${res.status}), no more leaderboard reports from this server:`, body)
      return 'stop'
    }
    if (res.status === 429 || res.status >= 500) {
      console.warn(`[boards] report failed (${res.status}), trying again with the next one`)
      return 'retry'
    }
    console.warn(`[boards] report rejected (${res.status}), ${scores.length} scores dropped:`, body)
    return 'drop'
  } catch (e) {
    console.warn('[boards] report failed, trying again with the next one:', (e as Error).message)
    return 'retry'
  } finally {
    clearTimeout(t)
  }
}
