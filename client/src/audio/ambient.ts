/**
 * The world's background sounds, made of WebAudio nodes (no sound files) and scheduled by a slow
 * timer (never per frame): birdsong in the day, crickets at night under the open sky (at sunrise and
 * sunset the one fades in as the other fades out, following the daylight), drips and a low wind in caves. Each call is a couple of oscillators or a short noise burst, so it costs next to
 * nothing; quiet, under the music.
 *
 * Weather (weather/index.ts): rain is a loop of filtered noise (muffled under a roof, a deeper roar in
 * a storm) with drops pattering now and then; snow brings a soft wind; thunder rolls in after each
 * flash of lightning, later and quieter the further away it struck. All updated twice a second at most.
 *
 * Lava Survival (lava/index.ts): the rising lava boils under the player: a seamless bed of rumble and
 * small bubbles, and big bubbles bursting on it now and then at different sizes (both made in the synth
 * worker: lavaFx.ts), louder and clearer the closer it comes (and busier in the final flood). Until
 * they are made, a noise loop and gliding blubs stand in. Updated a few times a second at most.
 */

export type Place = 'day' | 'night' | 'cave' | 'none'

export class Ambient {
  private readonly out: GainNode
  private readonly noise: AudioBuffer
  private timer = 0
  private place: Place = 'none'
  /** the daylight out of doors, 0 night .. 1 day: birds by day, crickets by night, a little of both at twilight */
  private light = 1
  private wind: { src: AudioBufferSourceNode; gain: GainNode } | null = null
  private level = 1
  /** the rain loop: hiss (high) and roar (low), their gains follow setWeather() */
  private rainLoop: { src: AudioBufferSourceNode; hiss: GainNode; roar: GainNode; muffle: BiquadFilterNode } | null = null
  private snowWind: { src: AudioBufferSourceNode; gain: GainNode } | null = null
  /** a longer noise for the rain (a 1 s loop is heard repeating); made the first time it rains */
  private rainNoise: AudioBuffer | null = null
  private rain = 0
  private snow = 0
  private storm = 0
  private covered = false
  /** the lava's boil: its loop (made when the lava first comes near) and how near it is, 0..1 */
  private boilLoop: { src: AudioBufferSourceNode; gain: GainNode; lp: BiquadFilterNode; bed: boolean } | null = null
  private boilNoise: AudioBuffer | null = null
  private lava = 0
  private flood = false
  /** the boil made in the synth worker (lavaFx.ts): its bed (a seamless loop) and a big bubble bursting */
  private bed: AudioBuffer | null = null
  private pop: AudioBuffer | null = null

