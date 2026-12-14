/**
 * Lava Survival: one room's match (the rules and timings are in sim/lava.ts).
 *
 * The room (WorldRoom, a world of mode 'lava') hands every player event here: a join, a death, a
 * leave, and each simulation step. The match keeps who is in the round, the points and the events,
 * mirrors what everyone sees into the room state (state.lava), and moves players between the lobby
 * island (built once, rooms/lavaLobby.ts) and the round's arena. Players waiting in the lobby may
 * build in its build zone only, with blocks given there (taken back when they walk out of it).
 * Meanwhile the next round's island is generated (96 x 96 every round: sim/worldgen.ts lavaIsland); as
 * the round starts it gets its riches (ore rocks, shallow veins, trees where wood is short, loot chests:
 * rooms/lavaOres.ts) and its red zone's stages (sim/lava.ts zonesFor).
 *
 * Messages to players:
 * - lava_go { x, y, z, to }   stand here (feet), back at full health: to 'arena' (the round starts) or 'lobby'
 * - lava_banner { title, sub } a big line across the screen
 * - lava_out { place, of, by } the player is out of the round (by: who took them out, '' = the lava)
 * - lava_end { winner, points, place, of, mine, kills } the round is over
 * - lava_point { n, why }     points just earned
 * - lava_burn {}              left deep in the lava: the browser burns the player down now
 */
import type { Client } from 'colyseus'
import { EYE_HEIGHT } from '../sim/constants.ts'
import type { GameSession } from '../sim/session.ts'
import type Inventory from '../sim/inventory.ts'
import { HOTBAR_SIZE } from '../sim/inventory.ts'
import { parseEditKey, type VoxelWorld } from '../sim/voxel.ts'
import { BIOME_NAMES, biomeAt } from '../sim/worldgen.ts'
import {
  ANNOUNCEMENTS,
  ARENA_HALF,
  BOUNTY_AT,
  END_SECONDS,
  HOT_AT,
  HOT_EVERY,
  HOT_HALF,
  LOBBY_SECONDS,
  LOBBY_SOLO_SECONDS,
  LOBBY_Y,
  MIN_PLAYERS,
  PHASE_END,
  PHASE_LOBBY,
  PHASE_ROUND,
  POINTS_BOUNTY,
  POINTS_HOT,
  POINTS_KILL,
  POINTS_WIN,
  PVP_AT,
  arenaEditable,
  arenaFor,
  clockText,
  bountyOn,
  doubleOn,
  hotOn,
  inBuildZone,
  insideBorder,
  lavaLevelAt,
  lobbyPlace,
  lobbySpot,
  overLobby,
  pvpOn,
  zoneAt,
  zoneEditable,
  zonesFor,
  type Arena,
  type Zone
} from '../sim/lava.ts'
import { hash32 } from '../sim/random.ts'
import { buildLobby, clearZone } from './lavaLobby.ts'
import { arenaChunks, seedArena } from './lavaOres.ts'
import type { WorldState } from './schema/WorldState.ts'

/** what the match needs of the room */
export type LavaHost = {
  state: WorldState
  world: VoxelWorld
  session: GameSession
  seed: number
  gen: number
  clients(): Client[]
  inventory(id: string): Inventory | null
  nameOf(id: string): string
  /** the player's inventory changed on the server: send it */
  invChanged(id: string): void
  /** where the player comes back after a death (and is told so) */
  setSpawn(id: string, at: { x: number; y: number; z: number }): void
  chat(text: string): void
}

/** server's own lava check: feet this deep for this long, and the browser is told to burn them down */
const DEEP = 2.5
const DEEP_SECONDS = 2
/** the same, this far outside the red zone (the browser hurts the player from its edge), or off the island's square */
const ZONE_SLACK = 6
const ISLAND_SLACK = 12
/** the round ends anyway this long after the lava reached its cap (nobody can stand above it) */
const CAP_GRACE = 25
/** the build zone is cleared this far into a round (everyone has left the lobby by then) */
const ZONE_CLEAR_AT = 4
/** what everyone gets in the build zone: a stack of each, topped up while they are there */
const KIT = ['grass_block', 'oak_planks', 'cobblestone', 'stone_bricks', 'oak_log', 'glass', 'sandstone', 'bricks', 'dirt']
const KIT_STACK = 64
const KIT_REFILL = 32
/**
 * what everyone starts a round with: the loot time's first tools (the pickaxe in hand: mining comes
 * first) and some food (hunger falls through a round, and health only comes back on a full stomach)
 */
