/**
 * Lava Survival: the round rules shared by the server (rooms/lavaMatch.ts runs the match) and the
 * browser (draws the lava, the border and the sidebar from the same numbers).
 *
 * A match is a loop of rounds. Players wait on the lobby island, a patch of grass floating high over
 * the sea (with a bridge to the build zone, where anyone waiting gets free blocks to practise
 * building); the round starts and they are sent to an island in a sea of lava (96 x 96, whoever plays)
 * with empty hands. They punch trees, mine the ore rocks and shallow veins put in for the round (iron,
 * gold, diamonds, dropped as metal ready to craft: rooms/lavaOres.ts), gear up and build up while the
 * lava climbs from sea level. Fighting opens after 2 minutes of looting (PVP_AT) and the red
 * zone comes up round the island's edge, closing in stage by stage to a small safe zone somewhere on it
 * (zonesFor); the events come one after another (bounty, double points, hot zone) and at last the final
 * flood, which rises until nobody is left. Whoever dies drops all they carry. The last player standing
 * wins; everyone goes back to the lobby for the next round.
 *
 * Each round is played somewhere new in the same seeded world (arenaFor: round n, an island far east of
 * the last one: sim/worldgen.ts lavaIsland), so no terrain has to be reset or sent: the browser
 * generates it like any other land. The lobby stays where it is for the whole match (lobbyPlace), far
 * from every arena.
 *
 * The lava is not blocks: it is a level (lavaLevelAt), drawn as one sheet. Anyone whose feet are
 * under it burns (client survival), and the server takes out anyone left deep in it.
 */
import { HEIGHT, SEA_LEVEL } from './constants.ts'
import { hash32 } from './random.ts'
import { LAVA_HALF, LAVA_STRIPS, islandDepth, lavaIsland, terrainHeight } from './worldgen.ts'

/** half the arena's side (96 x 96, every round: the user, 2026-12-14) */
export const ARENA_HALF: number = LAVA_HALF
/** the flood stops this far over the climb's top (Arena.cap) */
const CAP_OVER_TOP = 10

// ------------------------------------------------------------------ phases and timeline

export const PHASE_LOBBY = 0
export const PHASE_ROUND = 1
export const PHASE_END = 2

/** lobby countdown (the user, 2026-12-14: 20 seconds, alone too: a lone player practises against the lava) */
export const LOBBY_SECONDS = 20
export const LOBBY_SOLO_SECONDS = 20
export const MIN_PLAYERS = 2
/** results on screen before everyone goes up to the next lobby */
export const END_SECONDS = 9

/** seconds into the round */
export const LAVA_START = 25
/** fighting opens (the user, 2026-12-14: 2 minutes to loot) */
export const PVP_AT = 120
export const BOUNTY_AT = 210
export const BOUNTY_END = 300
export const DOUBLE_AT = 300
export const DOUBLE_END = 345
export const HOT_AT = 360
export const HOT_END = 420
export const FLOOD_AT = 510
/** after the flood starts: one block every this many seconds */
const FLOOD_STEP = 1.6
/** share of the climb (base to top) done by the time the flood starts */
const CLIMB_BEFORE_FLOOD = 0.72

/** points */
export const POINTS_KILL = 1
export const POINTS_BOUNTY = 3
export const POINTS_HOT = 1
/** seconds in the hot zone per point */
export const HOT_EVERY = 3
export const POINTS_WIN = 5
/** half side of the hot zone square */
export const HOT_HALF = 3

/**
 * the arena of a round: its island's middle and half side (by the round's players), the lava's start,
 * the height it climbs to before the flood and the height the flood stops at (nobody can stand over
 * it: the highest block allowed is cap - 2)
 */
export type Arena = { cx: number; cz: number; half: number; base: number; top: number; cap: number }

/**
 * The lava's height (y of its surface, fractional) `t` seconds into the round. It waits LAVA_START
 * seconds, climbs (slowly, then a little faster) most of the way to `top` by FLOOD_AT, then floods
 * a block every FLOOD_STEP seconds up to `cap`.
 */
export const lavaLevelAt = (t: number, base: number, top: number, cap: number) => {
  if (t <= LAVA_START) return base
  const span = Math.max(4, top - base)
  if (t < FLOOD_AT) {
    const f = (t - LAVA_START) / (FLOOD_AT - LAVA_START)
    return base + span * CLIMB_BEFORE_FLOOD * Math.pow(f, 1.12)
  }
  const at = base + span * CLIMB_BEFORE_FLOOD
  return Math.min(cap, at + (t - FLOOD_AT) / FLOOD_STEP)
}

