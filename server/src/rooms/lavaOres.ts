/**
 * Lava Survival: the riches of a round's arena, put in by the server while everyone waits in the
 * lobby (rooms/lavaMatch.ts generates the arena's chunks a few per step, then this runs once).
 *
 * An arena is natural land a little over the sea, so most of its stone lies under where the lava
 * starts, and the world's own ores are deeper still (gold and diamonds near the bedrock). Left as it
 * is, there would be nothing worth fighting over to dig before the lava climbs. So each round gets:
 *  - ore rocks: boulders on open ground, seen from far off, specked with coal, iron, gold or (a few
 *    of them) diamonds, their own ore always on top;
 *  - shallow veins: iron, coal, gold and diamonds one to six blocks under the surface, every block of
 *    them over the lava until fighting opens;
 *  - trees, where the land has few (a desert, a glacier): every tool needs sticks and planks, so an
 *    arena without wood would leave everyone with the starter tools all round;
 *  - loot chests on open ground: food, wood, blocks, now and then a weapon, armour or a potion.
 * All of it is ordinary block edits: sent with the arena's chunks, dropped with them once the round is
 * over (lavaMatch.forgetArena). Ore mined in a round drops its metal ready to craft (session.smeltOres).
 */
import { B, LIQUID, LOGS, chestFacing } from '../sim/blocks.ts'
import { CHUNK } from '../sim/constants.ts'
import { WOODS } from '../sim/content/index.ts'
import type { WoodData } from '../sim/content/types.ts'
import { ARENA_HALF, lavaLevelAt, type Arena } from '../sim/lava.ts'
import { hash32, rng } from '../sim/random.ts'
import { buildTree } from '../sim/trees.ts'

/** what the riches need of the world */
export type ArenaWorld = {
  get(x: number, y: number, z: number): number
  put(x: number, y: number, z: number, id: number): void
  /** y of the column's highest solid block (-1: none) */
  top(x: number, z: number): number
  /** the biome's name at (x, z) (sim/worldgen.ts BIOME_NAMES): which tree is planted there */
  biome(x: number, z: number): string
  /** a loot chest was just put at (x, y, z): its contents rolled from `table` */
  stock(x: number, y: number, z: number, table: string): void
}

/**
 * a round's veins on its island (96 x 96): how many of each ore, their size, and how deep under the
 * surface each starts (the user, 2026-12-14: everything quick to find and easy to mine: shallow, a few
 * blocks down at most, as thick on the ground as on the 64 x 64 island before)
 */
const VEINS: { ore: number; count: number; size: [number, number]; depth: [number, number] }[] = [
  { ore: B.iron_ore, count: 200, size: [3, 6], depth: [1, 4] },
  { ore: B.coal_ore, count: 90, size: [4, 7], depth: [1, 3] },
  { ore: B.gold_ore, count: 54, size: [3, 5], depth: [1, 4] },
  { ore: B.diamond_ore, count: 40, size: [2, 4], depth: [2, 5] }
]
/** ore rocks per round, at least this far apart (middle to middle): one in sight from anywhere on the island */
const ROCKS = 58
const ROCK_GAP = 9
/** the kinds of rock (by weight): the ore on top, and each other block's chance of being each ore */
const ROCK_KINDS: { weight: number; main: number; mix: [number, number][] }[] = [
  { weight: 34, main: B.iron_ore, mix: [[B.iron_ore, 0.36], [B.coal_ore, 0.1]] },
  { weight: 20, main: B.coal_ore, mix: [[B.coal_ore, 0.45], [B.iron_ore, 0.1]] },
  { weight: 16, main: B.gold_ore, mix: [[B.gold_ore, 0.3], [B.iron_ore, 0.14]] },
  { weight: 12, main: B.diamond_ore, mix: [[B.diamond_ore, 0.2], [B.iron_ore, 0.14]] },
  { weight: 18, main: B.iron_ore, mix: [[B.iron_ore, 0.16], [B.coal_ore, 0.12], [B.gold_ore, 0.08], [B.diamond_ore, 0.05]] }
]
const KIND_TOTAL = ROCK_KINDS.reduce((a, k) => a + k.weight, 0)

