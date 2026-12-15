/**
 * Boxity leaderboards (the user, 2026-12-15: points, wins and time played, each the total over every round
 * played: 12 points in one round and 5 in the next make 17).
 *
 * Every board is 'sum': Boxity adds up what is sent, so the server sends only what was just gained.
 * Weekly boards: Boxity shows This Week and All Time (the total ever) for each.
 *
 * The browser declares them right after the SDK starts (client bloxity/index.ts: that shows Boxity's
 * trophy button); the server sends them with its reports too (bloxity/leaderboard.ts), and only the
 * server submits scores. Ids are permanent, and the first declaration creates a board: after that its
 * settings are changed in the Boxity dashboard, never here.
 */
export const BOARD_POINTS = 'points'
export const BOARD_WINS = 'wins'
export const BOARD_MINUTES = 'minutes'

export const LAVA_BOARDS = [
  { id: BOARD_POINTS, label: 'Points', order: 'desc', mode: 'sum', format: 'number', reset: 'weekly' },
  { id: BOARD_WINS, label: 'Wins', order: 'desc', mode: 'sum', format: 'number', reset: 'weekly' },
  { id: BOARD_MINUTES, label: 'Minutes Played', order: 'desc', mode: 'sum', format: 'number', reset: 'weekly' }
]
