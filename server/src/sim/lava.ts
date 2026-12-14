/**
 * Lava Survival: the round rules shared by the server (rooms/lavaMatch.ts runs the match) and the
 * browser (draws the lava, the border and the sidebar from the same numbers).
 *
 * A match is a loop of rounds. Players wait on the lobby island, a patch of grass floating high over
 * the sea (with a bridge to the build zone, where anyone waiting gets free blocks to practise
 * building); the round starts and they are sent to a square of fresh terrain (48 x 48 to 80 x 80,
 * by how many play: arenaHalfFor) with empty hands. They punch trees, mine the ore rocks and shallow veins put in for the round (iron, gold,
 * diamonds, dropped as metal ready to craft: rooms/lavaOres.ts), gear up and build up while the lava
 * climbs from sea level. Fighting opens after a while, then the events come one after another (bounty, double points, hot zone,
 * shrinking border) and at last the final flood, which rises until nobody is left. The last player
 * standing wins; everyone goes back to the lobby for the next round.
 *
 * Each round is played somewhere new in the same seeded world (arenaFor: round n, a spot far east of
 * the last one), so no terrain has to be reset or sent: the browser generates it like any other land.
 * The lobby stays where it is for the whole match (lobbyPlace), far from every arena.
 *
 * The lava is not blocks: it is a level (lavaLevelAt), drawn as one sheet. Anyone whose feet are
 * under it burns (client survival), and the server takes out anyone left deep in it.
 */
import { HEIGHT, SEA_LEVEL } from './constants.ts'
import { BIOME, biomeAt, terrainHeight } from './worldgen.ts'

/** half the arena's side at the start, at its largest (80 x 80: a full room; arenaHalfFor) */
export const ARENA_HALF = 40
/** the border's half side once it has shrunk */
export const BORDER_MIN = 8
/** arenas of following rounds are this far apart (always past every view distance) */
export const ARENA_GAP = 1024
/** where the first arena is looked for (kept clear of the realms at x / z >= 393216) */
const ARENA_ORIGIN_X = 6144
const ARENA_ORIGIN_Z = -6144
/** the flood stops this far over the climb's top (Arena.cap) */
const CAP_OVER_TOP = 10

// ------------------------------------------------------------------ phases and timeline

export const PHASE_LOBBY = 0
export const PHASE_ROUND = 1
export const PHASE_END = 2

/** lobby countdown, once at least MIN_PLAYERS wait */
export const LOBBY_SECONDS = 20
/** a lone player still gets a round after this long (practice against the lava) */
export const LOBBY_SOLO_SECONDS = 30
export const MIN_PLAYERS = 2
/** results on screen before everyone goes up to the next lobby */
export const END_SECONDS = 9