  constructor(private readonly ctx: BaseAudioContext, destination: AudioNode) {
    this.out = ctx.createGain()
    this.out.gain.value = 0
    this.out.connect(destination)
    // one second of noise, reused for drips' splashes and the cave wind
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate)
    const d = this.noise.getChannelData(0)
    let seed = 99
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      d[i] = (seed / 4294967296) * 2 - 1
    }
  }

  /** 0..1 (the master and the game's own music / sound settings apply on top) */
  setVolume(v: number) {
    this.level = v
    this.out.gain.setTargetAtTime(this.timer ? v : 0, this.ctx.currentTime, 0.5)
  }

  start() {
    if (this.timer) return
    this.out.gain.setTargetAtTime(this.level, this.ctx.currentTime, 1)
    this.timer = window.setInterval(() => this.tick(), 400)
  }

  stop() {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = 0
    this.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.4)
  }

  /** where the player is (the game tells it a few times a second); light: the daylight, 0..1 */
  setPlace(place: Place, light = place === 'night' ? 0 : 1) {
    this.light = light
    if (place === this.place) return
    this.place = place
    this.setWind(place === 'cave')
  }

  private tick() {
    const t = this.ctx.currentTime + 0.05
    const r = Math.random()
    // drops on leaves and the ground near by (out of doors)
    if (this.rain > 0.15 && !this.covered && this.place !== 'cave') for (let i = 0; i < 2 + this.storm * 2; i++) if (Math.random() < this.rain * 0.8) this.patter(t + Math.random() * 0.35)
    // the lava under the player (Lava Survival): bubbles bursting, a spit now and then, more the nearer it is
    // (by the square of nearness, as the loop: now and then from well over it, busy at the feet)
    if (this.lava > 0.05) {
      const busy = this.lava * this.lava * (this.flood ? 1.4 : 1)
      if (this.pop) {
        for (let i = 0; i < 2; i++) if (Math.random() < busy * 0.5) this.burst(t + Math.random() * 0.38)
      } else {
        for (let i = 0; i < 3; i++) if (Math.random() < busy * 0.45) this.blub(t + Math.random() * 0.38)
        if (Math.random() < busy * 0.3) this.spit(t + Math.random() * 0.38)
      }
    }
    // birds keep quiet in the rain
    if (this.rain > 0.2 || this.snow > 0.3) {
      if (this.place === 'cave' && r < 0.12) this.drip(t)
      return
    }
    // out of doors: birds as often as it is light, crickets as often as it is dark (both at twilight)
    const outdoors = this.place === 'day' || this.place === 'night'
    if (outdoors && r < 0.22 * this.light) this.bird(t)
    else if (outdoors && r > 1 - 0.5 * (1 - this.light)) this.cricket(t)
    else if (this.place === 'cave' && r < 0.12) this.drip(t)
  }

  /** a bird: two to five quick whistles gliding down or up */
  private bird(t: number) {
    const ctx = this.ctx
    const base = 2200 + Math.random() * 1600
    const notes = 2 + Math.floor(Math.random() * 4)
    const up = Math.random() < 0.5
    for (let i = 0; i < notes; i++) {
      const at = t + i * (0.09 + Math.random() * 0.05)
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      const f0 = base * (1 + (Math.random() - 0.5) * 0.15)
      o.frequency.setValueAtTime(f0, at)
      o.frequency.exponentialRampToValueAtTime(f0 * (up ? 1.35 : 0.72), at + 0.07)
      g.gain.setValueAtTime(0, at)
      g.gain.linearRampToValueAtTime(0.05, at + 0.01)
      g.gain.exponentialRampToValueAtTime(0.0005, at + 0.08)
      o.connect(g).connect(this.out)
      o.start(at)
      o.stop(at + 0.09)
    }
  }

  /** a cricket: a few fast pulses of a high tone */
  private cricket(t: number) {
    const ctx = this.ctx
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.frequency.value = 4300 + Math.random() * 500
    g.gain.setValueAtTime(0, t)
    const pulses = 3 + Math.floor(Math.random() * 3)
    for (let i = 0; i < pulses; i++) {
      const at = t + i * 0.045
      g.gain.setValueAtTime(0.018, at)
      g.gain.setValueAtTime(0, at + 0.022)
    }
    o.connect(g).connect(this.out)
    o.start(t)
    o.stop(t + pulses * 0.045 + 0.05)
  }

  /** a drip: a falling plink with a little splash, echoing */
  private drip(t: number) {
    const ctx = this.ctx
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    const f = 900 + Math.random() * 700
    o.frequency.setValueAtTime(f * 1.5, t)
    o.frequency.exponentialRampToValueAtTime(f, t + 0.05)
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(0.06, t + 0.004)
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.25)
    const echo = ctx.createDelay(0.5)
    echo.delayTime.value = 0.18
    const fb = ctx.createGain()
    fb.gain.value = 0.35
    o.connect(g)
    g.connect(this.out)
    g.connect(echo).connect(fb).connect(echo)
    fb.connect(this.out)
    o.start(t)
    o.stop(t + 0.3)
    // the echo loop fades by itself; its nodes go when nothing references them
  }

  /**
   * The weather where the player is (main.ts, twice a second): rain and snow 0..1, storm 0..1,
   * covered = a roof overhead (the rain is heard muffled).
   */
  setWeather(rain: number, snow: number, storm: number, covered: boolean) {
    const ctx = this.ctx
    const now = ctx.currentTime
    this.rain = rain
    this.snow = snow
    this.storm = storm
    this.covered = covered
    // the rain loop starts with the first drops and stops a while after the last
    if (rain > 0.01 && !this.rainLoop) {
      if (!this.rainNoise) {
        const len = Math.floor(ctx.sampleRate * 2.7)
        this.rainNoise = ctx.createBuffer(1, len, ctx.sampleRate)
        const d = this.rainNoise.getChannelData(0)
        let seed = 7
        let last = 0
        for (let i = 0; i < len; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0
          // a little pinker than white noise: softer, more like rain
          last = last * 0.55 + ((seed / 4294967296) * 2 - 1) * 0.45
          d[i] = last * 1.6
        }
      }
      const src = ctx.createBufferSource()
      src.buffer = this.rainNoise
      src.loop = true
      const hp = ctx.createBiquadFilter()
      hp.type = 'highpass'
      hp.frequency.value = 450
      const muffle = ctx.createBiquadFilter()
      muffle.type = 'lowpass'
      muffle.frequency.value = 6000
      const hiss = ctx.createGain()
      hiss.gain.value = 0
      src.connect(hp).connect(muffle).connect(hiss).connect(this.out)
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 320
      const roar = ctx.createGain()
      roar.gain.value = 0
      src.connect(lp).connect(roar).connect(this.out)
      src.start()
      this.rainLoop = { src, hiss, roar, muffle }
    }
    const loop = this.rainLoop
    if (loop) {
      // kept well under the birds and the steps: a rain you hear, not one that drowns the game (the user
      // found it too loud); a storm adds a little roar, not a wall of noise
      loop.hiss.gain.setTargetAtTime(rain * (covered ? 0.035 : 0.065), now, 1.2)
      loop.roar.gain.setTargetAtTime(rain * (0.022 + 0.06 * storm) * (covered ? 0.7 : 1), now, 1.2)
      loop.muffle.frequency.setTargetAtTime(covered ? 900 : 6000, now, 0.4)
      if (rain <= 0.01) {
        this.rainLoop = null
        loop.hiss.gain.setTargetAtTime(0, now, 0.8)
        loop.roar.gain.setTargetAtTime(0, now, 0.8)
        loop.src.stop(now + 4)
      }
    }
    // snow: a soft wind
    if (snow > 0.01 && !this.snowWind) {
      const src = ctx.createBufferSource()
      src.buffer = this.noise
      src.loop = true
      const f = ctx.createBiquadFilter()
      f.type = 'bandpass'
      f.frequency.value = 420
      f.Q.value = 0.6
      const gain = ctx.createGain()
      gain.gain.value = 0
      src.connect(f).connect(gain).connect(this.out)
      src.start()
      this.snowWind = { src, gain }
    }
    const wind = this.snowWind
    if (wind) {
      wind.gain.gain.setTargetAtTime(snow * (covered ? 0.02 : 0.05), now, 1.5)
      if (snow <= 0.01) {
        this.snowWind = null
        wind.gain.gain.setTargetAtTime(0, now, 0.8)
        wind.src.stop(now + 4)
      }
    }
  }

  /** thunder: a crack and a long rolling rumble, `delay` s after the flash, quieter far off (0..1) */
  thunder(delay: number, loudness: number) {
    if (!this.timer) return
    const ctx = this.ctx
    const t = ctx.currentTime + delay
    const v = loudness * (this.covered ? 0.6 : 1)
    // the rumble: low noise, its filter sliding down, swelling and rolling away over 4 s
    const src = ctx.createBufferSource()
    src.buffer = this.rainNoise ?? this.noise
    src.loop = true
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.setValueAtTime(700, t)
    lp.frequency.exponentialRampToValueAtTime(110, t + 2.5)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(0.38 * v, t + 0.08)
    g.gain.setTargetAtTime(0.2 * v, t + 0.1, 0.4)
    g.gain.linearRampToValueAtTime(0.26 * v, t + 1.2 + Math.random() * 0.6)
    g.gain.exponentialRampToValueAtTime(0.0005, t + 4.5)
    src.connect(lp).connect(g).connect(this.out)
    src.start(t, Math.random() * 0.5)
    src.stop(t + 4.6)
    // close strikes crack first
    if (loudness > 0.55) {
      const c = ctx.createBufferSource()
      c.buffer = this.noise
      const bp = ctx.createBiquadFilter()
      bp.type = 'bandpass'
      bp.frequency.value = 1800
      bp.Q.value = 0.7
      const cg = ctx.createGain()
      cg.gain.setValueAtTime(0.35 * v, t)
      cg.gain.exponentialRampToValueAtTime(0.0005, t + 0.35)
      c.connect(bp).connect(cg).connect(this.out)
      c.start(t, Math.random() * 0.5)
      c.stop(t + 0.4)
    }
  }

  /**
   * Lava Survival (lava/index.ts, a few times a second at most): how near the lava is under the player,
   * 0 (far, or none) .. 1 (at the feet), and the final flood on. The boil's loop starts as the lava comes
   * near and stops a while after it is far again; tick() adds the bubbles.
   */
  setLava(near: number, flood: boolean) {
    const ctx = this.ctx
    const now = ctx.currentTime
    this.lava = near
    this.flood = flood
    if (near > 0.01 && !this.boilLoop) {
      const src = ctx.createBufferSource()
      src.buffer = this.bed ?? this.boil()
      src.loop = true
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 300
      lp.Q.value = 0.9
      const gain = ctx.createGain()
      gain.gain.value = 0
      src.connect(lp).connect(gain).connect(this.out)
      src.start(now, Math.random() * 2)
      this.boilLoop = { src, gain, lp, bed: !!this.bed }
    }
    const loop = this.boilLoop
    if (!loop) return
    // swelling with the square of nearness: a far murmur, a roar at the feet (more so in the flood); the
    // bed's bubbles come through clearer the nearer it is (from far: its rumble)
    if (loop.bed) {
      loop.gain.gain.setTargetAtTime(near * near * (flood ? 0.15 : 0.1), now, 0.5)
      loop.lp.frequency.setTargetAtTime(700 + near * near * 3300 + (flood ? 800 : 0), now, 0.5)
    } else {
      loop.gain.gain.setTargetAtTime(near * near * (flood ? 0.2 : 0.14), now, 0.5)
      loop.lp.frequency.setTargetAtTime(260 + near * 340 + (flood ? 120 : 0), now, 0.5)
    }
    if (near <= 0.01) {
      this.boilLoop = null
      loop.gain.gain.setTargetAtTime(0, now, 0.6)
      loop.src.stop(now + 4)
    }
  }

  /** the boil's sound made ahead (audio/index.ts, in a quiet moment), not as the lava first comes near */
  warmLava() {
    if (!this.bed) this.boil()
  }

  /** the boil's own sounds from the synth worker (lavaFx.ts), as they are made (audio/index.ts) */
  setLavaSound(name: 'lava_bed' | 'lava_pop', buffer: AudioBuffer) {
    if (name === 'lava_bed') this.bed = buffer
    else this.pop = buffer
  }

  /** a big bubble bursting on the lava (lavaFx.ts), a different size each time: bigger is lower and slower */
  private burst(t: number) {
    const ctx = this.ctx
    const s = ctx.createBufferSource()
    s.buffer = this.pop
    s.playbackRate.value = 0.6 + Math.random() * 0.9
    const g = ctx.createGain()
    g.gain.value = (0.05 + Math.random() * 0.07) * (0.25 + 0.75 * this.lava)
    s.connect(g).connect(this.out)
    s.start(t)
  }

  /**
   * the boil's sound, made once: deep noise (white noise summed, leaking: most of it under ~100 Hz)
   * swelling and sinking a few times a second, a burble; 2.6 s (a shorter loop is heard repeating), its
   * end blended into its start so the loop has no seam. At 8000 samples a second (it is filtered under
   * 720 Hz anyway): a sixth of the work and memory of the context's rate (it is made on the main thread)
   */
  private boil() {
    if (this.boilNoise) return this.boilNoise
    // (8000 is in every browser's range today; an old one that refuses it gets the context's own rate)
    let sr = 8000
    let buf: AudioBuffer
    try {
      buf = this.ctx.createBuffer(1, Math.floor(sr * 2.6), sr)
    } catch {
      sr = this.ctx.sampleRate
      buf = this.ctx.createBuffer(1, Math.floor(sr * 2.6), sr)
    }
    const len = Math.floor(sr * 2.6)
    const fade = Math.floor(sr * 0.25)
    const d = buf.getChannelData(0)
    const tail = new Float32Array(fade)
    // the noise's leak: most of it under ~100 Hz, at any rate
    const leak = Math.exp((-2 * Math.PI * 100) / sr)
    let seed = 31
    let y = 0
    let sum = 0
    for (let i = 0; i < len + fade; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      y = y * leak + ((seed / 4294967296) * 2 - 1)
      // (the swells go round a whole number of times in the loop: 7 and 11 in 2.6 s)
      const s = (i % len) / sr
      const swell = 0.45 + 0.55 * Math.abs(Math.sin((Math.PI * 7 * s) / 2.6) * Math.sin((Math.PI * 11 * s) / 2.6 + 1))
      const v = y * swell
      if (i < len) {
        d[i] = v
        sum += v * v
      } else tail[i - len] = v
    }
    for (let i = 0; i < fade; i++) d[i] = d[i] * (i / fade) + tail[i] * (1 - i / fade)
    // to a steady loudness, whatever the noise came out as
    const k = 0.5 / Math.sqrt(sum / len)
    for (let i = 0; i < len; i++) d[i] *= k
    this.boilNoise = buf
    return buf
  }

  /** a bubble bursting on the lava: a low blub gliding up */
  private blub(t: number) {
    const ctx = this.ctx
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    const f = 150 + Math.random() * 210
    const len = 0.05 + Math.random() * 0.07
    o.frequency.setValueAtTime(f, t)
    o.frequency.exponentialRampToValueAtTime(f * (2 + Math.random() * 1.5), t + len)
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime((0.04 + Math.random() * 0.04) * (0.2 + 0.8 * this.lava), t + 0.006)
    g.gain.exponentialRampToValueAtTime(0.0005, t + len + 0.04)
    o.connect(g).connect(this.out)
    o.start(t)
    o.stop(t + len + 0.05)
  }

  /** the lava spitting: one to three tiny dry clicks */
  private spit(t: number) {
    const ctx = this.ctx
    const s = ctx.createBufferSource()
    s.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'highpass'
    f.frequency.value = 1800
    const g = ctx.createGain()
    g.gain.value = 0
    const v = 0.045 * (0.2 + 0.8 * this.lava)
    const n = 1 + Math.floor(Math.random() * 3)
    let at = t
    for (let i = 0; i < n; i++) {
      g.gain.setValueAtTime(v, at)
      g.gain.exponentialRampToValueAtTime(0.0005, at + 0.012)
      at += 0.03 + Math.random() * 0.06
    }
    s.connect(f).connect(g).connect(this.out)
    s.start(t, Math.random() * 0.7)
    s.stop(at + 0.02)
  }

  /** one drop: a tiny high tick */
  private patter(t: number) {
    const ctx = this.ctx
    const s = ctx.createBufferSource()
    s.buffer = this.noise
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'
    f.frequency.value = 2500 + Math.random() * 3000
    f.Q.value = 4
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.03 + Math.random() * 0.025, t)
    g.gain.exponentialRampToValueAtTime(0.0005, t + 0.03)
    s.connect(f).connect(g).connect(this.out)
    s.start(t, Math.random() * 0.9)
    s.stop(t + 0.04)
  }

  /** a soft low wind in caves: looping filtered noise */
  private setWind(on: boolean) {
    const ctx = this.ctx
    if (on && !this.wind) {
      const src = ctx.createBufferSource()
      src.buffer = this.noise
      src.loop = true
      const f = ctx.createBiquadFilter()
      f.type = 'lowpass'
      f.frequency.value = 260
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.gain.setTargetAtTime(0.05, ctx.currentTime, 2)
      src.connect(f).connect(gain).connect(this.out)
      src.start()
      this.wind = { src, gain }
    } else if (!on && this.wind) {
      const w = this.wind
      this.wind = null
      w.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.8)
      w.src.stop(ctx.currentTime + 3)
    }
  }
}
