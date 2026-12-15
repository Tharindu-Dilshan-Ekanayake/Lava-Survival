/**
 * Lava Survival: the round rules shared by the server (rooms/lavaMatch.ts runs the match) and the
 * browser (draws the lava, the border and the sidebar from the same numbers).
 *
 * A match is a loop of rounds. Players wait on the lobby island, a patch of grass floating high over
 * the sea (with a bridge to the build zone, where anyone waiting gets free blocks to practise
 * building); the round starts and they are sent to an island in a sea of lava (96 x 96, whoever plays)
 * with empty hands. They punch trees, mine the ore rocks and shallow veins put in for the round (iron,
 * gold, diamonds, dropped as metal ready to craft: rooms/lavaOres.ts), gear up and build up while the
 * lava waits in the sea round the island. The round is 15 minutes (the user, 2026-12-15): 3 minutes of looting, then
 * fighting opens with 3 minutes of bounty (PVP_AT), then 3 minutes of double points, then the red zone
 * comes up, a circle a little inside the island's edge, and closes in slowly over about 2 minutes onto
 * the island's high ground (zonesFor), and at last the final flood rises over the island until the
 * round's 15 minutes are up (ROUND_SECONDS: nobody is left over it by then). The island stays dry until
 * that flood (the user, 2026-12-15: the lava filled the island too early; it is to fill only later on). Whoever dies drops all they carry. The last
 * player standing wins; everyone goes back to the lobby for the next round.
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
import { LAVA_HALF, LAVA_STRIPS, islandGround, islandPeak, lavaIsland, terrainHeight } from './worldgen.ts'

/** half the arena's side (96 x 96, every round: the user, 2026-12-14) */
export const ARENA_HALF: number = LAVA_HALF
/** the flood stops this far over Arena.top, a little over the island's highest ground (Arena.cap) */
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

/*
 * seconds into the round. The round's plan (the user, 2026-12-15: a 15 minute round):
 *   0:00  loot (the lava stays in the sea round the island)
 *   3:00  fighting opens, with a bounty on the leader for 3 minutes (a new one after each is claimed)
 *   6:00  double points for 3 minutes: a kill counts as two kills
 *   7:30  the hot zone for a minute, in the double points (the user, 2026-12-15: "hot zone eka 7:30 ta")
 *   9:00  the red zone comes up and closes in slowly, about 2 minutes (ZONE_STAGES)
 *  11:00  the final flood: the lava leaves the sea and fills the island, up to the cap by 15:00
 */
/**
 * the hour a Lava Survival world always shows (late morning: bright, long shadows off): the server's
 * weather and daylight, the browser's sky (main.ts). Only shown: the world's clock itself runs on, so all
 * that is timed by it goes as anywhere else (an arrow's flight to a player, a swing's charge, a shield
 * coming up, a potion wearing off). The clock was held at this hour every tick before 2026-12-15, and an
 * arrow never reached a player (the user: "arrows don't hit players"): its landing never came
 */
export const LAVA_SKY_TIME = 420
/** fighting opens (the user, 2026-12-15: 3 minutes to loot) */
export const PVP_AT = 180
/** the bounty: from when fighting opens, 3 minutes */
export const BOUNTY_AT = PVP_AT
export const BOUNTY_END = BOUNTY_AT + 180
/** double points (the user, 2026-12-15: 3 minutes, and a kill in it counts as two kills) */
export const DOUBLE_AT = BOUNTY_END
export const DOUBLE_END = DOUBLE_AT + 180
/**
 * the hot zone: a gold square, a point every HOT_EVERY seconds to everyone in it, for a minute from 7:30
 * (the user, 2026-12-15; it was off for a while that day, not being in the 15 minute plan; 6:00 to 7:00
 * in the 8:30 round before). Inside the double points, so the fights over it count twice
 */
export const HOT_AT = 450
export const HOT_END = HOT_AT + 60
export const FLOOD_AT = 660
/** the round's whole time: the flood is at the cap by then (the user, 2026-12-15: 15 minutes) */
export const ROUND_SECONDS = 900
/**
 * (the user, 2026-12-14) someone who comes in while a round is on may still join it (on the island, with
 * the starter kit) until half of it is over (7:30 of the 15 minutes); later they may only watch it (and
 * play the next one). They may always watch instead.
 */