const STARTER: [string, number][] = [
  ['wooden_sword', 1],
  ['wooden_pickaxe', 1],
  ['bread', 5]
]
/** the build zone's banner shows again only after this long (walking in and out does not repeat it) */
const ZONE_NOTE_MS = 20_000
/** the next arena's chunks generated per step while everyone waits (its riches go in as the round starts) */
const SEED_CHUNKS_PER_STEP = 2

export class LavaMatch {
  constructor(private host: LavaHost) {}

  private get ls() {
    return this.host.state.lava
  }
  private phase = PHASE_LOBBY
  /** seconds into the round / the results */
  private t = 0
  /** lobby countdown (null: nobody waits) */
  private lobbyLeft: number | null = null
  private arena: Arena = { cx: 0, cz: 0, half: ARENA_HALF, base: 0, top: 0, cap: 0 }
  /** the lobby island's middle (the same for the whole match) */
  private lobby = { x: 0, z: 0 }
  /** players in the build zone now (they hold its blocks) */
  private inZone = new Set<string>()
  private zoneTimer = 0
  private zoneNoteAt = new Map<string, number>()
  /** this round's clear of the build zone is done */
  private zoneCleared = false
  private round = 0
  /** in the round and not out yet */
  private alive = new Set<string>()
  /** everyone who started this round (session id -> name), for the board and the places */
  private entrants = new Map<string, string>()
  private points = new Map<string, number>()
  private kills = new Map<string, number>()
  /** next announcement (index into ANNOUNCEMENTS) */
  private nextNote = 0
  private hotTimer = 0
  private deepFor = new Map<string, number>()
  private capAt = -1
  private boardSent = ''
  /** the next arena's chunks still to generate (a few per step in the lobby) */
  private seeding: { chunks: [number, number][]; next: number } | null = null
  /** the round's red zone: its stages (sim/lava.ts zonesFor) and where it is now (filled in place) */
  private zones: Zone[] = []
  private zoneNow: Zone = { x: 0, z: 0, half: 0 }

  /** the room just opened: the lobby island (once), then the first arena */
  start() {
    this.lobby = lobbyPlace(this.host.seed)
    const ls = this.ls
    ls.lx = this.lobby.x
    ls.lz = this.lobby.z
    ls.ly = LOBBY_Y
    const s = this.host.session
    buildLobby(this.lobby.x, this.lobby.z, { put: (x, y, z, id) => s.putBlock(x, y, z, id) })
    this.prepare()
  }

  /** a player came in: they wait on the lobby island (a round already going: until the next one, the build zone theirs) */
  joined(id: string) {
    const inv = this.host.inventory(id)
    if (inv) {
      inv.takeEverything()
      inv.xp = 0
      inv.changed()
    }
    this.publish()
    return this.lobbyFor(id)
  }

  /** where a player stands in the lobby */
  lobbyFor(id: string) {
    let i = 0
    for (const c of this.host.clients()) {
      if (c.sessionId === id) break
      i++
    }
    return lobbySpot(this.lobby.x, this.lobby.z, i)
  }

  left(id: string) {
    if (this.alive.delete(id)) this.afterLoss()
    this.deepFor.delete(id)
    this.inZone.delete(id)
    this.zoneNoteAt.delete(id)
    this.publish()
  }

  /** may this player be hit by another now (the session's PvP gate) */
  canHit(id: string) {
    return this.phase === PHASE_ROUND && pvpOn(this.t) && this.alive.has(id)
  }

