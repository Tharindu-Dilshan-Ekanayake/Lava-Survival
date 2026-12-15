/**
 * Lava Survival's sounds, modelled on the real things they stand for (all original, made in code in the
 * synth worker like every other sound here, no files):
 *  - the lobby's last seconds: a wood block (its body's ringing modes and the stick's click);
 *  - a round starting: a big drum (a stretched skin's modes, its pitch dropping as the skin settles)
 *    under a brass call (a horn's harmonics brightening as it gets louder, the lips scooping into the
 *    note, vibrato once held, breath);
 *  - the lava rising and the final flood: molten rock (a deep rumble, thick bubbles swelling and
 *    bursting with a spit of air and drops of spatter, the crust crackling; the flood an earth boom
 *    and a wave of it rolling in);
 *  - a bounty: two strikes of a real bell (its hum, prime, minor-third tierce, quint and nominal, each
 *    partial a close pair that beats);
 *  - the red zone closing in: a heartbeat on a big drum under a dark swelling chord and a rush of air;
 *  - a point: two coins clinking;
 *  - out of the round: falling into lava (a heavy plop, then a sizzle) under a low falling note;
 *  - the round over: a tam-tam (inharmonic partials, the high ones blooming after the strike);
 *  - the boil heard near the lava (ambient.ts): a seamless bed of rumble and small bubbles, and one
 *    big bubble burst it plays now and then at different sizes.
 * Each is made at its own sample rate (16 kHz for rumbles, 24-32 kHz for most, the context's for the
 * bright ones): smaller buffers, made sooner (at the context's own where a rate is refused: an old
 * Safari takes none under 22.05 kHz). A small room (four combs into two all-passes) gives them space.
 */

type Ctx = BaseAudioContext
type Buf = { buf: AudioBuffer; d: Float32Array; rate: number; n: number }

const TAU = Math.PI * 2
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}

/**
 * a buffer of `seconds` at `rate` (never above the context's own); at the context's own rate where
 * that one is refused (an old Safari takes none under 22.05 kHz)
 */
const alloc = (ctx: Ctx, seconds: number, rate: number): Buf => {
  let r = Math.min(rate, ctx.sampleRate)
  let buf: AudioBuffer
  try {
    buf = ctx.createBuffer(1, Math.floor(seconds * r), r)
  } catch {
    r = ctx.sampleRate
    buf = ctx.createBuffer(1, Math.floor(seconds * r), r)
  }
  return { buf, d: buf.getChannelData(0), rate: r, n: Math.floor(seconds * r) }
}

/** peak to `level`, faded over the last `fade` s (no click at the end) */
const finish = (b: Buf, level: number, fade = 0.012) => {
  const { d, n, rate } = b
  let peak = 0
  for (let i = 0; i < n; i++) {
    const a = Math.abs(d[i])
    if (a > peak) peak = a
  }
  const g = peak > 0 ? level / peak : 0
  const f = Math.max(1, Math.floor(fade * rate))
  for (let i = 0; i < n; i++) d[i] *= g * Math.min(1, (n - i) / f)
  return b.buf
}

/** a two-pole filter (the usual cookbook forms) */
class Biquad {
  private b0 = 0
  private b1 = 0
  private b2 = 0
  private a1 = 0
  private a2 = 0
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0
  constructor(private rate: number) {}
  set(type: 'lp' | 'hp' | 'bp', f: number, q: number) {
    const w = (TAU * Math.min(Math.max(f, 10), this.rate * 0.45)) / this.rate
    const cw = Math.cos(w)
    const al = Math.sin(w) / (2 * q)
    let b0: number
    let b1: number
    let b2: number
    if (type === 'lp') {
      b0 = (1 - cw) / 2
      b1 = 1 - cw
      b2 = b0
    } else if (type === 'hp') {
      b0 = (1 + cw) / 2
      b1 = -(1 + cw)
      b2 = b0
    } else {
      b0 = al
      b1 = 0
      b2 = -al
    }
    const a0 = 1 + al
    this.b0 = b0 / a0
    this.b1 = b1 / a0
    this.b2 = b2 / a0
    this.a1 = (-2 * cw) / a0
    this.a2 = (1 - al) / a0
    return this
  }
  run(x: number) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1
    this.x1 = x
    this.y2 = this.y1
    this.y1 = y
    return y
  }
}