export const pvpOn = (t: number) => t >= PVP_AT
export const doubleOn = (t: number) => t >= DOUBLE_AT && t < DOUBLE_END
export const hotOn = (t: number) => t >= HOT_AT && t < HOT_END
export const bountyOn = (t: number) => t >= BOUNTY_AT && t < BOUNTY_END
export const floodOn = (t: number) => t >= FLOOD_AT

/** the line under the clock: what comes next (or what is on now) and how long */
export const timelineLine = (t: number): { label: string; left: number } | null => {
  if (t < PVP_AT) return { label: 'Loot · PvP in', left: PVP_AT - t }
  if (t < BOUNTY_AT) return { label: 'Bounty in', left: BOUNTY_AT - t }
  if (t < DOUBLE_AT) return { label: 'Bounty', left: BOUNTY_END - t }
  if (t < DOUBLE_END) return { label: 'x2 points', left: DOUBLE_END - t }
  if (t < HOT_AT) return { label: 'Hot zone in', left: HOT_AT - t }
  if (t < HOT_END) return { label: 'Hot zone', left: HOT_END - t }
  if (t < FLOOD_AT) return { label: 'Final flood in', left: FLOOD_AT - t }
  return null
}

/** the moments that get a banner, in order (the server announces each once; the red zone's are ZONE_STAGES' starts) */
export const ANNOUNCEMENTS: { at: number; title: string; sub: string }[] = [
  { at: LAVA_START, title: 'THE LAVA IS RISING!', sub: 'Gather blocks and build up' },
  { at: PVP_AT, title: 'PVP IS NOW ENABLED!', sub: 'The red zone is up: the white wall shows the next safe zone' },
  { at: 180, title: 'RED ZONE CLOSING!', sub: 'Get inside the safe zone' },
  { at: BOUNTY_AT, title: 'BOUNTY!', sub: 'The leader is marked: take them down for +3' },
  { at: 270, title: 'RED ZONE CLOSING!', sub: 'Get inside the safe zone' },
  { at: DOUBLE_AT, title: 'DOUBLE POINTS!', sub: 'Kills are worth 2x for 45 seconds' },
  { at: HOT_AT, title: 'HOT ZONE!', sub: 'Stand in the gold square to earn points' },
  { at: 390, title: 'RED ZONE CLOSING!', sub: 'Get inside the safe zone' },
  { at: 460, title: 'FINAL ZONE!', sub: 'The last safe spot: hold it' },
  { at: FLOOD_AT, title: 'FINAL FLOOD!', sub: 'Build up and survive!' }
]

// ------------------------------------------------------------------ the red zone

/*
 * The red zone (the user, 2026-12-14): none while everyone loots and mines (the lava sea is the map's
 * edge then). When fighting opens it stands round the island's edge; then it closes in stages, each
 * into a smaller safe zone somewhere inside the last (sometimes the middle, sometimes off to a side:
 * the round's own, zonesFor), with a pause between, down to a small final zone before the flood.
 * Outside it hurts (the browser: 2 a second; the server burns down anyone far outside).
 */

/** the zone comes up round the island's edge as fighting opens */
export const ZONE_AT = PVP_AT
/** each stage: closing from `from` to `to` seconds into a safe zone of `share` of the island's half side */
export const ZONE_STAGES: readonly { from: number; to: number; share: number }[] = [
  { from: 180, to: 240, share: 0.62 },
  { from: 270, to: 330, share: 0.4 },
  { from: 390, to: 440, share: 0.22 },
  { from: 460, to: 500, share: 0 }
]
/** the final zone's half side (9 x 9) */
export const ZONE_MIN = 4

/** a zone: its middle (x, z: block edges) and half side */
export type Zone = { x: number; z: number; half: number }

/**
 * The round's zones: [0] the island's edge, then each stage's safe zone, each inside the one before
 * and on the island's land (a zone reaching off the coast is moved back toward the last one's middle).
 * The same on the server and in the browser (from the seed and the round); worked out once a round.
 */