  /** may this player change this block: in the round, the arena; waiting in the lobby, the build zone */
  canEdit(id: string, x: number, y: number, z: number) {
    if (this.alive.has(id)) return this.phase === PHASE_ROUND && arenaEditable(x, y, z, this.arena.cx, this.arena.cz, this.arena.cap, this.arena.half)
    return zoneEditable(x, y, z, this.lobby.x, this.lobby.z)
  }

  /** a block broken here drops nothing (the build zone: its blocks are free) */
  noDrops(x: number, y: number, z: number) {
    return zoneEditable(x, y, z, this.lobby.x, this.lobby.z)
  }

  /** a player died (their own browser says so); killer: who hit them last (null: the lava, a fall...) */
  died(id: string, killer: string | null) {
    if (!this.alive.delete(id)) return
    this.deepFor.delete(id)
    const place = this.alive.size + 1
    const of = this.entrants.size
    let by = ''
    if (killer && killer !== id && this.alive.has(killer)) {
      by = this.host.nameOf(killer)
      let n = POINTS_KILL * (doubleOn(this.t) ? 2 : 1)
      let why = doubleOn(this.t) ? 'Kill x2' : 'Kill'
      if (this.ls.bounty === id) {
        n += POINTS_BOUNTY
        why = 'Bounty claimed'
        this.host.chat(`${by} claimed the bounty on ${this.host.nameOf(id)}!`)
      }
      this.give(killer, n, why)
      this.kills.set(killer, (this.kills.get(killer) ?? 0) + 1)
    }
    if (this.ls.bounty === id) this.ls.bounty = ''
    this.send(id, 'lava_out', { place, of, by })
    this.host.setSpawn(id, this.lobbyFor(id))
    this.afterLoss()
    this.publish()
  }

  /** each simulation step */
  tick(dt: number) {
    const ls = this.ls
    // (everyone not in the round: kept on the lobby, given blocks in its build zone)
    this.keepOnLobby(dt)
    this.zoneTick(dt)
    if (this.phase === PHASE_LOBBY) {
      if (this.seeding) this.seedStep(SEED_CHUNKS_PER_STEP)
      const n = this.host.clients().length
      if (n === 0) this.lobbyLeft = null
      else {
        if (this.lobbyLeft === null) this.lobbyLeft = n >= MIN_PLAYERS ? LOBBY_SECONDS : LOBBY_SOLO_SECONDS
        else if (n >= MIN_PLAYERS && this.lobbyLeft > LOBBY_SECONDS) this.lobbyLeft = LOBBY_SECONDS
        this.lobbyLeft -= dt
        if (this.lobbyLeft <= 0) {
          this.lobbyLeft = null
          this.begin()
          return
        }
      }
      ls.clock = this.lobbyLeft ?? -1
      return
    }
    this.t += dt
    ls.clock = this.t
    if (this.phase === PHASE_END) {
      if (this.t >= END_SECONDS) this.prepare()
      return
    }
    this.roundTick(dt)
  }

  // ---------------------------------------------------------------- the round

