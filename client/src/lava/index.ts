import * as THREE from 'three'
import type { Room } from '@colyseus/sdk'
import type Control from '../control'
import type { EffectName } from '../audio/effects'
import { quality } from '../bloxity/quality'
import { sideIcon, warmSideIcons } from './sideIcons'
import { terrainUniforms } from '../voxel/material'
import { SOLID } from '../../../server/src/sim/blocks.ts'
import {
  ARCH_X,
  ARENA_HALF,
  HOT_EVERY,
  HOT_HALF,
  LATE_JOIN_UNTIL,
  LOBBY_Y,
  POINTS_BOUNTY,
  POINTS_HOT,
  POINTS_KILL,
  POINTS_WIN,
  ZONE_X0,
  END_SECONDS,
  PHASE_END,
  PHASE_LOBBY,
  PHASE_ROUND,
  arenaEditable,
  clockText,
  floodOn,
  DOUBLE_END,
  FLOOD_AT,
  hotLine,
  hotOn,
  inBuildZone,
  insideZone,
  lavaLevelAt,
  lobbySpot,
  nearLobby,
  timelineLine,
  zoneAt,
  zoneClosing,
  zoneEditable,
  zoneLine,
  zoneNext,
  zonesFor,
  type Zone
} from '../../../server/src/sim/lava.ts'

/**
 * Lava Survival in the browser (the rules: server/src/sim/lava.ts; the match: server/src/rooms/lavaMatch.ts).
 *
 * Draws the rising lava as one sheet round the player (the sea round the round's island, and over it as it
 * climbs), the red zone as a wall of heat, the next safe zone as a pale dashed curtain, the hot zone as a
 * gold column and the bounty as a beam over the marked player (5 draw calls at most, only at the island),
 * and the lobby arches' name boards (1 draw call, only in the lobby); nothing is allocated per frame.
 * Tells Control where the lava and the red zone are (it burns and hurts the player), which blocks the
 * player may change (the island in the round, the build zone in the lobby), that falls do not hurt in
 * the lobby and that the build zone's blocks break quickly; puts a player who fell off the lobby island
 * straight back on it; and keeps the match's screens: the sidebar (how far under the player the lava is,
 * the round's time, who is alive, what comes next, the zone, each with a small line saying what it means;
 * the points, with how they are won), the big banners, the points toasts, the lobby's big countdown and
 * the round's results.
 *
 * And the match's sounds (all made in audio/lavaFx.ts, effects.ts and ambient.ts, no sound files): a tick for
 * each of the lobby's last five seconds, one for each banner (BANNER_SOUNDS), the points, being out, the
 * round's end (a fanfare for the winner), and the lava boiling under the player, louder as it comes up.
 */

/** each banner's sound [effect, detune in cents]; a banner not here is silent */
const BANNER_SOUNDS: Record<string, [EffectName, number]> = {
  'THE LAVA IS RISING!': ['lava_rise', 0],
  'PVP IS NOW ENABLED!': ['horn', 0],
  'BOUNTY!': ['lava_bounty', 0],
  // (sent to the marked player just after BOUNTY!, whose sound it takes the place of: lower, darker)
  'BOUNTY ON YOU!': ['lava_bounty', -500],
  'DOUBLE POINTS!': ['reward', 0],
  'HOT ZONE!': ['achieve', 0],
  'RED ZONE CLOSING!': ['lava_warn', 0],
  'FINAL ZONE!': ['lava_warn', -300],
  'FINAL FLOOD!': ['lava_flood', 0],
  'BUILD ZONE': ['pop', 0]
}

/** the lava is heard boiling from this many blocks over it (louder the nearer, and in the final flood) */
const BOIL_HEARD = 14

/**
 * the lava sheet's side: it goes with the player (its look is from where in the world it is, so it never
 * slides), past the farthest view (8 chunks) so its edge is always lost in the fog
 */
const SHEET = 2 * (8 * 16 + 48)
/** the walls (the red zone, the next one) reach this far over the player's feet: their glow is gone by then */
const WALL_OVER_FEET = 8

/**
 * Watching the round (the user, 2026-12-14: out in the lava, watch or go back to the lobby; come in while a
 * round is on: join it in its first half, else watch): the camera this far behind whoever is followed and
 * this far over their eye, easing after them; the list of who is still in it asked again this often; the
 * server told the watcher stopped this long after (once the browser sends the body's own place again)
 */
const WATCH_BACK = 4.6
const WATCH_UP = 1.7
const WATCH_ASK = 3
const WATCH_OFF_MS = 400
/** one of those still in the round, as the server lists them (the eye) */
type Watched = { id: string; name: string; x: number; y: number; z: number }
/** the watcher's eye (filled in place) */
const watchEye = new THREE.Vector3()

/**
 * the lobby arches' name boards: a canvas row each (512 x 64, so the canvas is 512 x 256), drawn once;
 * on the beams they are BOARD_SIDE x BOARD_TALL blocks (8 : 1 like a row), readable from the island's middle
 */
const BOARD_TEXT = ['BUILD ZONE', 'BACK TO LOBBY', 'LOBBY']
const BOARD_ROWS = 4
const BOARD_W = 512
const BOARD_H = 64
const BOARD_SIDE = 6
const BOARD_TALL = 0.75

const lavaVertex = /* glsl */ `
varying vec2 vWorld;
#include <fog_pars_vertex>
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xz;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`
// pixel-art lava: 16 texels a block, slow churning blobs, bright seams
const lavaFragment = /* glsl */ `
uniform float uTime;
varying vec2 vWorld;
#include <fog_pars_fragment>
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 px = floor(vWorld * 16.0) / 16.0;
  float n = noise(px * 1.3 + vec2(uTime * 0.11, uTime * 0.07)) * 0.65 + noise(px * 3.1 - vec2(uTime * 0.05, uTime * 0.13)) * 0.35;
  float seam = smoothstep(0.42, 0.5, n) * (1.0 - smoothstep(0.5, 0.6, n));
  vec3 deep = vec3(0.62, 0.09, 0.02);
  vec3 hot = vec3(0.98, 0.42, 0.04);
  vec3 col = mix(deep, hot, smoothstep(0.25, 0.75, n));
  col = mix(col, vec3(1.0, 0.86, 0.32), seam * 0.85);
  gl_FragColor = vec4(col, 1.0);
  #include <fog_fragment>
}`
/**
 * The hot zone and the bounty's beam (the user, 2026-12-14: the striped columns were plain), on the same
 * box sides as the border, pixel art (8 a block), fading out upwards with no top edge. vFace: where across
 * a side a pixel is (x 0..1) and how far up (y 0..1 of uSize.y blocks).
 *  - Hot zone: gold light standing on its square's ground (found once when it opens; the lava's surface
 *    once that is higher), added like light (not a tinted glass box): a bright line round its foot, a
 *    one-pixel post at each corner, one-pixel gold rings rising (one every 6 blocks), a soft glow mostly
 *    in the first blocks (thinner still while standing in it, so the view round stays clear) and
 *    sparkles rising (not on LOW).
 *  - Bounty: a crimson beacon over the marked player, round from every side: the glow is by how near
 *    the view ray passes its axis (not by the box side drawn; front sides only, so drawn once), a
 *    white-hot core in a red glow, bright pulses shooting up it (one every 7 blocks), fading in over
 *    the head.
 */
const columnVertex = /* glsl */ `
varying vec2 vFace;
varying vec3 vWorld;
void main() {
  vFace = vec2((abs(position.x) > 0.499 ? position.z : position.x) + 0.5, position.y);
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`
const hotFragment = /* glsl */ `
uniform float uTime;
uniform vec2 uSize;
uniform vec2 uCenter;
varying vec2 vFace;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 b = floor(vFace * uSize * 8.0) / 8.0;
  float w = uSize.x;
  float fade = 1.0 - b.y / uSize.y;
  fade *= fade;
  float foot = 1.0 - step(0.25, b.y);
  float post = 1.0 - step(0.125, min(b.x, w - 0.125 - b.x));
  float ring = step(fract((b.y - uTime * 2.2) / 6.0), 0.021);
  float shimmer = 0.5 + 0.5 * sin(b.y * 0.9 - uTime * 2.6 + b.x * 1.1);
  vec2 c = abs(cameraPosition.xz - uCenter);
  float inside = step(max(c.x, c.y), w * 0.5);
  float low = 1.0 - smoothstep(0.0, 6.0, b.y);
  float haze = (0.03 + 0.03 * shimmer + 0.16 * low) * (1.0 - 0.6 * inside);
#ifdef LOW
  float mote = 0.0;
#else
  vec2 m = vec2(b.x, b.y - uTime * 1.6) * 0.5;
  vec2 mc = floor(m);
  vec2 mp = floor(fract(m) * 16.0) - floor(vec2(hash(mc + 1.7), hash(mc + 5.3)) * 12.0 + 2.0);
  float mote = step(0.7, hash(mc)) * step(abs(mp.x), 0.5) * step(abs(mp.y), 0.5);
#endif
  float glow = max(max(post * 0.6, foot * 0.9), max(ring * 0.8, mote));
  vec3 col = mix(vec3(1.0, 0.72, 0.12), vec3(1.0, 0.96, 0.62), glow);
  gl_FragColor = vec4(col, clamp((haze + glow * 0.75) * fade, 0.0, 1.0));
}`
const beamFragment = /* glsl */ `
uniform float uTime;
uniform vec2 uSize;
uniform vec2 uAxis;
varying vec2 vFace;
varying vec3 vWorld;
void main() {
  vec2 dir = normalize(vWorld.xz - cameraPosition.xz);
  vec2 to = uAxis - cameraPosition.xz;
  float off = abs(dir.x * to.y - dir.y * to.x) / (uSize.x * 0.5);
  float c = 1.0 - min(1.0, floor(off * 4.0 + 0.5) / 4.0);
  float core = step(0.7, c);
  float up = floor(vFace.y * uSize.y * 8.0) / 8.0;
  float pulse = smoothstep(0.75, 1.0, fract((up - uTime * 7.0) / 7.0));
  float fade = smoothstep(0.0, 1.0, up) * pow(1.0 - up / uSize.y, 1.5);
  vec3 col = mix(vec3(0.75, 0.05, 0.05), vec3(1.0, 0.24, 0.16), c);
  col = mix(col, vec3(1.0, 0.86, 0.8), max(core * 0.85, pulse * c));
  float a = fade * c * (0.45 + core * 0.45 + pulse * 0.4);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
}`

