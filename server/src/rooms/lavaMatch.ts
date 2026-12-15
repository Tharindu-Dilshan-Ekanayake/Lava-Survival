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
 * Bots (rooms/lavaBots.ts) make a round with few players up to six: they come as it starts, straight onto
 * its island (none wait in the lobby), and are in it as players are (in the round, on the board), told
 * what a browser would be told; a round ends once no player is left in it (they are only there to play with).
 *
 * Messages to players:
 * - lava_go { x, y, z, to }   stand here (feet), back at full health: to 'arena' (the round starts) or 'lobby'
 * - lava_banner { title, sub } a big line across the screen
 * - lava_out { place, of, by } the player is out of the round (by: who took them out, '' = the lava)
 * - lava_down { by, in }      taken down by another player (not into the lava): back on the island in `in`
 *                             seconds (a lava_go 'arena' brings them back; only the lava puts a player out)
 * - lava_end { winner, points, place, of, mine, kills } the round is over
 * - lava_point { n, why }     points just earned
 * - lava_burn {}              left deep in the lava: the browser burns the player down now
 *
 * Boxity's leaderboards (sim/boards.ts, sent by bloxity/leaderboard.ts) add up, for every signed-in
 * player: each point given here, each round won, and the minutes spent in the room.
 */
import type { Client } from 'colyseus'
import { EYE_HEIGHT } from '../sim/constants.ts'
import type { GameSession } from '../sim/session.ts'
import type Inventory from '../sim/inventory.ts'
import { HOTBAR_SIZE } from '../sim/inventory.ts'
import { parseEditKey, type VoxelWorld } from '../sim/voxel.ts'
import {
  ANNOUNCEMENTS,
  ARENA_HALF,
  BOUNTY_AT,
  END_SECONDS,
  HOT_AT,
  HOT_EVERY,
  HOT_HALF,
  LATE_JOIN_UNTIL,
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
  insideZone,
  lavaLevelAt,
  lobbyPlace,
  lobbySpot,
  overLobby,
  pvpOn,
  spotInZone,
  zoneAt,
  zoneEditable,
  zoneNext,
  zonesFor,
  type Arena,
  type Zone
} from '../sim/lava.ts'
import { B, LEAVES, LIQUID, LOGS, SOLID } from '../sim/blocks.ts'
import { hash32 } from '../sim/random.ts'
import { BOARD_POINTS, BOARD_WINS } from '../sim/boards.ts'
import { addPlaytime, addScore, endPlaytime, flushBoards } from '../bloxity/leaderboard.ts'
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
  /** the player's Boxity account ('legion_<id>'), null for a guest or a bot (the leaderboards) */
  accountOf(id: string): string | null
  /** the player's inventory changed on the server: send it */
  invChanged(id: string): void
  /** where the player comes back after a death (and is told so) */
  setSpawn(id: string, at: { x: number; y: number; z: number }): void
  chat(text: string): void
  /** the bots' ids (rooms/lavaBots.ts), in the order they came */
  bots(): readonly string[]
  isBot(id: string): boolean
  /** what the match tells a bot (as a player's browser is told) */
  botMessage(id: string, type: string, msg: unknown): void
  /** no bots in the lobby (and none once no player is left): players in the room, and whether everyone waits there */
  syncBots(players: number, lobby: boolean): void
  /** a round is starting: bots up to the room's fill with its players */
  fillBots(players: number): void
  /** a player watching the round (on): unseen by everyone, untouched where they look from (WorldRoom ghosts) */
  setGhost(id: string, on: boolean): void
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
/** a new bounty this long after the last one was claimed (or its player went out), while the bounty time is on */
const BOUNTY_AGAIN = 10
/** the room's players get their time played counted this often (seconds; the Minutes Played board) */
const PLAY_EVERY = 10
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
/**
 * Taken down by another player (not into the lava): back on the island this many seconds later, somewhere
 * inside the red zone, well above the lava and away from everyone else, with the starter kit (what they
 * carried fell where they went down). Nobody can hit them for a moment after (no spawn kills).
 */