/**
 * One ringing mode: amp * sin * exp(-decay t) from `at` (s), rising in over `attack` (s), its pitch
 * settling from f * (1 + bend) at bendRate (a struck skin's tension, a horn's lips). Modes above the
 * buffer's band are left out (they would fold back down).
 */
const ring = (b: Buf, at: number, f: number, amp: number, decay: number, attack = 0.001, bend = 0, bendRate = 30) => {
  const { d, rate, n } = b
  if (f * (1 + Math.max(0, bend)) > rate * 0.45) return
  const start = Math.floor(at * rate)
  // until it is 80 dB down
  const len = Math.min(n - start, Math.ceil((9.2 / decay + attack) * rate))
  const att = Math.max(1, Math.floor(attack * rate))
  if (!bend) {
    // a damped resonator, two multiplies a sample: y[k] = 2 r cos(w) y[k-1] - r^2 y[k-2] = r^k sin(w k)
    const w = (TAU * f) / rate
    const rr = Math.exp(-decay / rate)
    const c1 = 2 * rr * Math.cos(w)
    const c2 = rr * rr
    let y0 = 0
    let y1 = rr * Math.sin(w)
    for (let i = 1; i < len; i++) {
      d[start + i] += amp * y1 * (i < att ? i / att : 1)
      const y = c1 * y1 - c2 * y0
      y0 = y1
      y1 = y
    }
    return
  }
  let ph = 0
  for (let i = 0; i < len; i++) {
    const t = i / rate
    ph += (TAU * f * (1 + bend * Math.exp(-t * bendRate))) / rate
    d[start + i] += amp * (i < att ? i / att : 1) * Math.exp(-decay * t) * Math.sin(ph)
  }
}

/** noise through a filter (or none) from `at` for `len` s, shaped by env(t) */
const noise = (b: Buf, r: () => number, at: number, len: number, amp: number, filt: Biquad | null, env: (t: number) => number) => {
  const { d, rate, n } = b
  const start = Math.floor(at * rate)
  const m = Math.min(n - start, Math.ceil(len * rate))
  for (let i = 0; i < m; i++) {
    const x = r() * 2 - 1
    d[start + i] += amp * env(i / rate) * (filt ? filt.run(x) : x)
  }
}

/**
 * A thick bubble bursting at the surface of molten rock (size 0..1): its cavity's note rising as the
 * skin stretches and thins, a spit of air as it breaks, and a few drops of spatter landing after.
 */
const bubble = (b: Buf, r: () => number, at: number, size: number, amp: number) => {
  const { d, rate, n } = b
  const f0 = (65 + (1 - size) * 210) * (0.85 + 0.3 * r())
  const life = 0.045 + size * 0.11
  const rise = 1.7 + r() * 1.5
  const start = Math.floor(at * rate)
  const m = Math.min(n - start, Math.ceil((life + 0.008) * rate))
  let ph = 0
  for (let i = 0; i < m; i++) {
    const t = i / rate
    const k = Math.min(1, t / life)
    ph += (TAU * f0 * (1 + (rise - 1) * k * k)) / rate
    // swells as it grows, then the skin goes
    const env = Math.min(1, t / 0.004) * (0.55 + 0.45 * k) * (t < life ? 1 : Math.max(0, 1 - (t - life) / 0.008))
    d[start + i] += amp * env * (Math.sin(ph) + 0.18 * Math.sin(2 * ph))
  }
  // the burst: a short breath of air through the opening
  const burst = new Biquad(rate).set('lp', 900 + 1600 * (1 - size) * r() + 600, 0.8)
  const bl = 0.012 + size * 0.014
  noise(b, r, at + life - 0.004, bl + 0.02, amp * 0.55, burst, t => Math.min(1, t / 0.002) * Math.exp(-t / (bl * 0.5)))
  // spatter: drops landing back on the surface
  const drops = Math.floor(r() * (1 + size * 3.5))
  for (let k = 0; k < drops; k++) {
    const when = at + life + 0.02 + r() * (0.06 + size * 0.1)
    const drop = new Biquad(rate).set('bp', 1300 + r() * 2600, 2.2)
    noise(b, r, when, 0.012, amp * (0.12 + r() * 0.16), drop, t => Math.min(1, t / 0.0008) * Math.exp(-t * 420))
  }
}

