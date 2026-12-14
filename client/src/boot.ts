/**
 * The loading screen while the game's code starts (index.html's #boot, styled inline so nothing shows
 * unstyled while the code and stylesheet load): its step line, bar and percent, the lava rising with it.
 * It is not taken away when the code is up: there is no title screen, so it stays (ui/enterScreen.ts keeps
 * it) while the game finds and joins a lobby and the land comes in, and fades out with the player in.
 */
const root = () => document.getElementById('boot')

const stopCreep = () => {
  const w = window as unknown as { __bootTimer?: number }
  if (w.__bootTimer) clearInterval(w.__bootTimer)
  w.__bootTimer = 0
}

export const bootStep = (text: string, percent: number) => {
  const b = root()
  if (!b) return
  stopCreep()
  ;(b.querySelector('.ld-step') as HTMLElement).textContent = text
  ;(b.querySelector('.ld-bar > div') as HTMLElement).style.width = `${percent}%`
  ;(b.querySelector('.ld-pct') as HTMLElement).textContent = `${Math.floor(percent)}%`
  b.style.setProperty('--lv', String(percent / 100))
  b.dataset.pct = String(percent)
}

/**
 * The game cannot start: the loading screen says why and what to try, instead of a blank page or a bar
 * that never fills (index.html's __bootFail; it also catches a browser too old to read the game's code).
 */
export const bootFail = (why: 'webgl' | 'old') => {
  ;(window as unknown as { __bootFail?: (why: string) => void }).__bootFail?.(why)
}

/** the game's code is up: its page may show (under the loading screen, which stays until the player is in) */
export const bootDone = () => {
  stopCreep()
  document.body.classList.add('ready')
}