export const LATE_JOIN_UNTIL = ROUND_SECONDS / 2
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
 * the arena of a round: its island's middle and half side (by the round's players), the lava's height
 * in the sea round it until the flood, a little over the island's highest ground and the height the
 * flood stops at (nobody can stand over it: the highest block allowed is cap - 2)
 */
export type Arena = { cx: number; cz: number; half: number; base: number; top: number; cap: number }

/**
 * The lava's height (y of its surface, fractional) `t` seconds into the round. It stays in the sea
 * round the island (`base`, under sea level: the island's land dry) until the flood (FLOOD_AT), then
 * rises evenly over the island to `cap` by the round's end (ROUND_SECONDS). (Before 2026-12-15 it
 * climbed from 0:25 and had most of the island under it by the flood: the user, "the island fills with
 * lava too early"; `top`, the island's high ground, is still where the cap is from: Arena.)
 */
export const lavaLevelAt = (t: number, base: number, _top: number, cap: number) => {
  if (t <= FLOOD_AT) return base
  return Math.min(cap, base + ((Math.max(base, cap) - base) * (t - FLOOD_AT)) / (ROUND_SECONDS - FLOOD_AT))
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
  if (t < BOUNTY_END) return { label: 'Bounty', left: BOUNTY_END - t }
  if (t < DOUBLE_AT) return { label: 'x2 points in', left: DOUBLE_AT - t }
  if (t < DOUBLE_END) return { label: 'x2 points', left: DOUBLE_END - t }
  if (t < FLOOD_AT) return { label: 'Final flood in', left: FLOOD_AT - t }
  return null
}

// ------------------------------------------------------------------ the red zone

/*
 * The red zone (the user, 2026-12-14): none while everyone loots and mines (the lava sea is the map's
 * edge then; since 2026-12-15 none until double points end, 9:00). Then (the user, 2026-12-14: a circle,
 * not a square; not in the middle at once but from the island's edge, closing toward the middle step by
 * step): when it comes up it is a circle a little
 * inside the island's coast (the coast and the island's corners red), then it closes in stages, each into
 * a smaller circle inside the last, with a pause between, down to a small final circle before the flood.
 * Where the circles go (the user, the same day: the island's middle is low, and the lava had it, and the
 * final circle with it, long before the flood: toward the high ground instead): onto the island's best
 * high ground, the land that stays over the lava longest (the middle wins a tie), worked out from the last
 * circle back (zonesFor).
 * Outside it hurts (the browser: 2 a second; the server burns down anyone far outside).
 */

/**
 * the zone comes up round the island's edge when double points end, and closes in slowly, stage after
 * stage with no pause, to the final circle about 2 minutes later (the user, 2026-12-15)
 */
export const ZONE_AT = DOUBLE_END
/** each stage: closing from `from` to `to` seconds into a safe circle of radius `share` of the island's half side */
export const ZONE_STAGES: readonly { from: number; to: number; share: number }[] = [
  // (the user, 2026-12-15: a bigger safe zone; radii 36, 28, 20, 12 on the 96 island: they were 30, 19, 11, 5)
  { from: ZONE_AT + 5, to: ZONE_AT + 35, share: 0.75 },
  { from: ZONE_AT + 35, to: ZONE_AT + 65, share: 0.58 },
  { from: ZONE_AT + 65, to: ZONE_AT + 90, share: 0.42 },
  { from: ZONE_AT + 90, to: ZONE_AT + 105, share: 0.25 }
]
/** the red zone's last circle is reached */
const FINAL_ZONE_AT = ZONE_AT + 105