export const zonesFor = (seed: number, a: { cx: number; cz: number; half: number }, round: number): Zone[] => {
  const salt = hash32((Math.floor(seed * 4294967296) >>> 0) ^ Math.imul(round + 1, 0x9e3779b9) ^ Math.imul(a.cx, 73856093) ^ Math.imul(a.cz, 19349663))
  const zones: Zone[] = [{ x: a.cx, z: a.cz, half: a.half }]
  const ashore = (x: number, z: number, half: number) => {
    for (let k = 0; k < 8; k++) {
      const px = k === 0 || k === 4 || k === 5 ? x - half : k === 1 || k === 6 || k === 7 ? x + half - 1 : x
      const pz = k === 2 || k === 4 || k === 6 ? z - half : k === 3 || k === 5 || k === 7 ? z + half - 1 : z
      if (islandDepth(seed, a, px, pz) < 1) return false
    }
    return true
  }
  for (let k = 1; k <= ZONE_STAGES.length; k++) {
    const last = zones[k - 1]
    // (each stage a little smaller than the last on the smallest island too: 10, 6, 5, 4 there)
    const half = Math.max(ZONE_MIN + ZONE_STAGES.length - k, Math.round(a.half * ZONE_STAGES[k - 1].share))
    const room = Math.max(0, last.half - half)
    let x = last.x + Math.round(((hash32(salt + k * 2) / 4294967296) * 2 - 1) * room)
    let z = last.z + Math.round(((hash32(salt + k * 2 + 1) / 4294967296) * 2 - 1) * room)
    for (let n = 0; n < 64 && !ashore(x, z, half); n++) {
      x += Math.sign(last.x - x)
      z += Math.sign(last.z - z)
    }
    zones.push({ x, z, half })
  }
  return zones
}

/** the red zone at `t` (into `out`; nothing allocated), or null: not up yet */
export const zoneAt = (t: number, zones: readonly Zone[], out: Zone): Zone | null => {
  if (t < ZONE_AT || zones.length <= ZONE_STAGES.length) return null
  let k = 0
  for (; k < ZONE_STAGES.length; k++) {
    const s = ZONE_STAGES[k]
    if (t < s.from) break
    if (t < s.to) {
      const f = (t - s.from) / (s.to - s.from)
      const a = zones[k]
      const b = zones[k + 1]
      out.x = a.x + (b.x - a.x) * f
      out.z = a.z + (b.z - a.z) * f
      out.half = a.half + (b.half - a.half) * f
      return out
    }
  }
  const z = zones[k]
  out.x = z.x
  out.z = z.z
  out.half = z.half
  return out
}

/** the safe zone the red zone closes into next (an index into zonesFor's zones), or -1: none (not up yet, or final) */
export const zoneNext = (t: number) => {
  if (t < ZONE_AT) return -1
  for (let k = 0; k < ZONE_STAGES.length; k++) if (t < ZONE_STAGES[k].to) return k + 1
  return -1
}

/** the red zone is closing in now (every frame in the browser: a plain loop, nothing allocated) */
export const zoneClosing = (t: number) => {
  for (let k = 0; k < ZONE_STAGES.length; k++) if (t >= ZONE_STAGES[k].from && t < ZONE_STAGES[k].to) return true
  return false
}

/** the sidebar's line for the zone: what it does next and how long, or null (not up yet) */
export const zoneLine = (t: number): { label: string; left: number } | null => {
  if (t < ZONE_AT) return null
  for (const s of ZONE_STAGES) {
    if (t < s.from) return { label: 'Zone closes in', left: s.from - t }
    if (t < s.to) return { label: 'Zone closing', left: s.to - t }
  }
  return { label: 'Final zone', left: -1 }
}

// ------------------------------------------------------------------ arenas

/**
 * The arena of round `n`: its island (sim/worldgen.ts lavaIsland, in strip n). The lava starts just
 * under sea level; it climbs to a little over the highest ground before the flood. The same on the
 * server and in the browser.
 */
export const arenaFor = (seed: number, n: number): Arena => {
  const isle = lavaIsland(seed, n % LAVA_STRIPS)
  const top = Math.min(HEIGHT - 32, isle.hi + 5)
  return { cx: isle.cx, cz: isle.cz, half: isle.half, base: SEA_LEVEL - 1, top, cap: top + CAP_OVER_TOP }
}

/** inside the border (feet x, z) */
export const insideBorder = (x: number, z: number, cx: number, cz: number, half: number) => Math.abs(x - cx) <= half && Math.abs(z - cz) <= half