/**
 * The border: a wall of heat (the user, 2026-12-14: the plain red striped sheet was ugly, and from inside the
 * arena it tinted half the sky; then: the red zone must be clear to see). Chunky pixels (8 a block) like the
 * blocks round it, and the land outside it red (the terrain shader: voxel/material.ts uZone):
 *  - a red glow from the ground (from the player's feet down) fading out 1 to 8 blocks over them: a red
 *    ring round the arena from afar, stronger near the player (4 to 22 blocks); nothing up in the sky
 *    and no top edge;
 *  - a fence in it: a bright red post every 2 blocks and two dashed rails (knee high, over the head)
 *    crawling along (faster while it closes in);
 *  - heat rising through it: one-pixel gold streaks running up some columns from the ground to about the
 *    eye (near the player only: far off they would be under a pixel), and one-pixel sparks;
 *  - flames lick up 1 to 4.5 blocks off the lava along its foot, all round;
 *  - closing in (uShrink): everything runs twice as fast and the glow pulses.
 * LOW: the glow and the flames only (one noise a pixel). Patterns are from the arena's middle (small
 * numbers: the hashes stay steady on phones however far out the arena is).
 */
const borderVertex = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`
const borderFragment = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uTop;
uniform vec2 uCenter;
uniform float uPerim;
uniform float uShrink;
varying vec3 vWorld;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  // the pixel: along the wall (blocks round the circle) and up; over the lava
  vec2 d = vWorld.xz - uCenter;
  vec2 q = floor(vec2((atan(d.y, d.x) / 6.2831853 + 0.5) * uPerim, vWorld.y) * 8.0) / 8.0;
  float h = q.y - uLevel;
  float speed = 1.0 + uShrink;
  // the player: how far off along the ground, how high over their feet
  float dist = length(vWorld.xz - cameraPosition.xz);
  float near = 1.0 - smoothstep(4.0, 22.0, dist);
  float rel = q.y - cameraPosition.y + 1.6;
  float band = (1.0 - smoothstep(1.0, 8.0, rel)) * (1.0 - smoothstep(uTop - 8.0, uTop, q.y));
  float tongue = 1.0 + 3.5 * noise(vec2(q.x * 0.4, uTime * 0.45));
#ifdef LOW
  float flick = 0.5;
  float wisp = 0.0;
  float ember = 0.0;
#else
  float flick = noise(vec2(q.x * 1.5, h * 0.8 - uTime * 2.4 * speed));
  float col8 = floor(q.x * 8.0);
  float len = 1.5 + 2.0 * hash(vec2(col8, 2.0));
  float ph = fract((q.y - uTime * (1.5 + 2.0 * hash(vec2(col8, 1.0))) * speed) / len + hash(vec2(col8, 0.0)));
  float wisp = step(0.88, hash(vec2(col8, 3.0))) * step(ph, 0.5) * (ph / 0.5) * (1.0 - smoothstep(12.0, 24.0, dist)) * (1.0 - smoothstep(0.0, 4.0, rel));
  vec2 e = vec2(q.x, h - uTime * 1.4 * speed) * 0.5;
  vec2 ec = floor(e);
  vec2 ep = floor(fract(e) * 16.0) - floor(vec2(hash(ec + 3.1), hash(ec + 7.7)) * 12.0 + 2.0);
  float ember = step(0.75, hash(ec)) * step(abs(ep.x), 0.5) * step(abs(ep.y), 0.5);
#endif
  float fire = 1.0 - smoothstep(0.0, tongue, h + flick * 1.4);
  float pulse = 1.0 + uShrink * 0.3 * sin(uTime * 5.0);
  // (the user, 2026-12-14: clear to see) a red curtain, stronger near, with a bright red post every 2
  // blocks and two rails (knee and over the head) crawling along it: a fence, not a sheet over the sky
  float post = 1.0 - step(0.0625, fract(q.x * 0.5));
  float dash = step(0.35, fract((q.x + uTime * 0.8 * speed) * 0.25));
  float rail = max(1.0 - step(0.0625, abs(rel - 0.5)), 1.0 - step(0.0625, abs(rel - 3.0))) * dash;
  float glow = band * (0.2 + 0.16 * near + 0.1 * uShrink) * pulse;
  float line = band * max(post * 0.55, rail * 0.8) * (0.6 + 0.4 * near);
  vec3 col = mix(vec3(0.9, 0.08, 0.05), vec3(1.0, 0.2, 0.1), near);
  col = mix(col, vec3(1.0, 0.35, 0.25), line);
  col = mix(col, vec3(1.0, 0.42, 0.06), fire);
  col = mix(col, vec3(1.0, 0.88, 0.45), max(max(fire * fire * 0.75, ember), wisp));
  float a = max(max(glow, line) + wisp * 0.6, max(fire * 0.9, ember * band));
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
}`

/**
 * The next safe zone (where the red zone closes to next): a light fence round it at the player's own
 * height, not a wall: two one-pixel rails (knee and head high, a little cyan: not lost against the
 * clouds) in dashes crawling slowly along, a one-pixel post every 2 blocks and the faintest white between, gone a block under the feet and 3 over
 * them. Seen from a tower it stands at the tower's height, not as a box down to the ground. Noise-free:
 * LOW too. Its mesh is only that high round the player (NEXT_UNDER to NEXT_OVER).
 */
const nextFragment = /* glsl */ `
uniform float uTime;
uniform vec2 uCenter;
uniform float uPerim;
varying vec3 vWorld;
void main() {
  vec2 d = vWorld.xz - uCenter;
  vec2 q = floor(vec2((atan(d.y, d.x) / 6.2831853 + 0.5) * uPerim, vWorld.y) * 8.0) / 8.0;
  float rel = q.y - cameraPosition.y + 1.6;
  float band = smoothstep(-1.5, 0.0, rel) * (1.0 - smoothstep(2.5, 3.5, rel));
  float dash = step(0.4, fract((q.x - uTime * 0.6) * 0.5));
  float rail = max(1.0 - step(0.0625, abs(rel - 0.75)), 1.0 - step(0.0625, abs(rel - 2.25)));
  float post = 1.0 - step(0.0625, fract(q.x * 0.5));
  gl_FragColor = vec4(0.8, 0.95, 1.0, band * (0.035 + 0.75 * rail * dash + 0.35 * post));
}`
const NEXT_UNDER = 4
const NEXT_OVER = 5

/** the red zone's and the next safe zone's wall: a circle (radius 1) of side walls only, from y 0 to 1 (192 triangles) */
const RING_SIDES = 96
const ringGeometry = (() => {
  const g = new THREE.CylinderGeometry(1, 1, 1, RING_SIDES, 1, true)
  g.translate(0, 0.5, 0)
  return g
})()
/** the wall's length round a circle of radius r, in blocks (not rounded: a closing wall's fence slides smoothly; it meets itself on the west side) */
const perimeterOf = (r: number) => Math.PI * 2 * r

/** a box side-walls only (no top, no bottom), one unit, from y 0 to 1 */
const wallGeometry = (() => {
  const g = new THREE.BoxGeometry(1, 1, 1)
  g.translate(0, 0.5, 0)
  // drop the top and bottom faces (groups 2 and 3 of a BoxGeometry: +y, -y)
  const index = g.getIndex()!
  const keep: number[] = []
  for (const gr of g.groups) if (gr.materialIndex !== 2 && gr.materialIndex !== 3) for (let i = 0; i < gr.count; i++) keep.push(index.getX(gr.start + i))
  g.setIndex(keep)
  g.clearGroups()
  return g
})()

/** a column's material (the hot zone's, the beam's): time, its size in blocks (across a side, up) and `extra` */
const columnMaterial = (fragmentShader: string, extra: Record<string, THREE.IUniform> = {}) =>
  new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uSize: { value: new THREE.Vector2(1, 1) }, ...extra },
    vertexShader: columnVertex,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  })

/** a round is made up to this many with bots (server/src/rooms/lavaBots.ts BOT_FILL) */
const ROUND_FILL = 6