/** the moments that get a banner, in order (the server announces each once; the red zone's: when it comes up and when it reaches its last circle) */
export const ANNOUNCEMENTS: { at: number; title: string; sub: string }[] = [
  // (the bounty starts with the fighting: rooms/lavaMatch.ts marks the leader on this one)
  { at: PVP_AT, title: 'PVP IS NOW ENABLED!', sub: `Bounty for 3 minutes: the leader is marked, take them down for +${POINTS_BOUNTY}` },
  { at: DOUBLE_AT, title: 'DOUBLE POINTS!', sub: 'For 3 minutes every kill counts as 2 kills' },
  // (rooms/lavaMatch.ts puts the gold square down on this one)
  { at: HOT_AT, title: 'HOT ZONE!', sub: `Stand in the gold square: +${POINTS_HOT} point every ${HOT_EVERY} s` },
  { at: ZONE_AT, title: 'RED ZONE CLOSING!', sub: 'It closes in slowly: stay inside the white wall' },
  { at: FINAL_ZONE_AT, title: 'FINAL ZONE!', sub: 'The last safe spot: hold it' },
  { at: FLOOD_AT, title: 'FINAL FLOOD!', sub: 'The lava floods up: build high and survive!' }
]
/** the first circle stands this far inside the island's half side (on the 96 island: radius 42) */
export const ZONE_EDGE_IN = 6
/** the final circle's smallest radius (12: about 24 blocks across; the user, 2026-12-15: a bigger safe zone; it was 5) */
export const ZONE_MIN = 12

/** a zone: a circle, its middle (x, z: block edges) and radius */
export type Zone = { x: number; z: number; r: number }

/** the columns inside a circle of radius r round a block edge, as (dx, dz) pairs (made once a radius) */
const discs = new Map<number, Int8Array>()
const discOf = (r: number) => {
  let disc = discs.get(r)
  if (disc) return disc
  const at: number[] = []
  const n = Math.ceil(r)
  for (let j = -n; j < n; j++) for (let i = -n; i < n; i++) if ((i + 0.5) ** 2 + (j + 0.5) ** 2 <= r * r) at.push(i, j)
  disc = Int8Array.from(at)
  discs.set(r, disc)
  return disc
}

/**
 * The round's zones: [0] a little inside the island's edge, then each stage's safe circle, each inside
 * the one before. They go to the high ground: the last stage's circle first, where the most of its land
 * is still over the lava when the flood comes (then the highest ground; then the nearest the island's
 * middle); then each stage before it, round the next one, where the most of its land is still over the
 * lava when it is left (the next stage closing in). The same on the server and in the browser (from the
 * seed and the round's island and lava); worked out once a round (a few milliseconds).
 */