/** seconds into the round */
export const LAVA_START = 25
export const PVP_AT = 150
export const BOUNTY_AT = 210
export const BOUNTY_END = 300
export const DOUBLE_AT = 300
export const DOUBLE_END = 345
export const HOT_AT = 360
export const HOT_END = 420
export const SHRINK_AT = 420
export const SHRINK_END = 540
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
 * the arena of a round: its centre, its half side at the start (sizeArena: by the round's players),
 * the lava's start, the height it climbs to before the flood and the height the flood stops at
 * (nobody can stand over it: the highest block allowed is cap - 2)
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

/** the border's half side at `t` (the arena's own half side until it shrinks) */
export const borderAt = (t: number, half: number = ARENA_HALF) => {
  if (t <= SHRINK_AT) return half
  const f = Math.min(1, (t - SHRINK_AT) / (SHRINK_END - SHRINK_AT))
  return half + (BORDER_MIN - half) * f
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

/** the moments that get a banner, in order (the server announces each once) */
export const ANNOUNCEMENTS: { at: number; title: string; sub: string }[] = [
  { at: LAVA_START, title: 'THE LAVA IS RISING!', sub: 'Gather blocks and build up' },
  { at: PVP_AT, title: 'PVP IS NOW ENABLED!', sub: 'Kills are worth points' },
  { at: BOUNTY_AT, title: 'BOUNTY!', sub: 'The leader is marked: take them down for +3' },
  { at: DOUBLE_AT, title: 'DOUBLE POINTS!', sub: 'Kills are worth 2x for 45 seconds' },
  { at: HOT_AT, title: 'HOT ZONE!', sub: 'Stand in the gold square to earn points' },
  { at: SHRINK_AT, title: 'BORDERS ARE SHRINKING!', sub: 'Stay inside the red wall' },
  { at: FLOOD_AT, title: 'FINAL FLOOD!', sub: 'Build up and survive!' }
]

// ------------------------------------------------------------------ arenas

const WET = new Set<number>([BIOME.ocean, BIOME.beach, BIOME.marsh])

/**
 * The arena of round `n`: the first spot east of round n's origin where the 80 x 80 square is
 * nearly all dry land, not too mountainous. The lava starts at sea level; it climbs to a little
 * over the highest ground before the flood. The same on the server and in the browser.
 */
export const arenaFor = (seed: number, n: number, gen: number): Arena => {
  const ox = ARENA_ORIGIN_X + (n % 180) * ARENA_GAP
  let best: Arena | null = null
  let bestScore = -Infinity
  for (let k = 0; k < 24; k++) {
    const cx = ox + (k % 6) * 160
    const cz = ARENA_ORIGIN_Z + Math.floor(k / 6) * 160
    let dry = 0
    let total = 0
    let hi = 0
    for (let dx = -ARENA_HALF; dx <= ARENA_HALF; dx += 8)
      for (let dz = -ARENA_HALF; dz <= ARENA_HALF; dz += 8) {
        const h = terrainHeight(seed, cx + dx, cz + dz)
        total++
        if (h > SEA_LEVEL + 1 && !WET.has(biomeAt(seed, cx + dx, cz + dz, gen))) dry++
        hi = Math.max(hi, h)
      }
    const dryShare = dry / total
    const rough = Math.max(0, hi - (SEA_LEVEL + 30))
    const score = dryShare * 100 - rough * 3
    if (score > bestScore) {
      bestScore = score
      const top = Math.min(HEIGHT - 32, hi + 5)
      best = { cx, cz, half: ARENA_HALF, base: SEA_LEVEL - 1, top, cap: top + CAP_OVER_TOP }
    }
    if (dryShare >= 0.9 && rough === 0) break
  }
  return best!
}

/**
 * the arena's half side for a round of `players`: fewer players, less land (alone or 2-5: 48 x 48,
 * 6-10: 64 x 64, 11-15: 80 x 80), so a small round still runs into each other
 */
export const arenaHalfFor = (players: number) => (players <= 5 ? 24 : players <= 10 ? 32 : ARENA_HALF)

/**
 * The arena `a` (arenaFor: picked and generated at its largest) cut to `half` round its middle once
 * the round's players are known: the lava climbs to a little over the highest ground inside, the
 * flood stops a little over that. At ARENA_HALF it is arenaFor's own arena.
 */
export const sizeArena = (seed: number, a: Arena, half: number): Arena => {
  let hi = 0
  for (let dx = -half; dx <= half; dx += 8) for (let dz = -half; dz <= half; dz += 8) hi = Math.max(hi, terrainHeight(seed, a.cx + dx, a.cz + dz))
  const top = Math.min(HEIGHT - 32, hi + 5)
  return { ...a, half, top, cap: top + CAP_OVER_TOP }
}

/** inside the border (feet x, z) */
export const insideBorder = (x: number, z: number, cx: number, cz: number, half: number) => Math.abs(x - cx) <= half && Math.abs(z - cz) <= half

/** may the block at (x, y, z) be changed by a player in the round: inside the arena (`half`: its size), under the flood's cap */
export const arenaEditable = (x: number, y: number, z: number, cx: number, cz: number, cap: number, half: number = ARENA_HALF) =>
  // the highest block: standing on it, the feet are still under the capped lava
  y >= 1 && y <= cap - 2 && Math.abs(x + 0.5 - cx) <= half + 1 && Math.abs(z + 0.5 - cz) <= half + 1

/** (x, z) near the arena: its lava and its border are there (players waiting in the lobby are far away) */
export const nearArena = (x: number, z: number, cx: number, cz: number) => Math.abs(x - cx) < ARENA_HALF + 160 && Math.abs(z - cz) < ARENA_HALF + 160

// ------------------------------------------------------------------ the lobby island

/*
 * The lobby is the same for the whole match: a grass island floating just under the clouds (y 112),
 * far from every arena, over the lowest land found (the sea, mostly). A plank bridge leads east from
 * its arch to the build zone, a flat island where everyone waiting gets free blocks to practise
 * building until the round starts (cleared each round). Places below are from the island's middle
 * (lx, lz), which lobbyPlace finds (the server builds it: rooms/lavaLobby.ts).
 */

/** the lobby's grass (the island, the bridge and the build zone's floor are all at this height) */
export const LOBBY_Y = 96
/** the arch on the island's east edge, where the bridge to the build zone starts */
export const ARCH_X = 14
/** the build zone: its west edge (the arch back to the lobby), its east edge, its half width */
export const ZONE_X0 = 30
export const ZONE_X1 = 52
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
export const overLobby = (x: number, z: number, lx: number, lz: number) => x > lx - 26 && x < lx + ZONE_X1 + 8 && Math.abs(z - lz - 0.5) < 26

/** (feet) in the build zone, its arch included: free blocks while there */
export const inBuildZone = (x: number, y: number, z: number, lx: number, lz: number) =>
  x >= lx + ZONE_X0 + 0.3 && x < lx + ZONE_X1 + 1 && Math.abs(z - lz - 0.5) < ZONE_HALF + 0.5 && y > LOBBY_Y - 3 && y < LOBBY_Y + ZONE_TOP + 6

/** may the block at (x, y, z) be put down or taken away in the build zone: over its floor, inside its fence */
export const zoneEditable = (x: number, y: number, z: number, lx: number, lz: number) =>
  x >= lx + ZONE_X0 + 2 && x < lx + ZONE_X1 && Math.abs(z - lz) < ZONE_HALF && y > LOBBY_Y && y <= LOBBY_Y + ZONE_TOP

/** a player's spot in the lobby (feet), spread round the island's middle */
export const lobbySpot = (lx: number, lz: number, i: number) => {
  const turn = i * 2.399963
  const r = 1.5 + (i % 5) * 0.9
  return { x: lx + 0.5 + Math.cos(turn) * r, y: LOBBY_Y + 1, z: lz + 0.5 + Math.sin(turn) * r }
}

/** m:ss */
export const clockText = (s: number) => {
  const t = Math.max(0, Math.floor(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}