/** the crust cracking: sparse sharp ticks (a Poisson stream of `perSec`) through a band */
const crackle = (b: Buf, r: () => number, from: number, to: number, perSec: number, amp: number, centre = 2600) => {
  let t = from + (-Math.log(1 - r()) / perSec)
  while (t < to) {
    const f = new Biquad(b.rate).set('bp', centre * (0.6 + r() * 0.9), 1.4)
    noise(b, r, t, 0.006, amp * (0.3 + r() * 0.7), f, s => Math.exp(-s * 900))
    t += -Math.log(1 - r()) / perSec
  }
}

/** a small room (Freeverb's shape: four damped combs into two all-passes), mixed in at `wet` */
const room = (b: Buf, wet: number, size = 0.75, damp = 0.35) => {
  const { d, rate, n } = b
  const k = rate / 44100
  const combs = [1116, 1188, 1277, 1356].map(l => ({ buf: new Float32Array(Math.max(1, Math.floor(l * k * (0.55 + 0.45 * size)))), i: 0, lp: 0 }))
  const aps = [556, 441].map(l => ({ buf: new Float32Array(Math.max(1, Math.floor(l * k))), i: 0 }))
  const fb = 0.62 + 0.3 * size
  for (let s = 0; s < n; s++) {
    const x = d[s] * 0.2
    let y = 0
    for (const c of combs) {
      const o = c.buf[c.i]
      c.lp = o * (1 - damp) + c.lp * damp
      c.buf[c.i] = x + c.lp * fb
      if (++c.i >= c.buf.length) c.i = 0
      y += o
    }
    for (const a of aps) {
      const o = a.buf[a.i]
      a.buf[a.i] = y + o * 0.5
      if (++a.i >= a.buf.length) a.i = 0
      y = o - y
    }
    d[s] += y * wet
  }
}

/**
 * A big drum (a stretched skin): the circular membrane's modes, each dying faster than the one below,
 * the pitch dropping as the skin settles after the blow, and the stick's thwack.
 */
const drum = (b: Buf, r: () => number, at: number, f: number, amp: number, decay: number) => {
  const ratios = [1, 1.594, 2.136, 2.296, 2.653, 2.918]
  const amps = [1, 0.42, 0.28, 0.2, 0.15, 0.1]
  for (let k = 0; k < ratios.length; k++) ring(b, at, f * ratios[k], amp * amps[k], decay * (1 + k * 0.7), 0.0015, 0.32, 24)
  noise(b, r, at, 0.04, amp * 0.45, new Biquad(b.rate).set('lp', 1100, 0.7), t => Math.min(1, t / 0.0008) * Math.exp(-t * 110))
}

/** sum of sin(h x) * amps[h - 1] for h = 1..count, by the recurrence sin((h+1)x) = 2 cos x sin(hx) - sin((h-1)x) */
const harmonics = (x: number, count: number, amps: ArrayLike<number>) => {
  const c2 = 2 * Math.cos(x)
  let prev = 0
  let cur = Math.sin(x)
  let v = cur * amps[0]
  for (let h = 1; h < count; h++) {
    const next = c2 * cur - prev
    prev = cur
    cur = next
    v += cur * amps[h]
  }
  return v
}

/**
 * A brass note: its harmonics grow brighter as it gets louder (a horn's blare), the lips scoop up into
 * the pitch, vibrato comes in once it is held, a little breath. `len` s held, then let go.
 */
const brass = (b: Buf, r: () => number, at: number, f: number, len: number, amp: number) => {
  const { d, rate, n } = b
  const start = Math.floor(at * rate)
  const m = Math.min(n - start, Math.ceil((len + 0.12) * rate))
  const H = Math.max(1, Math.min(16, Math.floor((rate * 0.45) / f)))
  const lnH: number[] = []
  for (let h = 1; h <= H; h++) lnH.push(Math.log(h))
  const breath = new Biquad(rate).set('bp', 1500, 0.9)
  const harm = new Float64Array(H)
  let ph = 0
  for (let i = 0; i < m; i++) {
    const s = i / rate
    // a quick swell with a little push at the front, held, then let go
    const env = Math.min(1, s / 0.028) * (1 + 0.18 * Math.exp(-(((s - 0.04) / 0.035) ** 2))) * (s < len ? 1 : Math.max(0, 1 - (s - len) / 0.1))
    const vib = 8 * Math.sin(TAU * 5.2 * s) * Math.min(1, Math.max(0, (s - 0.22) / 0.2))
    const cents = -38 * Math.exp(-s / 0.016) + vib
    ph += (TAU * f * Math.pow(2, cents / 1200)) / rate
    // louder: brighter (the harmonics fall off less steeply); worked out every 16 samples
    if ((i & 15) === 0) {
      const p = 2.7 - 1.3 * Math.min(1, env)
      for (let h = 0; h < H; h++) harm[h] = Math.exp(-p * lnH[h])
    }
    d[start + i] += amp * env * (harmonics(ph, H, harm) + 0.05 * breath.run(r() * 2 - 1))
  }
}