/** the bounty's beam: this wide, this tall (blocks) */
const BEAM_WIDE = 0.9
const BEAM_TALL = 96

export type LavaHooks = {
  /**
   * the server put the player here (feet), at full health: 'arena' (a round began) or 'lobby'.
   * false: not in the world yet (still entering): asked again once in
   */
  go(x: number, y: number, z: number, to: 'arena' | 'lobby'): boolean
  /** the player is out of the round: the death screen's words */
  out(title: string, sub: string): void
  /** the death screen's Respawn button waits, showing this (taken down: back on the island soon); null: it may be pressed */
  hold(label: string | null): void
  /** the round is over (a death screen still open goes: the results show over the lobby) */
  ended(): void
  /** the death screen offers to watch the round (out of it while others still play) */
  offerWatch(on: boolean): void
  /** the watcher's Back to Lobby (or nobody left to watch): a player still dead comes back in the lobby */
  leaveWatch(): void
  /** the pause menu goes, if it is up (Spectate pressed over it: the mouse stays free for the watch panel) */
  closeMenu(): void
  /** where another player is drawn now (the eye), or undefined: not in view */
  poseOf(id: string): { readonly x: number; readonly y: number; readonly z: number; readonly ry: number } | undefined
  /** the block at (x, y, z) (the watcher's camera keeps out of the ground) */
  blockAt(x: number, y: number, z: number): number
}