/** may the block at (x, y, z) be changed by a player in the round: inside the arena (`half`: its size), under the flood's cap */
export const arenaEditable = (x: number, y: number, z: number, cx: number, cz: number, cap: number, half: number = ARENA_HALF) =>
  // the highest block: standing on it, the feet are still under the capped lava
  y >= 1 && y <= cap - 2 && Math.abs(x + 0.5 - cx) <= half + 1 && Math.abs(z + 0.5 - cz) <= half + 1

/**
 * (x, z) near the lobby (lx, lz: its middle), its build zone and everything round them: a player not
 * near it is at the round's island
 */
export const nearLobby = (x: number, z: number, lx: number, lz: number) => Math.abs(x - lx - 16) < 256 && Math.abs(z - lz) < 256

// ------------------------------------------------------------------ the lobby island

/*
 * The lobby is the same for the whole match: a grass island floating under the clouds (y 96), far
 * from every arena, over the lowest land found (the sea, mostly), with a plaza and a fountain in its
 * middle where everyone waits. A plank bridge leads east from its arch to the build zone, a flat island
 * where everyone waiting gets free blocks to practise building until the round starts (cleared each
 * round). Places below are from the island's middle (lx, lz), which lobbyPlace finds (the server
 * builds it: rooms/lavaLobby.ts).
 */

/** the lobby's grass (the island, the bridge and the build zone's floor are all at this height) */
export const LOBBY_Y = 96
/** the arch on the island's east edge, where the bridge to the build zone starts */
export const ARCH_X = 19
/** the build zone: its west edge (the arch back to the lobby), its east edge, its half width */
export const ZONE_X0 = 33
export const ZONE_X1 = 55
export const ZONE_HALF = 11
/** blocks may be put up to this far over the build zone's floor (still under the clouds) */
export const ZONE_TOP = 12
/** where the lobby is looked for: west of the arenas (x >= 6144), clear of the realms */
const LOBBY_ORIGIN_X = -3072
const LOBBY_ORIGIN_Z = -3072

/** the lobby island's middle: the spot near LOBBY_ORIGIN with the lowest land under all of it */
export const lobbyPlace = (seed: number) => {
  let best = { x: LOBBY_ORIGIN_X, z: LOBBY_ORIGIN_Z }
  let bestHi = Infinity
  for (let k = 0; k < 25; k++) {
    const x = LOBBY_ORIGIN_X + (k % 5) * 192
    const z = LOBBY_ORIGIN_Z + Math.floor(k / 5) * 192
    let hi = 0
    for (let dx = -24; dx <= ZONE_X1 + 8; dx += 6) for (let dz = -24; dz <= 24; dz += 6) hi = Math.max(hi, terrainHeight(seed, x + dx, z + dz))
    if (hi < bestHi) {
      bestHi = hi
      best = { x, z }
    }
    // open sea under the whole lobby: nothing better to find
    if (hi < SEA_LEVEL - 3) break
  }
  return best
}

/** (feet x, z) over the lobby island, the bridge or the build zone (with some room round them) */
export const overLobby = (x: number, z: number, lx: number, lz: number) => x > lx - 28 && x < lx + ZONE_X1 + 8 && Math.abs(z - lz - 0.5) < 28

/** (feet) in the build zone, its arch included: free blocks while there */
export const inBuildZone = (x: number, y: number, z: number, lx: number, lz: number) =>
  x >= lx + ZONE_X0 + 0.3 && x < lx + ZONE_X1 + 1 && Math.abs(z - lz - 0.5) < ZONE_HALF + 0.5 && y > LOBBY_Y - 3 && y < LOBBY_Y + ZONE_TOP + 6

/** may the block at (x, y, z) be put down or taken away in the build zone: over its floor, inside its fence */
export const zoneEditable = (x: number, y: number, z: number, lx: number, lz: number) =>
  x >= lx + ZONE_X0 + 2 && x < lx + ZONE_X1 && Math.abs(z - lz) < ZONE_HALF && y > LOBBY_Y && y <= LOBBY_Y + ZONE_TOP

/** a player's spot in the lobby (feet), spread over the plaza round the fountain (rooms/lavaLobby.ts: clear of its rim, lamps and benches) */
export const lobbySpot = (lx: number, lz: number, i: number) => {
  const turn = i * 2.399963
  const r = 4.3 + (i % 4) * 0.7
  return { x: lx + 0.5 + Math.cos(turn) * r, y: LOBBY_Y + 1, z: lz + 0.5 + Math.sin(turn) * r }
}

/** m:ss */
export const clockText = (s: number) => {
  const t = Math.max(0, Math.floor(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}