/** a bell's partials as [ratio to the prime, loudness, decay /s]: hum, prime, tierce, quint, nominal and the upper ones */
const BELL: [number, number, number][] = [
  [0.5, 0.5, 1.5],
  [1, 0.7, 1.7],
  [1.183, 0.5, 2.3],
  [1.506, 0.26, 2.9],
  [2.0, 0.85, 2.6],
  [2.514, 0.22, 4.4],
  [2.662, 0.3, 4.9],
  [3.011, 0.2, 5.8],
  [4.166, 0.12, 7.4],
  [5.433, 0.07, 9.8]
]

/** a bell struck: every partial a close pair (the bell is not perfectly round: they beat), and the clapper's hit */
const bell = (b: Buf, r: () => number, at: number, prime: number, amp: number) => {
  for (const [ratio, a, dec] of BELL) {
    const f = prime * ratio * (1 + (r() - 0.5) * 0.003)
    ring(b, at, f, amp * a, dec, 0.0008)
    ring(b, at, f * (1.0012 + r() * 0.0015), amp * a * 0.35, dec * 1.1, 0.0008)
  }
  noise(b, r, at, 0.012, amp * 0.3, new Biquad(b.rate).set('bp', 3200, 1.1), t => Math.exp(-t * 600))
}

/** a small metal disc struck (a coin): inharmonic modes ringing a while, a bright tick */
const COIN: [number, number, number][] = [
  [1, 1, 9],
  [1.47, 0.6, 11],
  [2.09, 0.55, 13],
  [2.56, 0.38, 16],
  [3.24, 0.26, 20],
  [4.05, 0.18, 25],
  [5.01, 0.1, 31]
]
const coin = (b: Buf, r: () => number, at: number, f: number, amp: number) => {
  for (const [ratio, a, dec] of COIN) ring(b, at, f * ratio * (1 + (r() - 0.5) * 0.004), amp * a, dec, 0.0004)
  noise(b, r, at, 0.006, amp * 0.5, new Biquad(b.rate).set('hp', 5000, 0.7), t => Math.min(1, t / 0.0003) * Math.exp(-t * 1400))
}

// ---------------------------------------------------------------- the sounds

/** the lobby's last seconds: a wood block struck (it plays higher each second: detune) */
const tick = (ctx: Ctx) => {
  const b = alloc(ctx, 0.14, ctx.sampleRate)
  const r = rng(960)
  ring(b, 0, 430, 0.3, 70, 0.0006)
  ring(b, 0, 1040, 1, 46, 0.0006)
  ring(b, 0, 2830, 0.42, 92, 0.0005)
  ring(b, 0, 5390, 0.16, 170, 0.0004)
  ring(b, 0, 8650, 0.07, 280, 0.0004)
  noise(b, r, 0, 0.006, 0.55, new Biquad(b.rate).set('bp', 4200, 0.8), t => Math.min(1, t / 0.0003) * Math.exp(-t * 1300))
  return finish(b, 0.6, 0.01)
}

/** the round starts: a big drum, then a brass call (a fifth up, the second note held) */
const start = (ctx: Ctx) => {
  const b = alloc(ctx, 1.5, 32000)
  const r = rng(961)
  drum(b, r, 0, 74, 1.25, 5)
  brass(b, r, 0.06, 392, 0.2, 0.42)
  brass(b, r, 0.29, 587.33, 0.78, 0.46)
  room(b, 0.2, 0.7)
  return finish(b, 0.55, 0.15)
}