const DOWN_SECONDS = 3
const BACK_GUARD = 3
/**
 * coming back: open ground this high above the lava (feet), the spot farthest from everyone winning; late
 * in a round with no such ground left, the highest place found (a tower, a treetop) at least BACK_LEAST up
 */
const BACK_ABOVE = 3
const BACK_LEAST = 1.5
const BACK_TRIES = 32
/** feet this close above the lava's surface (or less) when they died: the lava took them (out) */
const LAVA_DEATH = 0.25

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
  /** seconds with no bounty while the bounty time is on (BOUNTY_AGAIN) */
  private bountyWait = 0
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
  private zoneNow: Zone = { x: 0, z: 0, r: 0 }
  /** where the red zone is this step (null: not closing in yet) */
  private zoneCur: Zone | null = null
  /** taken down by another player, still in the round: seconds until they are back on the island */
  private down = new Map<string, number>()
  /** back on the island: round time until which nobody can hit them */
  private guard = new Map<string, number>()
  /** burnt down by the server's own check (deep in the lava, far outside the zone): out, whoever hit them last */
  private burnt = new Set<string>()
  /** backSpot's try (filled in place) */
  private backAt = { x: 0, z: 0 }
  /** players watching the round (out of it, or waiting in the lobby): ghosts where they look from */
  private watchers = new Set<string>()
  /** the players with a Boxity account (session id -> 'legion_<id>'), taken as they come: the leaderboards */
  private accounts = new Map<string, string>()
  /** seconds since the room's players last had their time played counted (PLAY_EVERY) */
  private playClock = 0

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
    const account = this.host.accountOf(id)
    if (account) this.accounts.set(id, account)
    const inv = this.host.inventory(id)
    if (inv) {
      inv.takeEverything()
      inv.xp = 0
      inv.changed()
    }
    this.publish()
    return this.lobbyFor(id)
  }

  /** where a player stands in the lobby (the bots' spots after the players') */
  lobbyFor(id: string) {
    let i = 0
    let found = false
    for (const c of this.host.clients()) {
      if (c.sessionId === id) {
        found = true
        break
      }
      i++
    }
    if (!found) {
      const k = this.host.bots().indexOf(id)
      if (k >= 0) i += k
    }
    return lobbySpot(this.lobby.x, this.lobby.z, i)
  }

  /** everyone in the match: the players, then the bots */
  private members() {
    const out: string[] = []
    for (const c of this.host.clients()) out.push(c.sessionId)
    for (const id of this.host.bots()) out.push(id)
    return out
  }

  left(id: string) {
    endPlaytime(this.accounts.get(id))
    this.accounts.delete(id)
    this.watchers.delete(id)
    this.down.delete(id)
    this.guard.delete(id)
    this.burnt.delete(id)
    if (this.alive.delete(id)) this.afterLoss()
    this.deepFor.delete(id)
    this.inZone.delete(id)
    this.zoneNoteAt.delete(id)
    this.publish()
  }

  /** may this player be hit by another now (the session's PvP gate) */
  canHit(id: string) {
    return this.phase === PHASE_ROUND && pvpOn(this.t) && this.alive.has(id) && !this.down.has(id) && (this.guard.get(id) ?? 0) <= this.t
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

  /**
   * a player died (their own browser says so); killer: who hit them last (null: the lava, a fall...).
   * Only the lava puts a player out: taken down by another player anywhere else, they are back on the
   * island in a moment (DOWN_SECONDS); the lava, a fall or hunger with nobody to blame, or the server's
   * own burn (deep in the lava, far outside the red zone), and they are out
   */
  died(id: string, killer: string | null) {
    if (!this.alive.has(id) || this.down.has(id)) return
    this.deepFor.delete(id)
    this.guard.delete(id)
    const burnt = this.burnt.delete(id)
    let by = ''
    if (killer && killer !== id && this.alive.has(killer)) {
      by = this.host.nameOf(killer)
      // (double points: the user, 2026-12-15, a kill then counts as two kills, its points and the kill count)
      const times = doubleOn(this.t) ? 2 : 1
      let n = POINTS_KILL * times
      let why = times === 2 ? 'Kill x2' : 'Kill'
      if (this.ls.bounty === id) {
        n += POINTS_BOUNTY
        why = 'Bounty claimed'
        this.host.chat(`${by} claimed the bounty on ${this.host.nameOf(id)}!`)
      }
      this.give(killer, n, why)
      this.kills.set(killer, (this.kills.get(killer) ?? 0) + times)
    }
    if (this.ls.bounty === id) this.ls.bounty = ''
    if (by && !burnt && this.phase === PHASE_ROUND && !this.inLava(id)) {
      this.down.set(id, DOWN_SECONDS)
      // (the round may end meanwhile: their death screen then takes them up to the lobby)
      this.host.setSpawn(id, this.lobbyFor(id))
      this.send(id, 'lava_down', { by, in: DOWN_SECONDS })
      this.publish()
      return
    }
    this.out(id, by)
  }

  /** out of the round: their place, who did it ('' = the lava), and up to the lobby */
  private out(id: string, by: string) {
    if (!this.alive.delete(id)) return
    this.down.delete(id)
    this.guard.delete(id)
    const place = this.alive.size + 1
    const of = this.entrants.size
    this.send(id, 'lava_out', { place, of, by })
    this.host.setSpawn(id, this.lobbyFor(id))
    this.afterLoss()
    this.publish()
  }

  /** were they in the lava as they died (feet at its surface or under, or in a lava block)? */
  private inLava(id: string) {
    const p = this.host.state.players.get(id)
    if (!p) return true
    const feet = p.y - EYE_HEIGHT
    if (feet < this.level + LAVA_DEATH) return true
    const b = this.host.world.getBlock(Math.floor(p.x), Math.floor(feet + 0.1), Math.floor(p.z))
    return b === B.lava || (b >= B.lava_flow && b <= B.lava_flow + 7)
  }

  /**
   * where a player taken down comes back: inside the red zone's circle (the island's square before it
   * comes up), on open ground (not a treetop, not a pool) at least BACK_ABOVE over the lava, as far as
   * can be from everyone else still in the round; with none left, the highest place at least BACK_LEAST
   * over it. null: nowhere is left (they are out)
   */
  private backSpot(id: string, level: number, zone: Zone | null) {
    const a = this.arena
    const w = this.host.world
    const half = Math.max(1, a.half - 3)
    const at = this.backAt
    let best: { x: number; y: number; z: number } | null = null
    let bestD = -1
    let high: { x: number; y: number; z: number } | null = null
    for (let k = 0; k < BACK_TRIES; k++) {
      if (zone) spotInZone(zone, 3, at)
      else {
        at.x = Math.floor(a.cx + (Math.random() * 2 - 1) * half)
        at.z = Math.floor(a.cz + (Math.random() * 2 - 1) * half)
      }
      const x = at.x
      const z = at.z
      if (!insideBorder(x + 0.5, z + 0.5, a.cx, a.cz, a.half - 3)) continue
      const top = w.topY(x, z)
      if (top < 0 || top + 1 < level + BACK_LEAST) continue
      const ground = w.getBlock(x, top, z)
      if (!SOLID[ground] || LIQUID[w.getBlock(x, top + 1, z)] || SOLID[w.getBlock(x, top + 2, z)]) continue
      if (!high || top + 1 > high.y) high = { x: x + 0.5, y: top + 1, z: z + 0.5 }
      if (top + 1 < level + BACK_ABOVE || LEAVES[ground] || LOGS[ground]) continue
      let d = Infinity
      for (const o of this.alive) {
        const q = o === id ? undefined : this.host.state.players.get(o)
        if (!q || q.dead) continue
        d = Math.min(d, (q.x - x - 0.5) ** 2 + (q.z - z - 0.5) ** 2)
      }
      if (d > bestD) {
        bestD = d
        best = { x: x + 0.5, y: top + 1, z: z + 0.5 }
      }
    }
    return best ?? high
  }

  /** the players taken down whose wait is over: back on the island (nowhere left above the lava: out) */
  private bringBack(dt: number, level: number, zone: Zone | null) {
    for (const [id, left] of this.down) {
      if (left - dt > 0) {
        this.down.set(id, left - dt)
        continue
      }
      this.down.delete(id)
      const at = this.backSpot(id, level, zone)
      if (!at) {
        this.out(id, '')
        if (this.phase !== PHASE_ROUND) return
        continue
      }
      this.guard.set(id, this.t + BACK_GUARD)
      this.deepFor.delete(id)
      this.starterKit(id)
      this.host.session.playerSpawned(id, at.x, at.z)
      this.goTo(id, at, 'arena')
    }
  }

  /** each simulation step */
  tick(dt: number) {
    const ls = this.ls
    // (Minutes Played: everyone in the room, in the lobby, the round or watching it)
    this.playClock += dt
    if (this.playClock >= PLAY_EVERY) {
      for (const account of this.accounts.values()) addPlaytime(account, this.playClock)
      this.playClock = 0
    }
    // the bots: none in the lobby (they come with a round), none once nobody is left
    const bots = this.host.bots().length
    this.host.syncBots(this.host.clients().length, this.phase === PHASE_LOBBY)
    // (bots came or went: the room's count shows them)
    if (this.host.bots().length !== bots) this.publish()
    // (everyone not in the round: kept on the lobby, given blocks in its build zone)
    this.keepOnLobby(dt)
    this.zoneTick(dt)
    if (this.phase === PHASE_LOBBY) {
      if (this.seeding) this.seedStep(SEED_CHUNKS_PER_STEP)
      const n = this.host.clients().length
      if (n === 0) this.lobbyLeft = null
      else {
        const all = n + this.host.bots().length
        if (this.lobbyLeft === null) this.lobbyLeft = all >= MIN_PLAYERS ? LOBBY_SECONDS : LOBBY_SOLO_SECONDS
        else if (all >= MIN_PLAYERS && this.lobbyLeft > LOBBY_SECONDS) this.lobbyLeft = LOBBY_SECONDS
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
    // (the bounty lasts 3 minutes: the user, 2026-12-15) a new one on the leader a little after each is
    // claimed or gone, while the bounty time is on
    if (!ls.bounty && bountyOn(t)) {
      this.bountyWait += dt
      if (this.bountyWait >= BOUNTY_AGAIN) {
        this.bountyWait = 0
        this.pickBounty()
      }
    } else this.bountyWait = 0
    // the build zone back to its bare floor for the next lobby (everyone near it is told, few or none by now)
    if (!this.zoneCleared && t >= ZONE_CLEAR_AT) {
      this.zoneCleared = true
      const s = this.host.session
      clearZone(this.lobby.x, this.lobby.z, (x, y, z) => this.host.world.getBlock(x, y, z), (x, y, z, id) => s.putBlock(x, y, z, id))
    }
    const level = lavaLevelAt(t, this.arena.base, this.arena.top, this.arena.cap)
    const zone = zoneAt(t, this.zones, this.zoneNow)
    this.zoneCur = zone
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
        (zone !== null && !insideZone(p.x, p.z, zone, ZONE_SLACK))
      const d = lost ? (this.deepFor.get(id) ?? 0) + dt : 0
      this.deepFor.set(id, d)
      if (d >= DEEP_SECONDS) {
        this.deepFor.set(id, -3)
        this.burnt.add(id)
        this.send(id, 'lava_burn', {})
      }
    }
    this.bringBack(dt, level, zone)
    if (this.phase !== PHASE_ROUND) return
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
    for (const id of this.members()) {
      if (this.alive.has(id) || this.watchers.has(id)) continue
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

  /** someone is out (or left): is the round over? (also once only bots are left in it) */
  private afterLoss() {
    if (this.phase !== PHASE_ROUND) return
    const solo = this.entrants.size < MIN_PLAYERS
    let players = 0
    for (const id of this.alive) if (!this.host.isBot(id)) players++
    if (this.alive.size === 0 || (!solo && this.alive.size <= 1) || players === 0) this.finish()
  }

  private begin() {
    const clients = this.host.clients()
    if (!clients.length) return
    // the island's land is generated (long before the countdown ends, as a rule); now its riches and
    // its red zone, before anyone gets there
    if (this.seeding) this.seedStep(Infinity)
    this.round++
    this.arena = arenaFor(this.host.seed, this.round)
    this.zones = zonesFor(this.host.seed, this.arena)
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
    this.down.clear()
    this.guard.clear()
    this.burnt.clear()
    // (the build zone's blocks stay behind: everyone starts with empty hands)
    this.inZone.clear()
    this.zoneCleared = false
    this.zoneCur = null
    // the bots that make it up to six, onto the island with everyone
    this.host.fillBots(clients.length)
    const everyone = this.members()
    const spots = this.arenaSpots(everyone.length)
    everyone.forEach((id, i) => {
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
    if (winner) {
      this.give(winner, POINTS_WIN, 'Winner')
      addScore(this.accounts.get(winner), BOARD_WINS, 1)
    }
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
    // (the leaderboards: the round's points and win now, not with the next report)
    void flushBoards()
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
    this.down.clear()
    this.guard.clear()
    this.burnt.clear()
    // (anyone still watching the last round is seen again: by now their browser looks from the lobby)
    for (const id of this.watchers) this.host.setGhost(id, false)
    this.watchers.clear()
    this.inZone.clear()
    this.zoneCur = null
    const next = this.round + 1
    // the last round's island, its land and edits, is dropped: nobody goes back there
    this.forgetArena()
    // (the bots go with it: none wait in the lobby)
    this.host.syncBots(this.host.clients().length, true)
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
    for (const id of this.members()) {
      this.emptyHands(id)
      const at = this.lobbyFor(id)
      this.host.setSpawn(id, at)
      // (the user, 2026-12-14) up from the island (or the death screen, or watching the round); someone
      // already about the lobby stays where they are (the new countdown no longer takes them to its start)
      const p = this.host.state.players.get(id)
      if (p && !p.dead && p.y - EYE_HEIGHT > LOBBY_Y - 12 && overLobby(p.x, p.z, this.lobby.x, this.lobby.z)) continue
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

  /** the hot zone: its whole square inside the red zone's third safe circle (still safe when the hot zone ends) */
  private pickHotZone() {
    const z = this.zones[3]
    const cx = z ? z.x : this.arena.cx
    const cz = z ? z.z : this.arena.cz
    // (the square's corners: HOT_HALF and a half block out each way, rounding: one more)
    const span = z ? Math.max(0, z.r - (HOT_HALF + 1) * Math.SQRT2 - 1) : 0
    const d = span * Math.sqrt(Math.random())
    const ang = Math.random() * Math.PI * 2
    this.ls.hx = Math.floor(cx + Math.cos(ang) * d)
    this.ls.hz = Math.floor(cz + Math.sin(ang) * d)
  }

  private give(id: string, n: number, why: string) {
    this.points.set(id, (this.points.get(id) ?? 0) + n)
    addScore(this.accounts.get(id), BOARD_POINTS, n)
    this.send(id, 'lava_point', { n, why })
    this.publish()
  }

  /** the counts and the board into the room state (the board only when it changed) */
  private publish() {
    const ls = this.ls
    ls.alive = this.alive.size
    ls.total = this.host.clients().length + this.host.bots().length
    // places of those already out (kept for the results)
    if (this.phase === PHASE_ROUND) for (const id of this.entrants.keys()) if (!this.alive.has(id) && !this.places.has(id)) this.places.set(id, this.alive.size + 1)
    // (the user, 2026-12-15: everyone in the round, so a player 6th or lower still sees their own place;
    // at most the room's 15 players, the bots only fill a round up to 6. Sent only when it changed.)
    const rows = [...this.entrants.entries()]
      .map(([id, name]) => [name, this.points.get(id) ?? 0, this.alive.has(id) ? 1 : 0, id] as [string, number, number, string])
      .sort((a, b) => b[1] - a[1] || b[2] - a[2])
    const board = JSON.stringify(rows)
    if (board !== this.boardSent) {
      this.boardSent = board
      ls.board = board
    }
  }

  private send(id: string, type: string, msg: unknown) {
    if (this.host.isBot(id)) this.host.botMessage(id, type, msg)
    else this.host.clients().find(c => c.sessionId === id)?.send(type, msg)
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
  /** seconds into the round */
  get roundTime() {
    return this.t
  }
  get arenaNow(): Arena {
    return this.arena
  }
  /** the lobby island's middle */
  get lobbyAt() {
    return this.lobby
  }
  /** the red zone now (null: not closing in yet, or no round) */
  get zone(): Zone | null {
    return this.phase === PHASE_ROUND ? this.zoneCur : null
  }
  /** the safe zone the red zone is closing to (the final one at the end; null before it starts) */
  get zoneGoal(): Zone | null {
    if (this.phase !== PHASE_ROUND || !this.zoneCur) return null
    const k = zoneNext(this.t)
    return k > 0 ? this.zones[k] ?? this.zoneCur : this.zoneCur
  }
  isAlive(id: string) {
    return this.alive.has(id)
  }

  /**
   * (the user, 2026-12-14) a player out of the round, or waiting in the lobby while it is on, watches it
   * (on) or stops (off). Watching, their browser looks from behind whoever they follow and sends that
   * place as theirs (so the island's players, blocks and items reach them), while the room keeps them a
   * ghost there: seen by nobody, picking nothing up, never hit. On: they are sent who is still in the
   * round and where (lava_watch { list }); an empty list: there is nothing to watch.
   */
  watch(id: string, on: boolean) {
    if (this.host.isBot(id)) return
    if (!on || this.phase !== PHASE_ROUND || this.alive.has(id)) {
      if (this.watchers.delete(id)) this.host.setGhost(id, false)
      if (on) this.send(id, 'lava_watch', { list: [] })
      return
    }
    this.watchers.add(id)
    this.host.setGhost(id, true)
    const list: { id: string; name: string; x: number; y: number; z: number }[] = []
    for (const o of this.alive) {
      const p = this.host.state.players.get(o)
      if (p && !p.dead) list.push({ id: o, name: this.host.nameOf(o), x: p.x, y: p.y, z: p.z })
    }
    this.send(id, 'lava_watch', { list })
  }

  /**
   * (the user, 2026-12-14) a player who came in while the round is on joins it, while less than half of it
   * is over (LATE_JOIN_UNTIL): onto the island inside the red zone, away from everyone, with the starter kit
   * and a moment nobody can hurt them, as one taken down comes back. Never twice in a round (out is out).
   */
  late(id: string) {
    if (this.host.isBot(id) || this.phase !== PHASE_ROUND || this.t >= LATE_JOIN_UNTIL) return
    if (this.alive.has(id) || this.entrants.has(id)) return
    const p = this.host.state.players.get(id)
    if (!p || p.dead) return
    const at = this.backSpot(id, this.level, this.zoneCur)
    if (!at) return
    if (this.watchers.delete(id)) this.host.setGhost(id, false)
    this.alive.add(id)
    this.entrants.set(id, this.host.nameOf(id))
    this.points.set(id, 0)
    this.emptyHands(id)
    this.starterKit(id)
    this.guard.set(id, this.t + BACK_GUARD)
    this.deepFor.delete(id)
    this.host.setSpawn(id, this.lobbyFor(id))
    this.host.session.playerSpawned(id, at.x, at.z)
    this.goTo(id, at, 'arena')
    this.host.chat(`${this.host.nameOf(id)} joined the round!`)
    this.publish()
  }
}

