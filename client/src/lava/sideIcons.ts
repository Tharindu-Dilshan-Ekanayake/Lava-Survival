/**
 * The Lava Survival sidebar's little pictures (the user, 2026-12-14: the sidebar in the game's classic blocky
 * look): 8 x 8 pixel art, drawn once each into a tiny canvas and kept as a data URL for a CSS background
 * (shown scaled up with image-rendering: pixelated). Original art; nothing is loaded.
 */

/** each: its colours by letter ('.' clear), then its eight rows */
const ART: Record<string, [Record<string, string>, string[]]> = {
  // a flame over a lava pool: the lava's height
  lava: [
    { r: '#b8290b', o: '#ff8a1a', y: '#ffe14a' },
    ['...r....', '..rr..r.', '..ror.rr', '.rooorr.', '.royyor.', 'rroyyyor', '.roooor.', '..rrrr..']
  ],
  // a gold clock: the round's time
  clock: [
    { k: '#3b2a10', y: '#ffd84a', w: '#fff3b0' },
    ['..kkkk..', '.kwyyyk.', 'kwykyyyk', 'kyykyyyk', 'kyykkkyk', 'kyyyyyyk', '.kyyyyk.', '..kkkk..']
  ],
  // a heart: how many are alive
  heart: [
    { r: '#e8282b', w: '#ffb3b3', d: '#8a1214' },
    ['........', '.rr..rr.', 'rwrrrrrr', 'rrrrrrrr', '.rrrrrd.', '..rrdd..', '...dd...', '........']
  ],
  // a sword: PvP, the bounty
  sword: [
    { w: '#ffffff', s: '#b4b4b4', k: '#55555a', g: '#e0a91a', h: '#7a4e22' },
    ['......kw', '.....kws', '....kws.', '.g.kws..', '..gws...', '..hg....', '.h..g...', 'h.......']
  ],
  // a star: double points
  star: [
    { y: '#ffe14a', o: '#e89a12' },
    ['...yy...', '...yy...', 'yyyyyyyy', '.yyyyyo.', '..yyyo..', '.yyooyo.', '.yo..oo.', '........']
  ],
  // a target ring: the safe zone
  zone: [
    { r: '#ff5555', w: '#ffffff' },
    ['..rrrr..', '.r....r.', 'r..ww..r', 'r.w..w.r', 'r.w..w.r', 'r..ww..r', '.r....r.', '..rrrr..']
  ],
  // a flag: the round
  flag: [
    { p: '#9a9a9a', f: '#ffaa00', d: '#d4700a' },
    ['.pffff..', '.pfffdf.', '.pffff..', '.p......', '.p......', '.p......', '.p......', 'ppp.....']
  ],
  // a player: how many are in
  player: [
    { h: '#5a3a1a', s: '#e8b98a', b: '#55c3ff', d: '#3a4a8a' },
    ['..hhhh..', '..hssh..', '..ssss..', '...ss...', '.bbbbbb.', '.bbbbbb.', '.bbbbbb.', '.dd..dd.']
  ],
  // an hourglass: the wait for the round
  hourglass: [
    { g: '#8a5a2a', w: '#cfeaff', y: '#ffd84a' },
    ['gggggggg', '.wyyyyw.', '..wyyw..', '...yy...', '...ww...', '..wyyw..', '.yyyyyy.', 'gggggggg']
  ]
}

const urls = new Map<string, string>()

/** a picture's data URL ('' if there is no such picture or no canvas) */
export function sideIcon(name: string): string {
  const had = urls.get(name)
  if (had !== undefined) return had
  const art = ART[name]
  let url = ''
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 8
  const ctx = canvas.getContext('2d')
  if (art && ctx) {
    const [colours, rows] = art
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const c = colours[rows[y][x]]
        if (!c) continue
        ctx.fillStyle = c
        ctx.fillRect(x, y, 1, 1)
      }
    url = `url(${canvas.toDataURL()})`
  }
  urls.set(name, url)
  return url
}

/** every picture made now (while the game loads), so none is made in the middle of a round's start */
export function warmSideIcons() {
  for (const name in ART) sideIcon(name)
}