/** the lava starts to climb: a deep rumble swelling up, thick bubbles bursting, the crust crackling */
const rise = (ctx: Ctx) => {
  const b = alloc(ctx, 2.1, 16000)
  const { d, rate, n } = b
  const r = rng(962)
  const lp = new Biquad(rate)
  let brown = 0
  for (let i = 0; i < n; i++) {
    const t = i / rate
    if ((i & 31) === 0) lp.set('lp', 110 + 170 * Math.min(1, t / 1.4), 0.8)
    brown = (brown + (r() * 2 - 1) * 0.08) * 0.995
    const swell = Math.min(1, t / 0.55) * Math.min(1, (2.1 - t) / 0.6)
    d[i] += (lp.run(brown) * 2.2 + Math.sin(TAU * 41 * t) * 0.12) * swell
  }
  const at = [0.2, 0.41, 0.58, 0.8, 0.97, 1.16, 1.33, 1.52, 1.68]
  at.forEach((t, k) => bubble(b, r, t, 0.35 + 0.6 * r(), 0.55 + 0.25 * (k / at.length)))
  crackle(b, r, 0.3, 1.8, 7, 0.12)
  room(b, 0.12, 0.6)
  return finish(b, 0.6, 0.06)
}

/** a bounty: a low hit and two strikes of a bell falling a tritone (someone is marked) */
const bounty = (ctx: Ctx) => {
  const b = alloc(ctx, 1.7, 32000)
  const r = rng(963)
  drum(b, r, 0, 56, 0.9, 9)
  bell(b, r, 0.015, 659.26, 0.62)
  bell(b, r, 0.27, 466.16, 0.66)
  room(b, 0.2, 0.75)
  return finish(b, 0.45, 0.35)
}

/**
 * The red zone closes in (the user, 2026-12-15: the old two-tone horn sounded like a siren, "mokkdo ekak
 * wage"): a wall of heat coming. Two beats on a big low drum, like a heart, under a dark swell (a low minor
 * chord of buzzing reeds, each a detuned pair, their filter opening and the pitch leaning up as it grows,
 * then closing as it goes) and a rush of air rising with it. FINAL ZONE! plays it lower (detune).
 */
const warn = (ctx: Ctx) => {
  const LEN = 1.75
  const b = alloc(ctx, LEN, 24000)
  const { d, rate, n } = b
  const r = rng(964)
  // the swell: 0 to 1 by 0.95 s (eased), held a moment, gone by the end
  const swellAt = (t: number) => {
    const up = Math.min(1, Math.max(0, (t - 0.04) / 0.9))
    const down = Math.min(1, Math.max(0, (LEN - 0.05 - t) / 0.6))
    return up * up * (3 - 2 * up) * down
  }
  // the chord: G1, G2, B flat 2, D3 (a sawtooth's harmonics each, as many as fit under the band's top)
  const notes = [49, 98, 116.54, 146.83]
  const loud = [0.55, 1, 0.6, 0.5]
  const H = 20
  const saw = new Float64Array(H)
  for (let h = 0; h < H; h++) saw[h] = 1 / (h + 1)
  const ph = new Float64Array(notes.length * 2)
  const lp = new Biquad(rate)
  const lp2 = new Biquad(rate)
  const air = new Biquad(rate)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const sw = swellAt(t)
    if ((i & 31) === 0) {
      lp.set('lp', 150 + 2200 * sw * sw, 1.1)
      lp2.set('lp', 150 + 2200 * sw * sw, 0.7)
      air.set('bp', 350 + 2100 * sw, 1.3)
    }
    // leaning up as it grows (40 cents), a slow shared waver
    const bend = Math.pow(2, (40 * sw + 6 * Math.sin(TAU * 3.1 * t)) / 1200)
    let v = 0
    for (let k = 0; k < notes.length; k++) {
      const f = notes[k] * bend
      const top = Math.min(H, Math.max(1, Math.floor((rate * 0.45) / (f * 1.004))))
      ph[2 * k] += (TAU * f) / rate
      ph[2 * k + 1] += (TAU * f * 1.004) / rate
      v += loud[k] * (harmonics(ph[2 * k], top, saw) + harmonics(ph[2 * k + 1], top, saw))
    }
    d[i] += lp2.run(lp.run(v * 0.18)) * sw + air.run(r() * 2 - 1) * 0.3 * sw * sw
  }
  // the heartbeat: two low hits, the second a little lower and softer
  drum(b, r, 0, 62, 1.3, 6)
  drum(b, r, 0.21, 55, 1, 7)
  room(b, 0.18, 0.8)
  return finish(b, 0.6, 0.25)
}