export default class LavaMode {
  constructor(scene: THREE.Scene, control: Control, hooks: LavaHooks) {
    this.control = control
    this.hooks = hooks
    // the sidebar's pictures made now, while the game loads (made at the round's start, they were a
    // 19 ms stall on a slow phone)
    warmSideIcons()

    const sheetGeo = new THREE.PlaneGeometry(SHEET, SHEET)
    sheetGeo.rotateX(-Math.PI / 2)
    this.lavaMat = new THREE.ShaderMaterial({
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTime: { value: 0 } },
      vertexShader: lavaVertex,
      fragmentShader: lavaFragment,
      fog: true
    })
    this.sheet = new THREE.Mesh(sheetGeo, this.lavaMat)
    this.borderMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uLevel: { value: 0 }, uTop: { value: 0 }, uCenter: { value: new THREE.Vector2() }, uPerim: { value: 4 }, uShrink: { value: 0 } },
      vertexShader: borderVertex,
      fragmentShader: borderFragment,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide
    })
    this.border = new THREE.Mesh(ringGeometry, this.borderMat)
    this.nextMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uCenter: { value: new THREE.Vector2() }, uPerim: { value: 4 } },
      vertexShader: borderVertex,
      fragmentShader: nextFragment,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide
    })
    this.next = new THREE.Mesh(ringGeometry, this.nextMat)
    this.hotMat = columnMaterial(hotFragment, { uCenter: { value: new THREE.Vector2() } })
    this.hotMat.blending = THREE.AdditiveBlending
    this.hot = new THREE.Mesh(wallGeometry, this.hotMat)
    this.beamMat = columnMaterial(beamFragment, { uAxis: { value: new THREE.Vector2() } })
    this.beamMat.uniforms.uSize.value.set(BEAM_WIDE, BEAM_TALL)
    // (round by the view ray: the sides facing the eye only, so each pixel is drawn once)
    this.beamMat.side = THREE.FrontSide
    this.beam = new THREE.Mesh(wallGeometry, this.beamMat)
    for (const m of [this.sheet, this.border, this.next, this.hot, this.beam]) {
      m.visible = false
      m.frustumCulled = false
      m.renderOrder = m === this.sheet ? 0 : 3
      scene.add(m)
    }
    // the arches' name boards: one mesh of four quads, one small texture (placed once the lobby is known)
    this.boardCanvas.width = BOARD_W
    this.boardCanvas.height = BOARD_H * BOARD_ROWS
    this.boardTex = new THREE.CanvasTexture(this.boardCanvas)
    this.drawBoards()
    // (the pixel font may still be on its way: drawn again once it is in)
    void document.fonts?.ready.then(() => this.drawBoards())
    const boardGeo = new THREE.BufferGeometry()
    boardGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 4 * 3), 3))
    boardGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(4 * 4 * 2), 2))
    const index: number[] = []
    for (let q = 0; q < 4; q++) index.push(q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3)
    boardGeo.setIndex(index)
    this.boards = new THREE.Mesh(boardGeo, new THREE.MeshBasicMaterial({ map: this.boardTex, side: THREE.DoubleSide }))
    this.boards.visible = false
    scene.add(this.boards)

    this.root.className = 'lava-ui hidden'
    this.root.innerHTML = `
      <div class="lava-side">
        <div class="ls-lines"></div>
        <div class="ls-title"><span>POINTS</span></div>
        <div class="ls-legend">${POINTS_LEGEND}</div>
        <ol class="ls-board"></ol>
      </div>
      <div class="lava-count hidden"><div class="lc-title"></div><div class="lc-num"></div><div class="lc-sub"></div></div>
      <div class="lava-banner"><div class="lb-title"></div><div class="lb-sub"></div></div>
      <div class="lava-toasts"></div>
      <div class="lava-result hidden"><div class="lr-title"></div><div class="lr-sub"></div><div class="lr-mine"></div></div>
      <div class="lava-watch hidden">
        <div class="lw-title">SPECTATING</div>
        <div class="lw-row"><button class="lw-prev" aria-label="Previous player">&#9664;</button><span class="lw-name"></span><button class="lw-next" aria-label="Next player">&#9654;</button></div>
        <div class="lw-sub">&#8592; &#8594; to switch player</div>
        <button class="lw-lobby button">Back to Lobby</button>
      </div>
      <div class="lava-late hidden">
        <div class="ll-title">A ROUND IS ON</div>
        <div class="ll-sub"></div>
        <div class="ll-row"><button class="ll-join button hidden">Join the round (J)</button><button class="ll-watch button">Spectate (V)</button></div>
        <div class="ll-hint"></div>
      </div>`
    document.body.appendChild(this.root)
    this.lines = this.root.querySelector('.ls-lines')!
    // the sidebar's rows, made once: a picture, a tag (LOOT), the words, the value on the right, and
    // under it a line in small letters saying what it means (the user: clear to everyone)
    for (let i = 0; i < SIDE_ROWS; i++) {
      const el = document.createElement('div')
      el.className = 'ls-row'
      el.hidden = true
      el.innerHTML = '<i class="ls-ico"></i><em class="ls-chip" hidden></em><span class="ls-k"></span><b class="ls-v"></b>'
      this.lines.appendChild(el)
      const hint = document.createElement('div')
      hint.className = 'ls-hint'
      hint.hidden = true
      this.lines.appendChild(hint)
      this.rows.push({
        el,
        ico: el.querySelector('.ls-ico')!,
        chip: el.querySelector('.ls-chip')!,
        k: el.querySelector('.ls-k')!,
        v: el.querySelector('.ls-v')!,
        hint,
        icoS: '',
        chipS: '',
        kS: '',
        vS: '',
        toneS: '',
        hintS: ''
      })
    }
    this.board = this.root.querySelector('.ls-board')!
    // where the card ends, for what sits under it (an upright phone's chat: style.css --side-b). Measured
    // only when its size changes or the screen turns; a hidden card keeps the last place.
    const side = this.root.querySelector<HTMLElement>('.lava-side')!
    const place = () => {
      if (side.offsetWidth) document.documentElement.style.setProperty('--side-b', `${side.offsetTop + side.offsetHeight}px`)
    }
    new ResizeObserver(place).observe(side)
    window.addEventListener('resize', place)
    this.banner = this.root.querySelector('.lava-banner')!
    this.count = this.root.querySelector('.lava-count')!
    this.countTitle = this.count.querySelector('.lc-title')!
    this.countNum = this.count.querySelector('.lc-num')!
    this.countSub = this.count.querySelector('.lc-sub')!
    this.toasts = this.root.querySelector('.lava-toasts')!
    this.result = this.root.querySelector('.lava-result')!
    this.watchPanel = this.root.querySelector('.lava-watch')!
    this.watchName = this.watchPanel.querySelector('.lw-name')!
    this.watchPanel.querySelector('.lw-prev')!.addEventListener('click', () => this.cycleWatch(-1))
    this.watchPanel.querySelector('.lw-next')!.addEventListener('click', () => this.cycleWatch(1))
    this.watchPanel.querySelector('.lw-lobby')!.addEventListener('click', () => this.stopWatch(true))
    this.late = this.root.querySelector('.lava-late')!
    this.lateSub = this.late.querySelector('.ll-sub')!
    this.lateJoin = this.late.querySelector('.ll-join')!
    this.lateJoin.addEventListener('click', () => this.joinLate())
    this.late.querySelector('.ll-watch')!.addEventListener('click', () => this.startWatch())
    // (the user, 2026-12-15: the buttons would not take the mouse) on a computer the mouse turns the view, so
    // the offer says how to click it: Esc frees the mouse (the pause menu, the offer still over it)
    this.lateHint = this.late.querySelector('.ll-hint')!
    document.addEventListener('pointerlockchange', () => this.hintLate())
    // keys: J joins, V watches (the offer up); arrows (and A / D) switch player while watching
    window.addEventListener('keydown', e => {
      if (!this.active || e.repeat || (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(e.target.tagName))) return
      if (this.watching) {
        if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.cycleWatch(-1)
        else if (e.code === 'ArrowRight' || e.code === 'KeyD') this.cycleWatch(1)
      } else if (this.lateShown) {
        if (e.code === 'KeyJ' && this.lateCan) this.joinLate()
        else if (e.code === 'KeyV') this.startWatch()
      }
    })
  }

  private control: Control
  private hooks: LavaHooks
  private lavaMat: THREE.ShaderMaterial
  private sheet: THREE.Mesh
  private border: THREE.Mesh
  private borderMat: THREE.ShaderMaterial
  /** the border's and the hot zone's shaders are LOW's (compiled again only when the preset crosses LOW) */
  private lowShaders = false
  /** 0 to 1, eased: the red zone is closing in */
  private shrinking = 0
  /** the next safe zone's curtain */
  private next: THREE.Mesh
  private nextMat: THREE.ShaderMaterial
  /** the round's red zone: its stages (sim/lava.ts zonesFor, for the round, island and seed below) and where it is now */
  private zones: Zone[] = []
  private readonly zonesFrom = { seed: NaN, round: -1, cx: 0, cz: 0, half: 0, base: 0, top: 0, cap: 0 }
  private zoneNow: Zone = { x: 0, z: 0, r: 0 }
  /** the player is outside the red zone now */
  private outside = false
  private hot: THREE.Mesh
  private hotMat: THREE.ShaderMaterial
  private beamMat: THREE.ShaderMaterial
  /** the hot zone's square (its middle block) and its ground there (the top of its blocks; NaN: not found yet) */
  private hotX = NaN
  private hotZ = NaN
  private hotGround = NaN
  private readonly hotTops = [0, 0, 0, 0, 0]
  private beam: THREE.Mesh
  private boards: THREE.Mesh
  private boardCanvas = document.createElement('canvas')
  private boardTex: THREE.CanvasTexture
  /** the lobby the boards were placed for (its middle) */
  private boardsX = NaN
  private boardsZ = NaN
  private root = document.createElement('div')
  private lines: HTMLElement
  /** the sidebar shows the lobby's rows (.ls-lobby) */
  private sideLobby = false
  private board: HTMLElement
  private banner: HTMLElement
  /** the lobby's big countdown to the round, and the second it shows (-1: hidden) */
  private count: HTMLElement
  private countTitle: HTMLElement
  private countNum: HTMLElement
  private countSub: HTMLElement
  private countShown = -1
  private toasts: HTMLElement
  private result: HTMLElement

  /** watching the round: whom (a session id; '' none yet), who is still in it (the server's list), when to ask again */
  watching = false
  private watchId = ''
  private watchList: Watched[] = []
  private watchAsk = 0
  /** the camera's heading behind them (eased; NaN: not placed yet), and when the server is told the watch stopped */
  private watchYaw = NaN
  private watchOffAt = 0
  private watchPanel: HTMLElement
  private watchName: HTMLElement
  /** sent onto the island this round (its start, or a late join): no offer to join it then */
  private wasIn = false
  /** in the lobby while a round is on: join it (in its first half) or watch it */
  private late: HTMLElement
  private lateSub: HTMLElement
  private lateHint: HTMLElement
  private lateJoin: HTMLButtonElement
  private lateShown = false
  private lateCan = false
  private lateText = ''

  private room: Room | null = null
  /** in a Lava Survival room */
  active = false
  /** the match clock, run here between the server's updates */
  private clock = 0
  private heard = -999
  private time = 0
  private bannerTimer: ReturnType<typeof setTimeout> | null = null
  private resultTimer: ReturnType<typeof setTimeout> | null = null
  /** the sidebar's rows and what each shows (set only when it changes) */
  private rows: SideRow[] = []
  private boardText = ''
  private sideTimer = 0
  /** the lobby countdown's last whole second (a tick for each of the last five) */
  private tickAt = 99
  /** a banner's sound waits a moment, so the one right after it (BOUNTY ON YOU! after BOUNTY!) takes its place */
  private bannerSound: ReturnType<typeof setTimeout> | null = null
  /** the boil last passed to the sound (only changes are) */
  private boil = 0
  private boilFlood = false
  /** the hot zone's points this round (each chimes a step higher, four steps round) */
  private hotChimes = 0

  private borderRing = { cx: 0, cz: 0, r: ARENA_HALF }
  /** a move the server asked for before the player was in the world */
  private pendingGo: { x: number; y: number; z: number; to: 'arena' | 'lobby' } | null = null
  /** the lava's surface now (-Infinity when there is none) */
  level = -Infinity
  /** the player is near the arena (else: in the lobby) */
  private atArena = false
  /** in a match room and in the lobby (not at the arena): the player sees themselves in third person there */
  get inLobby() {
    return this.active && !this.atArena && !!this.room?.state?.lava
  }
  /** seconds before the next put-back after a fall off the lobby island */
  private rescueWait = 0
  /**
   * Dying in the round, the death screen's button waits for the match's word: out (lava_out), or taken
   * down by another player and back on the island soon (lava_down, then lava_go). Until when it waits
   * at most (performance.now ms; 0: not waiting), when they are back, by whom, the seconds shown
   */
  private holdUntil = 0
  private downUntil = 0
  private downBy = ''
  private downShown = -1

  /** Control's gate: the arena while the round is on (under the flood's cap), the build zone in the lobby */
  private mayEdit = (x: number, y: number, z: number) => {
    const ls = this.room?.state?.lava
    if (!ls) return true
    if (this.atArena) return ls.phase === PHASE_ROUND && arenaEditable(x, y, z, ls.cx, ls.cz, ls.cap, ls.half || ARENA_HALF)
    return zoneEditable(x, y, z, ls.lx, ls.lz)
  }

  /** a room was joined: listen to the match when it is a Lava Survival one */
  attach(room: Room) {
    this.room = room
    room.onMessage('lava_go', (m: { x: number; y: number; z: number; to: 'arena' | 'lobby' }) => {
      if (!m || ![m.x, m.y, m.z].every(Number.isFinite)) return
      this.hideResult()
      // (back on the island after being taken down, or anywhere new: the death screen goes)
      this.holdUntil = this.downUntil = 0
      const to = m.to === 'arena' ? 'arena' : 'lobby'
      // onto the island (the round's start, a late join): not watching any more
      if (to === 'arena') {
        this.wasIn = true
        this.stopWatch(false)
      }
      // still entering the world (a round began meanwhile): done as soon as the player is in
      this.pendingGo = this.hooks.go(m.x, m.y, m.z, to) ? null : { x: m.x, y: m.y, z: m.z, to }
    })
    room.onMessage('lava_banner', (m: { title?: string; sub?: string }) => {
      if (!m) return
      const title = String(m.title ?? '')
      this.showBanner(title, String(m.sub ?? ''))
      this.bannerSoundFor(title)
    })
    room.onMessage('lava_point', (m: { n?: number; why?: string }) => {
      if (!m) return
      const why = String(m.why ?? '')
      // (double points: the user, 2026-12-15, a kill then shows as two kills)
      this.toast(why === 'Kill x2' ? `+${m.n ?? 2} Kill x2: counts as 2 kills` : `+${m.n ?? 1} ${why}`)
      // a kill clinks coins (higher for a double, higher still for a bounty), the hot zone chimes softly (a
      // little higher each point), the win has the round's end for its sound
      if (why === 'Hot zone') this.sound('xp', ((this.hotChimes++ % 4) - 1) * 150)
      else if (why !== 'Winner') this.sound('lava_point', why === 'Bounty claimed' ? 500 : why === 'Kill x2' ? 200 : 0)
    })
    // taken down by another player (not into the lava): still in the round, back on the island in a moment
    room.onMessage('lava_down', (m: { by?: string; in?: number }) => {
      if (!m) return
      const secs = Number.isFinite(m.in) ? Math.max(0, Math.min(10, m.in as number)) : 3
      const now = performance.now()
      this.downBy = String(m.by ?? 'a player')
      this.downUntil = now + secs * 1000
      // (the server's lava_go brings them back; should it never come, the button is theirs a while later)
      this.holdUntil = this.downUntil + 4000
      this.downShown = -1
      this.hooks.hold('Respawning...')
      this.hooks.offerWatch(false)
      this.showDown(now)
      this.sound('lava_out', 500)
    })
    room.onMessage('lava_out', (m: { place?: number; of?: number; by?: string }) => {
      if (!m) return
      this.holdUntil = this.downUntil = 0
      this.hooks.hold(null)
      const by = m.by ? `Slain by ${m.by}` : 'Burnt by the lava'
      this.hooks.out("YOU'RE OUT!", `#${m.place ?? '?'} of ${m.of ?? '?'} · ${by}`)
      // (others still play: watch them, or back to the lobby)
      this.hooks.offerWatch(this.room?.state?.lava?.phase === PHASE_ROUND)
      this.sound('lava_out')
    })
    // who is still in the round, and where (asked while watching); none: nothing left to watch
    room.onMessage('lava_watch', (m: { list?: unknown }) => {
      const list: Watched[] = []
      if (m && Array.isArray(m.list))
        for (const e of m.list as Watched[]) if (e && typeof e.id === 'string' && [e.x, e.y, e.z].every(Number.isFinite)) list.push({ id: e.id, name: String(e.name ?? ''), x: e.x, y: e.y, z: e.z })
      this.watchList = list
      if (!this.watching) return
      if (!list.length) return this.stopWatch(true)
      if (!list.some(e => e.id === this.watchId)) this.follow(list[0])
    })
    room.onMessage('lava_end', (m: { winner?: string; points?: number; place?: number; of?: number; mine?: number; kills?: number }) => {
      if (!m) return
      this.stopWatch(false)
      this.hooks.ended()
      this.showResult(m)
      this.sound(m.place === 1 ? 'fanfare' : 'lava_end')
    })
    room.onMessage('lava_burn', () => this.control.survival.damage(100))
  }

  /**
   * the local player just died: in the round at the arena, the death screen's button waits for the
   * match's word (out, or back on the island soon), a few seconds at most
   */
  awaitWord() {
    const ls = this.active ? this.room?.state?.lava : null
    if (!ls || !this.atArena || ls.phase !== PHASE_ROUND) return false
    this.holdUntil = performance.now() + 4000
    this.downUntil = 0
    return true
  }

  /** taken down: the death screen counts down to being back on the island (its words change once a second) */
  private showDown(now: number) {
    const s = Math.max(0, Math.ceil((this.downUntil - now) / 1000))
    if (s === this.downShown) return
    this.downShown = s
    this.hooks.out('SLAIN!', `By ${this.downBy} · Back on the island ${s > 0 ? `in ${s}` : 'now'}`)
  }

  /** left the room (or it was not a Lava Survival one) */
  detach() {
    this.stopWatch(false)
    this.watchOffAt = 0
    this.room = null
    this.pendingGo = null
    this.holdUntil = this.downUntil = 0
    this.setActive(false)
  }

  setActive(on: boolean) {
    if (on === this.active) return
    this.active = on
    if (!on) {
      this.atArena = false
    }
    this.root.classList.toggle('hidden', !on)
    document.body.classList.toggle('lava-mode', on)
    this.control.editGate = on ? this.mayEdit : null
    if (!on) {
      this.stopWatch(false)
      this.showLate(false, false, '')
      for (const m of [this.sheet, this.border, this.next, this.hot, this.beam, this.boards]) m.visible = false
      this.showCount(-1, 0, 0)
      this.level = -Infinity
      ;(terrainUniforms.uZone.value as THREE.Vector4).w = 0
      this.control.lavaSheet = -Infinity
      this.control.border = null
      this.control.safeFall = false
      this.control.fastBreak = false
      this.hideResult()
      if (this.bannerSound) clearTimeout(this.bannerSound)
      this.bannerSound = null
      this.setBoil(0, false)
    }
  }

  /** watch the round: out of it (the death screen's Spectate) or from the lobby (the offer); the server lists who to follow */
  startWatch() {
    const ls = this.active ? this.room?.state?.lava : null
    if (!ls || ls.phase !== PHASE_ROUND || this.watching || !this.room) return
    this.watching = true
    this.watchId = ''
    this.watchYaw = NaN
    this.watchOffAt = 0
    this.watchAsk = WATCH_ASK
    this.control.watching = true
    document.body.classList.add('lava-watching')
    this.watchName.textContent = 'Finding players...'
    this.watchPanel.classList.remove('hidden')
    this.showLate(false, false, '')
    // (the panel's buttons want the mouse; watching counts as a screen open, so no pause menu comes: main.ts)
    if (document.pointerLockElement) document.exitPointerLock()
    this.hooks.closeMenu()
    this.room.send('lava_watch', { on: true })
  }

  /** stop watching; leave: the player asked (Back to Lobby, nobody left): one still dead comes back in the lobby */
  stopWatch(leave: boolean) {
    if (!this.watching) return
    this.watching = false
    this.watchId = ''
    this.control.watching = false
    document.body.classList.remove('lava-watching')
    this.watchPanel.classList.add('hidden')
    // (the server lets the watcher be seen again a moment later, from where the body is by then)
    this.watchOffAt = performance.now() + WATCH_OFF_MS
    if (leave) this.hooks.leaveWatch()
  }

  /** follow this one (the camera eases after them) */
  private follow(e: Watched) {
    this.watchId = e.id
    this.watchName.textContent = e.name || 'Player'
  }

  /** the next one (d 1) or the last one (d -1) still in the round; the list is asked again too */
  private cycleWatch(d: number) {
    if (!this.watching) return
    const list = this.watchList
    if (list.length) {
      const i = list.findIndex(e => e.id === this.watchId)
      this.follow(list[(Math.max(0, i) + d + list.length) % list.length])
      this.watchYaw = NaN
    }
    this.watchAsk = WATCH_ASK
    this.room?.send('lava_watch', { on: true })
  }

  /**
   * Watching: the camera behind whoever is followed, looking at them (main calls this right after Control,
   * before the land and the network update: the land loads and is culled round them, and the server is
   * sent this place as the watcher's). Nothing allocated.
   */
  watchCamera(camera: THREE.Camera, delta: number) {
    if (!this.watching || !this.watchId) return
    const pose = this.hooks.poseOf(this.watchId)
    let x: number, y: number, z: number, ry: number
    if (pose) {
      x = pose.x
      y = pose.y
      z = pose.z
      ry = pose.ry
    } else {
      // (not in view yet: where the server last said; the view follows once the server knows where the watcher looks from)
      let e: Watched | undefined
      for (const w of this.watchList) if (w.id === this.watchId) e = w
      if (!e) return
      x = e.x
      y = e.y
      z = e.z
      ry = Number.isNaN(this.watchYaw) ? 0 : this.watchYaw
    }
    // the heading eases round to theirs (the short way)
    const snap = Number.isNaN(this.watchYaw)
    if (snap) this.watchYaw = ry
    else {
      const d = Math.atan2(Math.sin(ry - this.watchYaw), Math.cos(ry - this.watchYaw))
      this.watchYaw += d * Math.min(1, delta * 2.5)
    }
    let cx = x - Math.sin(this.watchYaw) * WATCH_BACK
    let cy = y + WATCH_UP
    let cz = z - Math.cos(this.watchYaw) * WATCH_BACK
    // in the ground or a tree: closer, a step at a time
    for (let k = 0; k < 6 && SOLID[this.hooks.blockAt(Math.floor(cx), Math.floor(cy), Math.floor(cz))]; k++) {
      cx += (x - cx) * 0.25
      cy += (y + 0.4 - cy) * 0.25
      cz += (z - cz) * 0.25
    }
    const far = (cx - watchEye.x) ** 2 + (cy - watchEye.y) ** 2 + (cz - watchEye.z) ** 2 > 24 * 24
    if (snap || far) watchEye.set(cx, cy, cz)
    else {
      const f = Math.min(1, delta * 6)
      watchEye.x += (cx - watchEye.x) * f
      watchEye.y += (cy - watchEye.y) * f
      watchEye.z += (cz - watchEye.z) * f
    }
    camera.position.copy(watchEye)
    camera.lookAt(x, y + 0.1, z)
  }

  /** join the round on now (its first half: the server checks) */
  private joinLate() {
    if (!this.lateCan || !this.room) return
    this.room.send('lava_late', {})
    this.showLate(false, false, '')
    // a click (or J) over the pause menu: the menu goes and the mouse goes back into the game
    this.hooks.closeMenu()
    if (!document.pointerLockElement && !document.body.classList.contains('mobile')) this.control.control.lock()
  }

  /** the offer's line on how to use it with the mouse (only while the game holds the mouse) */
  private hintLate() {
    const text = this.lateShown && document.pointerLockElement ? 'Keys J / V, or press Esc to click' : ''
    if (this.lateHint.textContent !== text) this.lateHint.textContent = text
  }

  /** the lobby's offer while a round is on: up or not, whether joining is still allowed, its line */
  private showLate(on: boolean, can: boolean, text: string) {
    if (on !== this.lateShown) {
      this.lateShown = on
      this.late.classList.toggle('hidden', !on)
      // (the middle's "Click to play" stood on its buttons on a short window: the offer says what to do)
      document.body.classList.toggle('lava-late-on', on)
    }
    if (can !== this.lateCan) {
      this.lateCan = can
      this.lateJoin.classList.toggle('hidden', !can)
    }
    if (text !== this.lateText) this.lateSub.textContent = this.lateText = text
    this.hintLate()
  }

  update(delta: number) {
    const ls = this.active ? this.room?.state?.lava : null
    if (!ls) return
    // watching: who is still in the round, asked every few seconds; a stop told the server a moment later
    if (this.watching && (this.watchAsk -= delta) <= 0) {
      this.watchAsk = WATCH_ASK
      this.room?.send('lava_watch', { on: true })
    }
    if (this.watchOffAt && performance.now() > this.watchOffAt) {
      this.watchOffAt = 0
      this.room?.send('lava_watch', { on: false })
    }
    const go = this.pendingGo
    if (go && this.hooks.go(go.x, go.y, go.z, go.to)) this.pendingGo = null
    // dead in the round: the death screen's countdown, and its button freed if the match never answers
    if (this.holdUntil) {
      const now = performance.now()
      if (this.downUntil) this.showDown(now)
      if (now > this.holdUntil) {
        this.holdUntil = this.downUntil = 0
        this.hooks.hold(null)
      }
    }
    this.time += delta
    // the clock: the server's, run on here between its updates
    if (ls.clock !== this.heard) {
      this.heard = ls.clock
      if (ls.phase !== PHASE_ROUND || Math.abs(ls.clock - this.clock) > 0.6) this.clock = ls.clock
    } else if (ls.phase === PHASE_ROUND || ls.phase === PHASE_END) this.clock += delta
    else this.clock = Math.max(0, this.clock - delta)
    // the lobby's last five seconds tick, each a little higher (only on the way down: the server's clock
    // nudging this one back up does not tick a second twice; a countdown begun again starts over)
    if (ls.phase === PHASE_LOBBY && ls.clock >= 0) {
      const sec = Math.ceil(this.clock)
      if (sec < this.tickAt) {
        this.tickAt = sec
        if (sec >= 1 && sec <= 5) this.sound('lava_tick', (5 - sec) * 120)
      } else if (sec > this.tickAt + 1) this.tickAt = sec
    } else this.tickAt = 99
    // the lobby's big countdown (its numbers change once a second)
    this.showCount(ls.phase === PHASE_LOBBY && ls.clock >= 0 ? Math.max(1, Math.ceil(this.clock)) : -1, ls.round + 1, ls.total)

    const round = ls.phase === PHASE_ROUND
    const t = this.clock
    // (the results: the lava stays where the round left it)
    const level = round ? lavaLevelAt(t, ls.base, ls.top, ls.cap) : ls.phase === PHASE_END && Number.isFinite(this.level) ? this.level : ls.base
    this.level = level
    // the island's size is the round's (by its players; an older server sends none: the largest)
    const arenaHalf = ls.half || ARENA_HALF
    // the round's red zone: its stages worked out once an island (from the seed, its island and its lava).
    // The lobby already knows the next island (the server's prepare): worked out there, once its countdown
    // runs, not at the round's start (about 40 ms on a slow phone, with everything else starting then)
    const seed = this.room?.state?.seed ?? 0
    const zk = this.zonesFrom
    const zonesNow = round || (ls.phase === PHASE_LOBBY && ls.clock >= 0 && ls.clock < ZONES_IN_LOBBY_AT)
    if (zonesNow && (zk.seed !== seed || zk.cx !== ls.cx || zk.cz !== ls.cz || zk.half !== arenaHalf || zk.base !== ls.base || zk.top !== ls.top || zk.cap !== ls.cap)) {
      zk.seed = seed
      zk.round = ls.round
      zk.cx = ls.cx
      zk.cz = ls.cz
      zk.half = arenaHalf
      zk.base = ls.base
      zk.top = ls.top
      zk.cap = ls.cap
      this.zones = zonesFor(seed, zk)
    }
    // the island is where the player is when not at the lobby (the lobby is far from every island)
    const b = this.control.body
    const bodyAtArena = !nearLobby(b.x, b.z, ls.lx, ls.lz)
    // what is seen: the island while watching the round (from the lobby too: the body stays there), else
    // where the player is
    const atArena = bodyAtArena || this.watching
    const seen = this.watching ? watchEye : b
    this.atArena = atArena
    const live = round && atArena
    const zone = live ? zoneAt(t, this.zones, this.zoneNow) : null
    // (the lava and the zone hurt the body: not while it waits in the lobby, or lies dead, as its owner watches)
    const here = live && !this.watching
    this.control.lavaSheet = here ? level : -Infinity
    // (one object, filled in place: nothing allocated per frame)
    if (zone) {
      this.borderRing.cx = zone.x
      this.borderRing.cz = zone.z
      this.borderRing.r = zone.r
    }
    this.control.border = zone && here ? this.borderRing : null
    this.outside = !!zone && here && !insideZone(b.x, b.z, zone)
    // the lobby: falls do not hurt, the build zone's blocks break quickly, and a fall off the island
    // comes straight back up (the server checks too, once a second)
    this.control.safeFall = !bodyAtArena
    this.control.fastBreak = !bodyAtArena && inBuildZone(b.x, b.y, b.z, ls.lx, ls.lz)
    this.rescueWait -= delta
    if (!bodyAtArena && b.y < LOBBY_Y - 12 && !this.control.survival.dead && this.rescueWait <= 0) {
      this.rescueWait = 1
      // onto the plaza (its middle is the fountain)
      const at = lobbySpot(ls.lx, ls.lz, 0)
      this.hooks.go(at.x, at.y, at.z, 'lobby')
    }

    // a new lobby: a new round to be sent into
    if (ls.phase === PHASE_LOBBY) this.wasIn = false
    // the arches' name boards (the lobby)
    if (ls.lx !== this.boardsX || ls.lz !== this.boardsZ) this.placeBoards(ls.lx, ls.lz)
    this.boards.visible = !atArena

    // the sheet (at the island; before the round the lava waits just under sea level, the sea round the
    // island), under the player wherever they are
    this.sheet.visible = atArena
    if (atArena) {
      this.lavaMat.uniforms.uTime.value = this.time
      this.sheet.position.set(Math.round(seen.x), level, Math.round(seen.z))
    }
    // the walls: from under the lava to a little over the player's feet (their glow is gone above that:
    // no screen covered for nothing), never past the flood's cap
    const wallFoot = ls.base - 4
    const wallTall = Math.max(4, Math.min(ls.cap + 3, Math.max(level + 6, seen.y + WALL_OVER_FEET)) - wallFoot)
    // the red zone (once fighting opens)
    const low = quality.get().name === 'LOW'
    this.border.visible = !!zone
    if (zone) {
      this.border.position.set(zone.x, wallFoot, zone.z)
      this.border.scale.set(zone.r, wallTall, zone.r)
      const u = this.borderMat.uniforms
      u.uTime.value = this.time
      u.uLevel.value = level
      u.uTop.value = ls.cap + 3
      u.uCenter.value.set(zone.x, zone.z)
      u.uPerim.value = perimeterOf(zone.r)
      this.shrinking += ((zoneClosing(t) ? 1 : 0) - this.shrinking) * Math.min(1, delta * 2)
      u.uShrink.value = this.shrinking
    }
    // the land outside the safe circle red, its edge a red line on the ground (voxel/material.ts uZone),
    // pulsing a little while the zone closes in
    const tint = terrainUniforms.uZone.value as THREE.Vector4
    if (zone) tint.set(zone.x, zone.z, zone.r, 0.88 + 0.12 * this.shrinking * Math.sin(this.time * 5))
    else if (tint.w !== 0) tint.w = 0
    // the next safe zone (until the final one)
    const nextAt = zone ? zoneNext(t) : -1
    const next = nextAt > 0 ? this.zones[nextAt] : undefined
    this.next.visible = !!next
    if (next) {
      this.next.position.set(next.x, seen.y - NEXT_UNDER, next.z)
      this.next.scale.set(next.r, NEXT_UNDER + NEXT_OVER, next.r)
      this.nextMat.uniforms.uTime.value = this.time
      this.nextMat.uniforms.uCenter.value.set(next.x, next.z)
      this.nextMat.uniforms.uPerim.value = perimeterOf(next.r)
    }
    if (low !== this.lowShaders) {
      this.lowShaders = low
      for (const m of [this.borderMat, this.hotMat]) {
        if (low) m.defines.LOW = 1
        else delete m.defines.LOW
        m.needsUpdate = true
      }
    }
    // the hot zone
    const hotNow = live && hotOn(t)
    this.hot.visible = hotNow
    if (hotNow) {
      const side = HOT_HALF * 2 + 1
      const tall = low ? 24 : 48
      // standing on its ground (the lava's surface once that is higher)
      if (ls.hx !== this.hotX || ls.hz !== this.hotZ || Number.isNaN(this.hotGround)) {
        this.hotX = ls.hx
        this.hotZ = ls.hz
        this.hotGround = this.groundOf(ls.hx, ls.hz, ls.cap + 4, ls.base - 4)
      }
      this.hot.position.set(ls.hx + 0.5, Number.isNaN(this.hotGround) ? level : Math.max(level, this.hotGround), ls.hz + 0.5)
      this.hot.scale.set(side, tall, side)
      const u = this.hotMat.uniforms
      u.uTime.value = this.time
      u.uSize.value.set(side, tall)
      u.uCenter.value.set(ls.hx + 0.5, ls.hz + 0.5)
    }
    // the bounty's beam (not over yourself)
    const target = live && ls.bounty && ls.bounty !== this.room?.sessionId ? this.room?.state?.players?.get(ls.bounty) : null
    this.beam.visible = !!target && !target.dead
    if (target && this.beam.visible) {
      this.beam.position.set(target.x, target.y + 0.6, target.z)
      this.beam.scale.set(BEAM_WIDE, BEAM_TALL, BEAM_WIDE)
      this.beamMat.uniforms.uTime.value = this.time
      this.beamMat.uniforms.uAxis.value.set(target.x, target.z)
    }

    // the sidebar (and the lobby's offer): a few times a second is plenty
    if ((this.sideTimer -= delta) > 0) return
    this.sideTimer = 0.2
    // in the lobby while a round is on (come in late, or back from it): join it in its first half, or watch it
    const offer = round && !bodyAtArena && !this.watching && !this.wasIn && !this.control.survival.dead
    const can = offer && t < LATE_JOIN_UNTIL
    this.showLate(offer, can, !offer ? '' : can ? `Join now with a starter kit: ${clockText(LATE_JOIN_UNTIL - t + 0.99)} left to join` : 'Half of it is over: watch it, then play the next one')
    // the lava boiling under the player, louder as it comes up (and in the final flood); quiet once dead
    const boiling = here && !this.control.survival.dead
    this.setBoil(boiling ? Math.max(0, Math.min(1, 1 - (b.y - level) / BOIL_HEARD)) : 0, boiling && floodOn(t))
    let shown: number
    // (a phone held upright keeps the lobby's sidebar short: the big countdown is under it)
    const inLobby = ls.phase === PHASE_LOBBY
    if (inLobby !== this.sideLobby) this.lines.parentElement!.classList.toggle('ls-lobby', (this.sideLobby = inLobby))
    if (inLobby) {
      this.sideRow(0, 'flag', '', 'Next round', String(ls.round + 1), '')
      // (bots come with the round, on the island: server/src/rooms/lavaBots.ts BOT_FILL)
      this.sideRow(1, 'player', '', 'Players in room', String(ls.total), '', ls.total < ROUND_FILL ? `Bots join on the island to make ${ROUND_FILL}` : '')
      if (ls.clock < 0) this.sideRow(2, 'hourglass', '', 'Waiting for players...', '', 'ls-wait')
      else this.sideRow(2, 'hourglass', '', 'Round starts in', clockText(this.clock + 0.99), 'ls-soon', 'Then everyone goes to the lava island')
      shown = 3
    } else if (!round) {
      // the results: only that, and when everyone goes back (the user, 2026-12-15: smaller; the lava's 0 blocks
      // and a round time of 0:00 said nothing). The board under it says who won.
      this.sideRow(0, 'flag', '', 'Round over', '', 'ls-next')
      this.sideRow(1, 'hourglass', '', 'Back to the lobby in', clockText(Math.max(0, END_SECONDS - t) + 0.99), '')
      shown = 2
    } else {
      // (the user, 2026-12-14: clear to everyone) the lava as how far under you it is, while you play
      const over = Math.floor(b.y - level)
      // (the lava waits in the sea until the flood: when it comes, until the row under says it (from the
      // end of double points); then how far under you it is)
      if (t < DOUBLE_END) this.sideRow(0, 'lava', '', 'Lava floods in', clockText(FLOOD_AT - t + 0.99), 'ls-lava', 'Collect blocks: build up before it comes')
      else if (here && !this.control.survival.dead) {
        if (b.y < level) this.sideRow(0, 'lava', '', 'IN THE LAVA!', '', 'ls-lava ls-out', 'Jump out and build up, now!')
        else this.sideRow(0, 'lava', '', 'Lava below', over === 1 ? '1 block' : `${over} blocks`, over <= 3 ? 'ls-lava ls-out' : 'ls-lava', over <= 3 ? 'Too close: build up!' : '')
      } else this.sideRow(0, 'lava', '', 'Lava height', `${Math.max(0, Math.floor(level - ls.base))} blocks`, 'ls-lava')
      this.sideRow(1, 'clock', '', 'Round time', clockText(t), '')
      this.sideRow(2, 'heart', '', 'Players alive', String(ls.alive), '', 'Be the last one standing to win')
      // the round's next event in red (LOOT as a tag while fighting is off), then the zone's, flashing while
      // outside it; each with what it means under it
      const next = timelineLine(t)
      if (!next) this.sideRow(3, 'lava', '', 'FINAL FLOOD!', '', 'ls-next ls-out', 'The lava floods up: build as high as you can!')
      else {
        const say = NEXT_SAY[next.label]
        const icon = next.label.startsWith('x2') ? 'star' : next.label.startsWith('Hot') || next.label.startsWith('Final') ? 'lava' : 'sword'
        if (say) this.sideRow(3, icon, say[0], say[1], clockText(next.left + 0.99), 'ls-next', say[2])
        else this.sideRow(3, icon, '', next.label, clockText(next.left + 0.99), 'ls-next')
      }
      shown = 4
      const z = zoneLine(t)
      if (z) {
        if (this.outside) this.sideRow(4, 'zone', '', 'OUTSIDE THE ZONE!', '', 'ls-next ls-zone ls-out', 'It hurts here: run inside the white wall!')
        else {
          const say = ZONE_SAY[z.label]
          this.sideRow(4, 'zone', '', say ? say[0] : z.label, z.left < 0 ? '' : clockText(z.left + 0.99), 'ls-next ls-zone', say ? say[1] : '')
        }
        shown = 5
      } else {
        // the hot zone (7:30-8:30, in the double points) in the zone's row, before the zone is up
        const hz = hotLine(t)
        if (hz) {
          const say = NEXT_SAY[hz.label]
          this.sideRow(4, 'lava', say[0], say[1], clockText(hz.left + 0.99), 'ls-next', say[2])
          shown = 5
        }
      }
    }
    for (let i = shown; i < SIDE_ROWS; i++) {
      const r = this.rows[i]
      if (!r.el.hidden) r.el.hidden = true
      if (!r.hint.hidden) r.hint.hidden = true
    }
    if (ls.board !== this.boardText) {
      this.boardText = ls.board
      let rows: [string, number, number, string?][] = []
      try {
        rows = ls.board ? JSON.parse(ls.board) : []
      } catch {
        rows = []
      }
      // (the user, 2026-12-15: not everyone's points) the round's first two on gold and silver, then you, lit,
      // at your own place, however far down (after a dotted line when places are skipped). You by your
      // session id (a server from before it was sent: by your name)
      const sid = this.room?.sessionId ?? ''
      const p = this.room?.state?.players?.get(sid)
      const me = p ? (p.displayName || p.username || '').trim() || 'Player' : ''
      let html = ''
      for (let i = 0; i < rows.length; i++) {
        const [name, pts, alive, id] = rows[i]
        const mine = id ? id === sid : name === me
        if (i >= BOARD_TOP && !mine) continue
        html += `<li class="${alive ? '' : 'out'}${mine ? ' me' : ''}${mine && i > BOARD_TOP ? ' gap' : ''}"><i class="ls-rank r${i + 1}">${i + 1}</i><span>${escapeHtml(name)}</span>${mine ? '<em class="ls-you">YOU</em>' : ''}<b>${pts}</b></li>`
      }
      this.board.innerHTML = html
    }
  }

  /** one of the sidebar's rows (and what it means, under it: '' none): each part set only when it changes */
  private sideRow(i: number, icon: string, chip: string, label: string, value: string, tone: string, hint = '') {
    const r = this.rows[i]
    if (r.el.hidden) r.el.hidden = false
    if (r.hint.hidden === !!hint) r.hint.hidden = !hint
    if (r.hintS !== hint || r.toneS !== tone) {
      // (the row and its line share one band: the row's lower edge goes under the line)
      r.el.className = `ls-row${tone ? ` ${tone}` : ''}${hint ? ' has-hint' : ''}`
      r.hint.className = tone.includes('ls-next') ? 'ls-hint ls-hint-next' : 'ls-hint'
      if (r.hintS !== hint) r.hint.textContent = hint
      r.hintS = hint
      r.toneS = tone
    }
    if (r.icoS !== icon) {
      r.icoS = icon
      r.ico.style.backgroundImage = sideIcon(icon)
    }
    if (r.chipS !== chip) {
      r.chipS = chip
      r.chip.textContent = chip
      r.chip.hidden = !chip
    }
    if (r.kS !== label) r.k.textContent = r.kS = label
    if (r.vS !== value) r.v.textContent = r.vS = value
  }

  /**
   * The lobby's countdown to the round (the user, 2026-12-14: big, for everyone to see): the round, its
   * seconds left in big digits popping each second (red in the last five), how many are in. `sec` -1: hidden.
   */
  private showCount(sec: number, round: number, players: number) {
    if (sec === this.countShown) return
    this.countShown = sec
    this.count.classList.toggle('hidden', sec < 0)
    if (sec < 0) return
    this.countTitle.textContent = `ROUND ${round} STARTS IN`
    this.countNum.textContent = String(sec)
    this.countSub.textContent = players === 1 ? '1 player · anyone can still join' : `${players} players`
    this.count.classList.toggle('hurry', sec <= 5)
    // (two names for the same pop: switching between them starts it again each second)
    this.count.classList.toggle('tick-a', sec % 2 === 0)
    this.count.classList.toggle('tick-b', sec % 2 === 1)
  }

  /** the boards' canvas: dark wood, a darker frame, gold letters with a dark edge (read against the sky) */
  private drawBoards() {
    const ctx = this.boardCanvas.getContext('2d')
    if (!ctx) return
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.font = `700 38px 'Pixelify Sans', Avenir, Helvetica, Arial, sans-serif`
    for (let r = 0; r < BOARD_ROWS; r++) {
      const y = r * BOARD_H
      ctx.fillStyle = '#4a2f17'
      ctx.fillRect(0, y, BOARD_W, BOARD_H)
      ctx.fillStyle = '#563820'
      for (let k = 0; k < 3; k++) ctx.fillRect(0, y + 14 + k * 17, BOARD_W, 2)
      ctx.strokeStyle = '#24160a'
      ctx.lineWidth = 6
      ctx.strokeRect(3, y + 3, BOARD_W - 6, BOARD_H - 6)
      const text = BOARD_TEXT[r]
      if (!text) continue
      ctx.lineWidth = 7
      ctx.strokeStyle = '#1a0d04'
      ctx.strokeText(text, BOARD_W / 2, y + BOARD_H / 2 + 2)
      ctx.fillStyle = '#ffd34d'
      ctx.fillText(text, BOARD_W / 2, y + BOARD_H / 2 + 2)
    }
    this.boardTex.needsUpdate = true
  }

  /**
   * the boards onto the arches' beams round the lobby's middle (lx, lz), once: BUILD ZONE on the side
   * of each arch that faces the lobby, LOBBY / BACK TO LOBBY on the side facing the build zone
   */
  /**
   * the ground of the hot zone's square: the middle of the tops of its middle and four corners (a pillar
   * someone built, or a hole, does not move it); NaN while its land is not loaded. Once when it opens.
   */
  private groundOf(hx: number, hz: number, from: number, to: number) {
    const tops = this.hotTops
    for (let i = 0; i < 5; i++) {
      const x = hx + (i === 0 ? 0 : i < 3 ? -HOT_HALF : HOT_HALF)
      const z = hz + (i === 0 ? 0 : i % 2 ? -HOT_HALF : HOT_HALF)
      let top = NaN
      for (let y = from; y > to; y--) {
        if (SOLID[this.control.terrain.getBlock(x, y, z)] === 1) {
          top = y + 1
          break
        }
      }
      if (Number.isNaN(top)) return NaN
      tops[i] = top
    }
    tops.sort((a, b) => a - b)
    return tops[2]
  }

  private placeBoards(lx: number, lz: number) {
    this.boardsX = lx
    this.boardsZ = lz
    const g = this.boards.geometry
    const pos = g.attributes.position as THREE.BufferAttribute
    const uv = g.attributes.uv as THREE.BufferAttribute
    const y0 = LOBBY_Y + 5 + (1 - BOARD_TALL) / 2
    const y1 = y0 + BOARD_TALL
    const zc = lz + 0.5
    const half = BOARD_SIDE / 2
    // [the beam's x, its face (-1: the west one, read looking east; 1: the east one), the canvas row]
    const quads = [
      [lx + ARCH_X, -1, 0],
      [lx + ARCH_X, 1, 2],
      [lx + ZONE_X0, -1, 0],
      [lx + ZONE_X0, 1, 1]
    ]
    for (let q = 0; q < quads.length; q++) {
      const [bx, face, row] = quads[q]
      const x = face < 0 ? bx - 0.04 : bx + 1.04
      // left and right as the reader sees them (looking east, +z is on the right; looking west, -z)
      const zl = zc + face * half
      const zr = zc - face * half
      const vt = 1 - row / BOARD_ROWS
      const vb = 1 - (row + 1) / BOARD_ROWS
      const i = q * 4
      pos.setXYZ(i, x, y0, zl)
      pos.setXYZ(i + 1, x, y0, zr)
      pos.setXYZ(i + 2, x, y1, zr)
      pos.setXYZ(i + 3, x, y1, zl)
      uv.setXY(i, 0, vb)
      uv.setXY(i + 1, 1, vb)
      uv.setXY(i + 2, 1, vt)
      uv.setXY(i + 3, 0, vt)
    }
    pos.needsUpdate = true
    uv.needsUpdate = true
    g.computeBoundingSphere()
  }

  /** a sound (only in a Lava Survival room) */
  private sound(name: EffectName, detune = 0) {
    if (this.active) this.control.audio.playEffect(name, detune)
  }

  /** a banner's sound (ROUND n: the round starting), a moment later: a banner right after it takes its place */
  private bannerSoundFor(title: string) {
    const s: [EffectName, number] | undefined = title.startsWith('ROUND ') ? ['lava_start', 0] : BANNER_SOUNDS[title]
    if (!s) return
    if (title.startsWith('ROUND ')) this.hotChimes = 0
    if (this.bannerSound) clearTimeout(this.bannerSound)
    this.bannerSound = setTimeout(() => {
      this.bannerSound = null
      this.sound(s[0], s[1])
    }, 80)
  }

  /** the lava's boil to the sound, when it changed enough to hear */
  private setBoil(near: number, flood: boolean) {
    if (flood === this.boilFlood && Math.abs(near - this.boil) < 0.03 && (near > 0 || this.boil === 0)) return
    this.boil = near
    this.boilFlood = flood
    this.control.audio.setLava(near, flood)
  }

  private showBanner(title: string, sub: string) {
    this.banner.querySelector('.lb-title')!.textContent = title
    this.banner.querySelector('.lb-sub')!.textContent = sub
    // (no forced layout to start it again: reading offsetWidth here laid the page out at once, 45 ms on a
    // slow phone at the round's start) a banner still up takes the new words and pops again two frames on
    if (this.banner.classList.contains('show')) {
      this.banner.classList.remove('show')
      requestAnimationFrame(() => requestAnimationFrame(() => this.banner.classList.add('show')))
    } else this.banner.classList.add('show')
    if (this.bannerTimer) clearTimeout(this.bannerTimer)
    this.bannerTimer = setTimeout(() => this.banner.classList.remove('show'), 3800)
  }

  private toast(text: string) {
    const el = document.createElement('div')
    el.className = 'lava-toast'
    el.textContent = text
    this.toasts.appendChild(el)
    // at most 4 on screen
    while (this.toasts.childElementCount > 4) this.toasts.firstElementChild?.remove()
    setTimeout(() => el.remove(), 1800)
  }

  private showResult(m: { winner?: string; points?: number; place?: number; of?: number; mine?: number; kills?: number }) {
    this.result.querySelector('.lr-title')!.textContent = m.winner ? `${m.winner} WINS!` : 'NOBODY SURVIVED!'
    this.result.querySelector('.lr-sub')!.textContent = m.winner ? `${m.points ?? 0} POINTS` : 'The lava wins this time'
    this.result.querySelector('.lr-mine')!.textContent = m.place ? `You placed #${m.place} of ${m.of} · ${m.kills ?? 0} kills · ${m.mine ?? 0} points` : 'Next round starts soon'
    this.result.classList.remove('hidden')
    if (this.resultTimer) clearTimeout(this.resultTimer)
    this.resultTimer = setTimeout(() => this.hideResult(), 8500)
  }

  private hideResult() {
    this.result.classList.add('hidden')
  }
}