  private roundTick(dt: number) {
    const t = this.t
    const ls = this.ls
    // the banners, each once
    while (this.nextNote < ANNOUNCEMENTS.length && t >= ANNOUNCEMENTS[this.nextNote].at) {
      const a = ANNOUNCEMENTS[this.nextNote++]
      this.broadcast('lava_banner', { title: a.title, sub: a.sub })
      if (a.at === BOUNTY_AT) this.pickBounty()
      if (a.at === HOT_AT) this.pickHotZone()
    }
    if (ls.bounty && (!bountyOn(t) || !this.alive.has(ls.bounty))) ls.bounty = ''
    // the build zone back to its bare floor for the next lobby (everyone near it is told, few or none by now)
    if (!this.zoneCleared && t >= ZONE_CLEAR_AT) {
      this.zoneCleared = true
      const s = this.host.session
      clearZone(this.lobby.x, this.lobby.z, (x, y, z) => this.host.world.getBlock(x, y, z), (x, y, z, id) => s.putBlock(x, y, z, id))
    }
    const level = lavaLevelAt(t, this.arena.base, this.arena.top, this.arena.cap)
    const zone = zoneAt(t, this.zones, this.zoneNow)
    const a = this.arena
    // the hot zone: a point every HOT_EVERY seconds to everyone standing in it
    if (hotOn(t)) {
      this.hotTimer += dt
      if (this.hotTimer >= HOT_EVERY) {
        this.hotTimer -= HOT_EVERY
        for (const id of this.alive) {
          const p = this.host.state.players.get(id)
          if (p && !p.dead && Math.abs(p.x - ls.hx - 0.5) <= HOT_HALF + 0.5 && Math.abs(p.z - ls.hz - 0.5) <= HOT_HALF + 0.5) this.give(id, POINTS_HOT, 'Hot zone')
        }
      }
    }
    // the server's own check: deep in the lava (the sea round the island too), far outside the red zone
    // or off the island's square, for a while: burnt down
    for (const id of this.alive) {
      const p = this.host.state.players.get(id)
      if (!p || p.dead) continue
      const feet = p.y - EYE_HEIGHT
      const lost =
        feet < level - DEEP ||
        !insideBorder(p.x, p.z, a.cx, a.cz, a.half + ISLAND_SLACK) ||
        (zone !== null && !insideBorder(p.x, p.z, zone.x, zone.z, zone.half + ZONE_SLACK))
      const d = lost ? (this.deepFor.get(id) ?? 0) + dt : 0
      this.deepFor.set(id, d)
      if (d >= DEEP_SECONDS) {
        this.deepFor.set(id, -3)
        this.send(id, 'lava_burn', {})
      }
    }
    if (level >= this.arena.cap && this.capAt < 0) this.capAt = t
    if (this.capAt >= 0 && t - this.capAt > CAP_GRACE) this.finish()
  }

  private lobbyCheck = 0
  /**
   * players not in the round who got off the lobby (fell off the island): put back up, once a second
   * (their browser does it at once: this is the server's own check)
   */
  private keepOnLobby(dt: number) {
    if ((this.lobbyCheck -= dt) > 0) return
    this.lobbyCheck = 1
    for (const c of this.host.clients()) {
      const id = c.sessionId
      if (this.alive.has(id)) continue
      const p = this.host.state.players.get(id)
      if (!p || p.dead) continue
      const feet = p.y - EYE_HEIGHT
      if (feet < LOBBY_Y - 12 || !overLobby(p.x, p.z, this.lobby.x, this.lobby.z)) this.goTo(id, this.lobbyFor(id), 'lobby')
    }
  }

  /**
   * The build zone (4 times a second): a player waiting in the lobby who walks in gets a stack of each
   * of its blocks (topped up while there; what is broken there drops nothing), and gives them all back
   * on walking out. Players in the round are never in it (begin empties it).
   */
  private zoneTick(dt: number) {
    if ((this.zoneTimer -= dt) > 0) return
    this.zoneTimer = 0.25
    const { x: lx, z: lz } = this.lobby
    for (const c of this.host.clients()) {
      const id = c.sessionId
      const p = this.host.state.players.get(id)
      const here = !!p && !p.dead && !this.alive.has(id) && inBuildZone(p.x, p.y - EYE_HEIGHT, p.z, lx, lz)
      if (here) {
        if (!this.inZone.has(id)) {
          this.inZone.add(id)
          const now = Date.now()
          if (now - (this.zoneNoteAt.get(id) ?? 0) > ZONE_NOTE_MS) {
            this.zoneNoteAt.set(id, now)
            this.send(id, 'lava_banner', { title: 'BUILD ZONE', sub: 'Free blocks! Practise building until the round starts' })
          }
        }
        this.fillKit(id)
      } else if (this.inZone.delete(id)) this.emptyHands(id)
    }
  }

  /** top the build zone's blocks up to a stack each */
  private fillKit(id: string) {
    const inv = this.host.inventory(id)
    if (!inv) return
    let added = false
    for (const name of KIT) {
      const n = inv.count(name)
      if (n < KIT_REFILL && inv.add(name, KIT_STACK - n) < KIT_STACK - n) added = true
    }
    if (added) this.host.invChanged(id)
  }