/** what the land is made of: a column's ground is its highest block of these (trees and plants skipped) */
const GROUND = new Set<number>([
  B.grass_block, B.dirt, B.stone, B.sand, B.red_sand, B.gravel, B.sandstone, B.red_sandstone, B.snowy_grass, B.snow_block,
  B.clay, B.mud, B.moss_block, B.granite, B.marble, B.limestone, B.ice, B.packed_ice, B.cobblestone, B.mossy_cobblestone
])
/** what a vein may take the place of (never the surface block itself) */
const HOST = new Set<number>([B.dirt, B.stone, B.sand, B.red_sand, B.gravel, B.sandstone, B.red_sandstone, B.clay, B.mud, B.granite, B.marble, B.limestone])

/**
 * wood: an arena with fewer logs than this (trunks over the ground) gets trees planted until it has
 * them. A full room of 15 needs some 45 logs for its tools alone, and the trees are fought over.
 */
const WOOD_TARGET = 270
/** planted trees: at least this far apart (trunk to trunk), at most this many */
const TREE_GAP = 5
const TREES_MAX = 72
/** the tree planted on a biome's land (sand always gets palms, snow spruces; anything else oaks) */
const BIOME_WOOD: Record<string, string> = {
  glacier: 'spruce', snowy: 'spruce', peaks: 'spruce', mountains: 'spruce', redwood_grove: 'spruce',
  desert: 'palm', canyon: 'palm', beach: 'palm', marsh: 'willow', autumn_forest: 'maple', meadow: 'birch'
}
/** what a planted tree may stand on */
const SOIL = new Set<number>([B.grass_block, B.dirt, B.snowy_grass, B.snow_block, B.sand, B.red_sand, B.moss_block, B.mud])
const WOOD_BY_ID = new Map<string, WoodData>(WOODS.map(w => [w.id, w]))
const woodFor = (biome: string, soil: number) =>
  WOOD_BY_ID.get(soil === B.sand || soil === B.red_sand ? 'palm' : soil === B.snow_block || soil === B.snowy_grass ? 'spruce' : (BIOME_WOOD[biome] ?? 'oak')) ?? WOODS[0]

/** loot chests per round (one for each player of a full room), at least this far apart; what they hold (content/data/loot.ts) */
const CHESTS = 15
const CHEST_GAP = 16
export const ARENA_LOOT = 'chests/lava_arena'

/** the chunks of an island's square (the match generates them ahead, a few per step), which the riches read and write */
export const arenaChunks = (cx: number, cz: number, half: number = ARENA_HALF) => {
  const out: [number, number][] = []
  for (let x = Math.floor((cx - half) / CHUNK); x <= Math.floor((cx + half - 1) / CHUNK); x++)
    for (let z = Math.floor((cz - half) / CHUNK); z <= Math.floor((cz + half - 1) / CHUNK); z++) out.push([x, z])
  return out
}

/**
 * the riches stay over the lava until this far into the round, the middle of the loot time (2 minutes:
 * sim/lava.ts PVP_AT; an island is low land by the sea: kept over the lava until fighting opens it would
 * have little of them; the user, 2026-12-14: everything quick to find)
 */
const RICH_UNTIL = 60
/** the lowest a vein's block (a rock's, a chest's, a planted tree's ground) may be */
export const veinFloor = (a: Arena) => Math.ceil(lavaLevelAt(RICH_UNTIL, a.base, a.top, a.cap)) + 1

const groundAt = (w: ArenaWorld, x: number, z: number) => {
  let y = w.top(x, z)
  for (let n = 0; n < 48 && y > 0; n++, y--) if (GROUND.has(w.get(x, y, z))) return y
  return -1
}