export const zonesFor = (seed: number, a: { cx: number; cz: number; half: number; base: number; top: number; cap: number }): Zone[] => {
  const n = ZONE_STAGES.length
  const r0 = Math.max(ZONE_MIN + n + 2, a.half - ZONE_EDGE_IN)
  const radii = [r0]
  // (each stage a little smaller than the last on the smallest island too)
  for (let k = 1; k <= n; k++) radii.push(Math.max(ZONE_MIN + n - k, Math.round(a.half * ZONE_STAGES[k - 1].share)))
  // the ground in the first circle's square
  const side = 2 * r0 + 2
  const x0 = a.cx - r0 - 1
  const z0 = a.cz - r0 - 1
  const ground = new Int16Array(side * side)
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) ground[j * side + i] = islandGround(seed, a, x0 + i, z0 + j)
  // a circle's land over the lava (dry) and its highest ground (hi)
  let dry = 0
  let hi = 0
  const measure = (cx: number, cz: number, disc: Int8Array, level: number) => {
    dry = 0
    hi = -1
    for (let q = 0; q < disc.length; q += 2) {
      const i = cx + disc[q] - x0
      const j = cz + disc[q + 1] - z0
      if (i < 0 || j < 0 || i >= side || j >= side) continue
      const g = ground[j * side + i]
      if (g < 0) continue
      if (g + 1 > level) dry++
      if (g > hi) hi = g
    }
  }
  const zones: Zone[] = new Array(n + 1)
  zones[0] = { x: a.cx, z: a.cz, r: r0 }
  for (let k = n; k >= 1; k--) {
    const r = radii[k]
    const disc = discOf(r)
    // the lava when the circle is left: the next stage closing in (the last: the flood)
    const level = lavaLevelAt(k < n ? ZONE_STAGES[k].from : FLOOD_AT, a.base, a.top, a.cap)
    // inside the first circle; round the next one (it inside this)
    const reach = r0 - r
    const next = k < n ? zones[k + 1] : null
    const round = next ? r - next.r : 0
    const xa = next ? Math.floor(next.x - round) : a.cx - reach
    const xb = next ? Math.ceil(next.x + round) : a.cx + reach
    const za = next ? Math.floor(next.z - round) : a.cz - reach
    const zb = next ? Math.ceil(next.z + round) : a.cz + reach
    let best: Zone | null = null
    let bestDry = -1
    let bestHi = -1
    let bestMid = Infinity
    // (the final circle, looked for all over the first one: every other block edge, a quarter of the work; a
    // block either way is little to a circle 24 across. The others look only round the next one: every edge)
    const step = !next && r >= 10 ? 2 : 1
    for (let cz = za; cz <= zb; cz += step)
      for (let cx = xa; cx <= xb; cx += step) {
        const mid = (cx - a.cx) ** 2 + (cz - a.cz) ** 2
        if (mid > reach * reach || (next && (cx - next.x) ** 2 + (cz - next.z) ** 2 > round * round)) continue
        measure(cx, cz, disc, level)
        if (dry > bestDry || (dry === bestDry && (hi > bestHi || (hi === bestHi && mid < bestMid)))) {
          bestDry = dry
          bestHi = hi
          bestMid = mid
          best = { x: cx, z: cz, r }
        }
      }
    if (!best && next) {
      // (no block edge fits both: the point on the way from the next one's middle toward the island's)
      const d = Math.hypot(a.cx - next.x, a.cz - next.z) || 1
      best = { x: next.x + ((a.cx - next.x) * round) / d, z: next.z + ((a.cz - next.z) * round) / d, r }
    }
    zones[k] = best ?? { x: a.cx, z: a.cz, r }
  }
  return zones
}

/** (x, z) inside the zone's circle, or within `extra` of it */
export const insideZone = (x: number, z: number, zone: Zone, extra = 0) => {
  const dx = x - zone.x
  const dz = z - zone.z
  const r = Math.max(0, zone.r + extra)
  return dx * dx + dz * dz <= r * r
}

/** a random spot (block column) inside the circle, `inset` from its edge (into `out`) */
export const spotInZone = (zone: Zone, inset: number, out: { x: number; z: number }) => {
  const r = Math.max(0.5, zone.r - inset) * Math.sqrt(Math.random())
  const ang = Math.random() * Math.PI * 2
  out.x = Math.floor(zone.x + Math.cos(ang) * r)
  out.z = Math.floor(zone.z + Math.sin(ang) * r)
  return out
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
      out.r = a.r + (b.r - a.r) * f
      return out
    }
  }
  const z = zones[k]
  out.x = z.x
  out.z = z.z
  out.r = z.r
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

/**
 * the sidebar's line for the hot zone (in the row the red zone has later; the next event's row says the
 * double points it comes in): from the double points on, when it comes and when it ends; else null
 */
export const hotLine = (t: number): { label: string; left: number } | null => {
  if (t >= DOUBLE_AT && t < HOT_AT) return { label: 'Hot zone in', left: HOT_AT - t }
  if (hotOn(t)) return { label: 'Hot zone', left: HOT_END - t }
  return null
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
 * The arena of round `n`: its island (sim/worldgen.ts lavaIsland, in strip n). The lava waits just
 * under sea level until the flood, then floods up to CAP_OVER_TOP over `top`, a little over the island's
 * highest ground (islandPeak: its real land, not the rougher hi the island was chosen by). The same on
 * the server and in the browser.
 */
export const arenaFor = (seed: number, n: number): Arena => {
  const isle = lavaIsland(seed, n % LAVA_STRIPS)
  const top = Math.min(HEIGHT - 32, islandPeak(seed, isle) + 5)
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