  /** a round's first tools, the pickaxe in hand */
  private starterKit(id: string) {
    const inv = this.host.inventory(id)
    if (!inv) return
    for (const [item, n] of STARTER) inv.add(item, n)
    const pick = inv.slots.findIndex(s => s?.id === 'wooden_pickaxe')
    if (pick >= 0 && pick < HOTBAR_SIZE) inv.selected = pick
    this.host.invChanged(id)
  }

  /** everything the player carries is gone (into a round, out of the build zone, back to the lobby) */
  private emptyHands(id: string) {
    const inv = this.host.inventory(id)
    if (!inv) return
    inv.takeEverything()
    inv.xp = 0
    this.host.invChanged(id)
  }

  /**
   * send a player somewhere (feet) at full health: their browser is told, and their place on the server
   * is set at once (the land they ask for there is sent straight away, and they are not sent again)
   */
  private goTo(id: string, at: { x: number; y: number; z: number }, to: 'arena' | 'lobby') {
    const p = this.host.state.players.get(id)
    if (p) {
      p.x = at.x
      p.y = at.y + EYE_HEIGHT
      p.z = at.z
    }
    this.send(id, 'lava_go', { ...at, to })
  }

  /** someone is out (or left): is the round over? */
  private afterLoss() {
    if (this.phase !== PHASE_ROUND) return
    const solo = this.entrants.size < MIN_PLAYERS
    if (this.alive.size === 0 || (!solo && this.alive.size <= 1)) this.finish()
  }

  private begin() {
    const clients = this.host.clients()
    if (!clients.length) return
    // the island's land is generated (long before the countdown ends, as a rule); now its riches and
    // its red zone, before anyone gets there
    if (this.seeding) this.seedStep(Infinity)
    this.round++
    this.arena = arenaFor(this.host.seed, this.round)
    this.zones = zonesFor(this.host.seed, this.arena, this.round)
    this.fillArena()
    this.phase = PHASE_ROUND
    this.t = 0
    this.nextNote = 0
    this.hotTimer = 0
    this.capAt = -1
    this.alive.clear()
    this.entrants.clear()
    this.points.clear()
    this.kills.clear()
    this.deepFor.clear()
    // (the build zone's blocks stay behind: everyone starts with empty hands)
    this.inZone.clear()
    this.zoneCleared = false
    const spots = this.arenaSpots(clients.length)
    clients.forEach((c, i) => {
      const id = c.sessionId
      this.alive.add(id)
      this.entrants.set(id, this.host.nameOf(id))
      this.points.set(id, 0)
      this.emptyHands(id)
      this.starterKit(id)
      const at = spots[i % spots.length]
      this.host.setSpawn(id, this.lobbyFor(id))
      this.host.session.playerSpawned(id, at.x, at.z)
      this.goTo(id, at, 'arena')
    })
    const ls = this.ls
    ls.phase = PHASE_ROUND
    ls.round = this.round
    ls.cx = this.arena.cx
    ls.cz = this.arena.cz
    ls.base = this.arena.base
    ls.half = this.arena.half
    ls.top = this.arena.top
    ls.cap = this.arena.cap
    ls.hx = this.arena.cx
    ls.hz = this.arena.cz
    ls.bounty = ''
    this.broadcast('lava_banner', { title: `ROUND ${this.round}`, sub: `Loot time! Raid the chests, mine the ore rocks, Quick Craft your gear. PvP at ${clockText(PVP_AT)}!` })
    this.publish()
  }