/** the final flood: an earth boom, then a wave of molten rock rolling in, bubbling and crackling */
const flood = (ctx: Ctx) => {
  const b = alloc(ctx, 2.7, 16000)
  const { d, rate, n } = b
  const r = rng(965)
  const roarLp = new Biquad(rate)
  const wave = new Biquad(rate)
  let brown = 0
  let ph = 0
  for (let i = 0; i < n; i++) {
    const t = i / rate
    if ((i & 31) === 0) {
      // the wave: the roar opens up as it rises, closing again as it rolls on
      roarLp.set('lp', 160 + 760 * Math.min(1, t / 0.7) * Math.exp(-Math.max(0, t - 0.9) * 0.9), 0.7)
      wave.set('bp', 420 + 1500 * Math.min(1, t / 1.1) * Math.exp(-Math.max(0, t - 1.1) * 1.2), 0.9)
    }
    brown = (brown + (r() * 2 - 1) * 0.08) * 0.996
    ph += (TAU * (28 + 30 * Math.exp(-t * 3.5))) / rate
    const boom = Math.sin(ph) * Math.exp(-t * 1.5) * 0.85 * Math.min(1, t / 0.004)
    const swell = Math.min(1, t / 0.6) * Math.min(1, (2.7 - t) / 0.8)
    const x = r() * 2 - 1
    d[i] += boom + (roarLp.run(brown) * 1.6 + wave.run(x) * 0.95 * Math.min(1, t / 0.9)) * swell
  }
  // the ground cracking at the boom
  noise(b, r, 0, 0.09, 0.7, new Biquad(rate).set('bp', 620, 0.9), t => Math.min(1, t / 0.002) * Math.exp(-t * 38))
  // bursting all through it
  let t = 0.25
  while (t < 2.3) {
    bubble(b, r, t, 0.4 + 0.6 * r(), 0.45 + 0.3 * r())
    t += 0.05 + r() * 0.13
  }
  crackle(b, r, 0.05, 1.8, 22, 0.16, 2200)
  room(b, 0.2, 0.85)
  return finish(b, 0.65, 0.1)
}

/** a point: two coins clinking (the game plays it higher for double points and a claimed bounty) */
const point = (ctx: Ctx) => {
  const b = alloc(ctx, 0.62, ctx.sampleRate)
  const r = rng(966)
  coin(b, r, 0, 2000, 1)
  coin(b, r, 0.075, 2250, 0.78)
  room(b, 0.08, 0.4)
  return finish(b, 0.7, 0.05)
}

/** out of the round: falling into lava (a heavy plop, then a sizzle) under a low note falling away */
const out = (ctx: Ctx) => {
  const b = alloc(ctx, 1.45, 24000)
  const { d, rate, n } = b
  const r = rng(967)
  // the plop: a heavy body into something thick
  ring(b, 0, 70, 0.55, 11, 0.002, 0.45, 18)
  noise(b, r, 0, 0.18, 0.35, new Biquad(rate).set('lp', 1300, 0.7), t => Math.min(1, t / 0.003) * Math.exp(-t * 26))
  bubble(b, r, 0.05, 0.95, 0.35)
  // the sizzle: steam hissing through spits and crackles, swelling a moment, then dying away
  const hiss = new Biquad(rate).set('bp', 4600, 0.65)
  let grain = 0
  for (let i = Math.floor(0.05 * rate); i < n; i++) {
    const t = i / rate
    grain += ((r() < 0.04 ? 1 : 0) - grain) * 0.08
    const env = Math.min(1, (t - 0.05) / 0.12) * Math.exp(-(t - 0.05) * 2.6)
    d[i] += hiss.run(r() * 2 - 1) * env * (0.35 + 1.4 * grain) * 0.8
  }
  crackle(b, r, 0.1, 1.0, 16, 0.14, 3200)
  // the note: low and soft, falling a fifth
  let ph = 0
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const f = 220 * Math.pow(2, (-7 * Math.min(1, Math.max(0, (t - 0.15) / 0.9))) / 12)
    ph += (TAU * f) / rate
    const env = Math.min(1, t / 0.06) * Math.exp(-t * 1.6)
    d[i] += (Math.sin(ph) + 0.3 * Math.sin(2 * ph) + 0.12 * Math.sin(3 * ph)) * env * 0.45
  }
  room(b, 0.12, 0.6)
  return finish(b, 0.55, 0.08)
}

/**
 * The round is over: a tam-tam struck. Its many inharmonic partials reach far up; the strike sounds
 * the low ones and the energy then spreads upwards, so the high ones bloom a moment later (and a
 * shimmer of noise with them) while the low ones ring on longest.
 */