/** the sidebar's rows at most: the lava, the time, who is alive, the next event, the zone */
const SIDE_ROWS = 5
/** the lobby works the next island's red zone out once its countdown is under this (s) */
const ZONES_IN_LOBBY_AT = 17
/** the board's places shown above your own (the user, 2026-12-15: the first two, then you) */
const BOARD_TOP = 2
interface SideRow {
  el: HTMLElement
  ico: HTMLElement
  chip: HTMLElement
  k: HTMLElement
  v: HTMLElement
  icoS: string
  chipS: string
  kS: string
  /** what the row means, in small letters under it (hidden when there is nothing to say) */
  hint: HTMLElement
  vS: string
  toneS: string
  hintS: string
}

/**
 * The round's next event in words anyone gets (the user, 2026-12-14: clear to everyone), by
 * timelineLine's label: [tag, words, what it means]
 */
const NEXT_SAY: Record<string, [string, string, string]> = {
  'Loot · PvP in': ['LOOT', 'Fighting starts in', 'Mine, craft and build: no fighting yet'],
  'Bounty in': ['', 'Bounty in', `The leader gets marked: kill them for +${POINTS_BOUNTY}`],
  Bounty: ['', 'Bounty ends in', `Kill the marked leader (red beam) for +${POINTS_BOUNTY}`],
  'x2 points in': ['', 'Double points in', 'Then every kill counts as 2 kills'],
  'x2 points': ['', 'Double points end in', `Every kill counts as 2 kills: +${POINTS_KILL * 2} points`],
  'Hot zone in': ['', 'Hot zone in', 'A gold square: stand in it for points'],
  'Hot zone': ['', 'Hot zone ends in', `+${POINTS_HOT} point every ${HOT_EVERY} s in the gold square`],
  'Final flood in': ['', 'Final flood in', 'Then the lava floods up fast: build high!']
}
/** and the red zone's, by zoneLine's label: [words, what it means] */
const ZONE_SAY: Record<string, [string, string]> = {
  'Zone closes in': ['Red zone closes in', 'Stay inside the white wall'],
  'Zone closing': ['Red zone closing', 'Get inside the white wall now'],
  'Final zone': ['Final safe zone', 'Outside the zone hurts']
}
/** under POINTS: how points are won (the user asked what they are) */
const POINTS_LEGEND = `Kill +${POINTS_KILL} (x2 in double points) · Bounty +${POINTS_BOUNTY} · Hot zone +${POINTS_HOT} · Win +${POINTS_WIN}`

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