  /** the round is over: the winner, everyone's results, then the next lobby */
  private finish() {
    if (this.phase !== PHASE_ROUND) return
    // the winner: the one left standing (several at the cap: the most points)
    let winner = ''
    let best = -1
    for (const id of this.alive) {
      const pts = this.points.get(id) ?? 0
      if (pts > best) {
        best = pts
        winner = id
      }
    }
    if (winner) this.give(winner, POINTS_WIN, 'Winner')
    const winnerName = winner ? this.host.nameOf(winner) : ''
    const winnerPts = winner ? this.points.get(winner) ?? 0 : 0
    for (const c of this.host.clients()) {
      const id = c.sessionId
      if (!this.entrants.has(id)) {
        this.send(id, 'lava_end', { winner: winnerName, points: winnerPts, place: 0, of: this.entrants.size, mine: 0, kills: 0 })
        continue
      }
      const place = id === winner ? 1 : this.placeOf(id)
      this.send(id, 'lava_end', { winner: winnerName, points: winnerPts, place, of: this.entrants.size, mine: this.points.get(id) ?? 0, kills: this.kills.get(id) ?? 0 })
    }
    if (winnerName) this.host.chat(`${winnerName} won round ${this.round} with ${winnerPts} points!`)
    this.phase = PHASE_END
    this.t = 0
    this.ls.phase = PHASE_END
    this.ls.bounty = ''
    this.publish()
  }

  /** places of the players already out: kept as they went out */
  private places = new Map<string, number>()
  private placeOf(id: string) {
    return this.places.get(id) ?? this.entrants.size
  }

  /** the next arena is chosen; everyone goes back to the lobby with empty hands */
  private prepare() {
    this.phase = PHASE_LOBBY
    this.t = 0
    this.lobbyLeft = null
    this.alive.clear()
    this.places.clear()
    this.inZone.clear()
    const next = this.round + 1
    // the last round's island, its land and edits, is dropped: nobody goes back there
    this.forgetArena()
    // the next round's island
    this.arena = arenaFor(this.host.seed, next)
    this.zones = []
    this.seeding = { chunks: arenaChunks(this.arena.cx, this.arena.cz, this.arena.half), next: 0 }
    const ls = this.ls
    ls.phase = PHASE_LOBBY
    ls.round = this.round
    ls.clock = -1
    ls.cx = this.arena.cx
    ls.cz = this.arena.cz
    ls.base = this.arena.base
    ls.top = this.arena.top
    ls.cap = this.arena.cap
    ls.half = this.arena.half
    ls.bounty = ''
    ls.hx = this.arena.cx
    ls.hz = this.arena.cz
    for (const c of this.host.clients()) {
      const id = c.sessionId
      this.emptyHands(id)
      const at = this.lobbyFor(id)
      this.host.setSpawn(id, at)
      this.goTo(id, at, 'lobby')
    }
    this.publish()
  }

  /** the next arena's land: up to `n` more of its chunks generated (its riches go in as the round starts: fillArena) */
  private seedStep(n: number) {
    const job = this.seeding
    if (!job) return
    const w = this.host.world
    for (let k = 0; k < n && job.next < job.chunks.length; k++) {
      const [x, z] = job.chunks[job.next++]
      w.getChunk(x, z)
    }
    if (job.next >= job.chunks.length) this.seeding = null
  }

  /**
   * the round's riches into its arena (rooms/lavaOres.ts): ore rocks, veins, trees where wood is short,
   * loot chests. One go (some 4,000 blocks, under 200 ms) as the round starts: hidden by everyone's move
   * to the island, and nobody is there yet
   */
  private fillArena() {
    const w = this.host.world
    const s = this.host.session
    const { seed, gen } = this.host
    // the round's own layout
    const salt = hash32((Math.floor(seed * 4294967296) >>> 0) ^ Math.imul(this.round, 0x9e3779b9))
    seedArena(this.arena, salt, {
      get: (x, y, z) => w.getBlock(x, y, z),
      put: (x, y, z, id) => s.putBlock(x, y, z, id),
      top: (x, z) => w.topY(x, z),
      biome: (x, z) => BIOME_NAMES[biomeAt(seed, x, z, gen)],
      stock: (x, y, z, table) => s.stockChest(x, y, z, table)
    })
  }