const end = (ctx: Ctx) => {
  const b = alloc(ctx, 2.8, 24000)
  const { d, rate, n } = b
  const r = rng(968)
  // partials spread evenly in pitch from 82 Hz to about 6 kHz, each a little off
  const count = 30
  for (let k = 0; k < count; k++) {
    const pos = k / (count - 1)
    const f = 82 * Math.pow(2, pos * 6.2) * (1 + (r() - 0.5) * 0.06)
    const amp = (0.25 + 0.75 * (1 - pos)) * (0.6 + 0.4 * r())
    const attack = 0.004 + pos * pos * 0.45
    ring(b, 0, f, amp, 0.7 + pos * 3.2, attack)
    if (k < 6) ring(b, 0, f * 1.0035, amp * 0.4, 0.8 + pos * 3.2, attack)
  }
  // the shimmer: bright noise swelling after the strike, then fading
  const shim = new Biquad(rate).set('bp', 3800, 0.6)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    d[i] += shim.run(r() * 2 - 1) * 0.22 * Math.min(1, t / 0.35) * Math.exp(-t * 1.6)
  }
  // the mallet
  noise(b, r, 0, 0.05, 0.8, new Biquad(rate).set('lp', 420, 0.8), t => Math.min(1, t / 0.002) * Math.exp(-t * 60))
  room(b, 0.24, 0.85)
  return finish(b, 0.6, 0.5)
}

/** how long the boil's bed loops (s) */
const BED_SECONDS = 4

/**
 * The boil near the lava (ambient.ts loops it): a deep rumble breathing slowly and small bubbles
 * bursting all through it, seamless (made longer, its tail laid over its start).
 */
const bed = (ctx: Ctx) => {
  const over = 0.35
  const full = alloc(ctx, BED_SECONDS + over, 16000)
  const { d, n, rate } = full
  const r = rng(969)
  const lp = new Biquad(rate).set('lp', 150, 0.7)
  let brown = 0
  for (let i = 0; i < n; i++) {
    const t = i / rate
    brown = (brown + (r() * 2 - 1) * 0.08) * 0.996
    // whole cycles over the loop: the breathing comes round with it
    const breathe = 0.78 + 0.16 * Math.sin((TAU * 2 * t) / BED_SECONDS) + 0.06 * Math.sin((TAU * 5 * t) / BED_SECONDS + 1)
    d[i] = lp.run(brown) * 2.2 * breathe
  }
  // small bubbles all through it, a texture more than events (the big bursts come on top: lava_pop)
  let t = 0.02
  while (t < BED_SECONDS + over - 0.2) {
    bubble(full, r, t, 0.03 + 0.35 * r() * r(), 0.05 + 0.13 * r())
    t += 0.025 + r() * 0.09
  }
  crackle(full, r, 0, BED_SECONDS + over - 0.05, 4, 0.05, 2400)
  // seamless: the extra tail laid over the start, crossfaded
  const len = Math.floor(BED_SECONDS * rate)
  const x = n - len
  const loop = ctx.createBuffer(1, len, rate)
  const o = loop.getChannelData(0)
  for (let i = 0; i < len; i++) o[i] = d[i]
  for (let i = 0; i < x; i++) {
    const k = i / x
    o[i] = d[i] * Math.sqrt(k) + d[len + i] * Math.sqrt(1 - k)
  }
  // a steady loudness for the ambient's gain: RMS 0.5
  let sum = 0
  for (let i = 0; i < len; i++) sum += o[i] * o[i]
  const g = sum > 0 ? 0.5 / Math.sqrt(sum / len) : 0
  for (let i = 0; i < len; i++) o[i] *= g
  return loop
}

/** one big bubble bursting (ambient.ts plays it now and then, at different sizes: playback rate) */
const pop = (ctx: Ctx) => {
  const b = alloc(ctx, 0.42, 24000)
  const r = rng(970)
  bubble(b, r, 0.005, 0.8, 1)
  return finish(b, 0.8, 0.03)
}

export const LAVA_FX = {
  lava_tick: tick,
  lava_start: start,
  lava_rise: rise,
  lava_bounty: bounty,
  lava_warn: warn,
  lava_flood: flood,
  lava_point: point,
  lava_out: out,
  lava_end: end,
  lava_bed: bed,
  lava_pop: pop
} as const

export type LavaFxName = keyof typeof LAVA_FX