/** Put the round's riches into its arena (its chunks generated already); `salt` picks the round's own layout. */
export const seedArena = (a: Arena, salt: number, w: ArenaWorld) => {
  const r = rng(salt)
  // the square the riches go in: the island's (its coast is inside it, and the lava sea round it is
  // never ground over the lava)
  const side = a.half * 2
  const x0 = a.cx - a.half
  const z0 = a.cz - a.half
  const col = (x: number, z: number) => {
    const i = x - x0
    const j = z - z0
    return i < 0 || j < 0 || i >= side || j >= side ? -1 : j * side + i
  }
  const ground = new Int16Array(side * side)
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) ground[j * side + i] = groundAt(w, x0 + i, z0 + j)
  const floor = veinFloor(a)
  const out = { veins: 0, veinOres: 0, rocks: 0, rockBlocks: 0, logs: 0, trees: 0, treeLogs: 0, chests: 0 }
  /** open, nearly flat ground round (x, z): nothing over it (tree, rock, building) and no water on it */
  const openAround = (x: number, z: number, g: number, rad: number) => {
    for (let dz = -rad; dz <= rad; dz++)
      for (let dx = -rad; dx <= rad; dx++) {
        const c = col(x + dx, z + dz)
        const gg = c < 0 ? -1 : ground[c]
        if (gg < 0 || Math.abs(gg - g) > 1 || w.top(x + dx, z + dz) !== gg || LIQUID[w.get(x + dx, gg + 1, z + dz)]) return false
      }
    return true
  }

  // the veins: a short random walk each, mostly sideways, ore only in place of plain ground under the surface
  const sign = () => (r() < 0.5 ? 1 : -1)
  // (a spot too low for a vein is tried again elsewhere: up to 3 tries a vein)
  for (const v of VEINS)
    for (let n = 0, made = 0, count = v.count; made < count && n < count * 3; n++) {
      const x = x0 + Math.floor(r() * side)
      const z = z0 + Math.floor(r() * side)
      const g = ground[col(x, z)]
      const depth = v.depth[0] + Math.floor(r() * (v.depth[1] - v.depth[0] + 1))
      const size = v.size[0] + Math.floor(r() * (v.size[1] - v.size[0] + 1))
      // low land: only as deep as stays over the lava (none at all where the surface is that low)
      let py = Math.max(g - depth, floor)
      if (g < 0 || py >= g) continue
      let px = x
      let pz = z
      let got = 0
      for (let step = 0; step < size * 3 && got < size; step++) {
        const c = col(px, pz)
        if (c >= 0 && py >= floor && py < ground[c] && HOST.has(w.get(px, py, pz))) {
          w.put(px, py, pz, v.ore)
          got++
        }
        const k = r()
        if (k < 0.3) px += sign()
        else if (k < 0.6) pz += sign()
        else if (k < 0.75) py += sign()
        else {
          px += sign()
          pz += sign()
        }
      }
      if (got) {
        made++
        out.veins++
        out.veinOres += got
      }
    }

  // the trees: the logs already standing, then more trees until there is wood enough (before the rocks,
  // which keep to open ground: never under a crown). Each its biome's kind, on soil over the lava's
  // height when fighting opens, with room round it; leaves only go into air.
  for (let j = 0; j < side; j++)
    for (let i = 0; i < side; i++) {
      const g = ground[j * side + i]
      if (g < 0) continue
      for (let y = w.top(x0 + i, z0 + j); y > g; y--) if (LOGS[w.get(x0 + i, y, z0 + j)]) out.logs++
    }
  const rt = rng(hash32(salt ^ 0x7ee5eed))
  const trunks: [number, number][] = []
  for (let tries = 0; tries < 1000 && out.logs < WOOD_TARGET && out.trees < TREES_MAX; tries++) {
    const x = x0 + 3 + Math.floor(rt() * (side - 6))
    const z = z0 + 3 + Math.floor(rt() * (side - 6))
    const g = ground[col(x, z)]
    if (g < floor || !SOIL.has(w.get(x, g, z))) continue
    if (trunks.some(([tx, tz]) => (tx - x) ** 2 + (tz - z) ** 2 < TREE_GAP * TREE_GAP) || !openAround(x, z, g, 2)) continue
    const wood = woodFor(w.biome(x, z), w.get(x, g, z))
    const height = wood.height[0] + Math.floor(rt() * (wood.height[1] - wood.height[0] + 1))
    let logs = 0
    buildTree(wood, x, g + 1, z, height, hash32(salt ^ Math.imul(x, 73856093) ^ Math.imul(z, 19349663)), (bx, by, bz, id, overwrite) => {
      if (!overwrite && w.get(bx, by, bz) !== B.air) return
      w.put(bx, by, bz, id)
      if (LOGS[id]) logs++
    })
    trunks.push([x, z])
    out.trees++
    out.treeLogs += logs
    out.logs += logs
  }

  // the rocks: a dome of stone on open ground (no tree or building over it, no water, not on a drop),
  // each block maybe an ore of its kind, the kind's own ore on top of the middle
  const pick = (mix: [number, number][]) => {
    const u = r()
    let acc = 0
    for (const [ore, p] of mix) if (u < (acc += p)) return ore
    return r() < 0.18 ? B.cobblestone : B.stone
  }
  const rock = (mx: number, mz: number) => {
    const g0 = ground[col(mx, mz)]
    // low ground: the lava would cover it soon after it starts
    if (g0 < floor) return 0
    const radius = 1.5 + r() * 1.1
    const tall = 2 + Math.floor(r() * 3)
    let u = r() * KIND_TOTAL
    const kind = ROCK_KINDS.find(k => (u -= k.weight) < 0) ?? ROCK_KINDS[0]
    const cols: { x: number; z: number; g: number; top: number }[] = []
    for (let dz = -3; dz <= 3; dz++)
      for (let dx = -3; dx <= 3; dx++) {
        const d = Math.hypot(dx, dz) / (radius + (r() - 0.5) * 0.7)
        if (d > 1) continue
        const x = mx + dx
        const z = mz + dz
        const c = col(x, z)
        const g = c < 0 ? -1 : ground[c]
        if (g < 0 || Math.abs(g - g0) > 2 || w.top(x, z) !== g || LIQUID[w.get(x, g + 1, z)]) return 0
        cols.push({ x, z, g, top: g0 + (dx === 0 && dz === 0 ? tall : Math.max(1, Math.round(tall * Math.pow(1 - d * d, 0.6)))) })
      }
    let blocks = 0
    for (const c of cols)
      for (let y = c.g; y <= c.top; y++) {
        w.put(c.x, y, c.z, pick(kind.mix))
        blocks++
      }
    w.put(mx, g0 + tall, mz, kind.main)
    return blocks
  }
  const placed: [number, number][] = []
  for (let tries = 0; tries < 1400 && out.rocks < ROCKS; tries++) {
    const mx = x0 + 3 + Math.floor(r() * (side - 6))
    const mz = z0 + 3 + Math.floor(r() * (side - 6))
    if (placed.some(([ax, az]) => (ax - mx) ** 2 + (az - mz) ** 2 < ROCK_GAP * ROCK_GAP)) continue
    const blocks = rock(mx, mz)
    if (!blocks) continue
    placed.push([mx, mz])
    out.rocks++
    out.rockBlocks += blocks
  }

  // the loot chests: on open flat ground (never on a rock or under a tree), over the lava until fighting
  // opens, well apart, each facing the arena's middle; the session rolls what is in them
  const rc = rng(hash32(salt ^ 0xc4e57))
  const chests: [number, number][] = []
  for (let tries = 0; tries < 1400 && out.chests < CHESTS; tries++) {
    const x = x0 + 4 + Math.floor(rc() * (side - 8))
    const z = z0 + 4 + Math.floor(rc() * (side - 8))
    const g = ground[col(x, z)]
    if (g < floor || chests.some(([cx, cz]) => (cx - x) ** 2 + (cz - z) ** 2 < CHEST_GAP * CHEST_GAP) || !openAround(x, z, g, 1)) continue
    w.put(x, g + 1, z, chestFacing(x - a.cx, z - a.cz))
    w.stock(x, g + 1, z, ARENA_LOOT)
    chests.push([x, z])
    out.chests++
  }
  return out
}