  /** drop the chunks (and their edits) of the last round's island: memory stays flat round after round */
  private forgetArena() {
    if (this.round === 0) return
    const { cx, cz, half } = arenaFor(this.host.seed, this.round)
    const w = this.host.world
    const r = half + 32
    const x0 = Math.floor((cx - r) / 16)
    const x1 = Math.floor((cx + r) / 16)
    const z0 = Math.floor((cz - r) / 16)
    const z1 = Math.floor((cz + r) / 16)
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) {
        w.dropChunkEdits(x, z)
        w.removeChunk(x, z)
      }
    // and what the chests there held (the loot chests, the players' own): their blocks went with the edits
    const chests = this.host.session.chests.chests
    for (const key of [...chests.keys()]) {
      if (key[0] === 'c') continue
      const [x, , z] = parseEditKey(key)
      const kx = Math.floor(x / 16)
      const kz = Math.floor(z / 16)
      if (kx >= x0 && kx <= x1 && kz >= z0 && kz <= z1) chests.delete(key)
    }
  }

  /** spread start spots over the arena, on the ground (trees and all) */
  private arenaSpots(n: number) {
    const { cx, cz } = this.arena
    const out: { x: number; y: number; z: number }[] = []
    const ring = Math.min(this.arena.half - 8, 14 + n * 2)
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4
      const r = ring * (0.7 + Math.random() * 0.3)
      const x = Math.floor(cx + Math.cos(a) * r)
      const z = Math.floor(cz + Math.sin(a) * r)
      const top = this.host.world.topY(x, z)
      out.push({ x: x + 0.5, y: Math.max(top, this.arena.base) + 1, z: z + 0.5 })
    }
    return out
  }

  private pickBounty() {
    let best = -1
    let pick: string[] = []
    for (const id of this.alive) {
      const p = this.points.get(id) ?? 0
      if (p > best) {
        best = p
        pick = [id]
      } else if (p === best) pick.push(id)
    }
    if (!pick.length || this.alive.size < 2) return
    const id = pick[Math.floor(Math.random() * pick.length)]
    this.ls.bounty = id
    this.host.chat(`Bounty on ${this.host.nameOf(id)}! Take them down for +${POINTS_BOUNTY}.`)
    this.send(id, 'lava_banner', { title: 'BOUNTY ON YOU!', sub: 'Everyone can see where you are' })
  }

  /** the hot zone: inside the red zone's third safe zone (still safe when the hot zone ends) */
  private pickHotZone() {
    const z = this.zones[3] ?? { x: this.arena.cx, z: this.arena.cz, half: HOT_HALF + 1 }
    const span = Math.max(0, z.half - HOT_HALF - 1)
    this.ls.hx = Math.floor(z.x + (Math.random() * 2 - 1) * span)
    this.ls.hz = Math.floor(z.z + (Math.random() * 2 - 1) * span)
  }

  private give(id: string, n: number, why: string) {
    this.points.set(id, (this.points.get(id) ?? 0) + n)
    this.send(id, 'lava_point', { n, why })
    this.publish()
  }

  /** the counts and the board into the room state (the board only when it changed) */
  private publish() {
    const ls = this.ls
    ls.alive = this.alive.size
    ls.total = this.host.clients().length
    // places of those already out (kept for the results)
    if (this.phase === PHASE_ROUND) for (const id of this.entrants.keys()) if (!this.alive.has(id) && !this.places.has(id)) this.places.set(id, this.alive.size + 1)
    const rows = [...this.entrants.entries()]
      .map(([id, name]) => [name, this.points.get(id) ?? 0, this.alive.has(id) ? 1 : 0] as [string, number, number])
      .sort((a, b) => b[1] - a[1] || b[2] - a[2])
      .slice(0, 5)
    const board = JSON.stringify(rows)
    if (board !== this.boardSent) {
      this.boardSent = board
      ls.board = board
    }
  }

  private send(id: string, type: string, msg: unknown) {
    this.host.clients().find(c => c.sessionId === id)?.send(type, msg)
  }
  private broadcast(type: string, msg: unknown) {
    for (const c of this.host.clients()) c.send(type, msg)
  }

  /** the lava's level now */
  get level() {
    return this.phase === PHASE_ROUND ? lavaLevelAt(this.t, this.arena.base, this.arena.top, this.arena.cap) : this.arena.base
  }
  get inRound() {
    return this.phase === PHASE_ROUND
  }
  isAlive(id: string) {
    return this.alive.has(id)
  }
}

