import { t } from './i18n'

// The last game, from the core's log: the title's own frames (not the
// generated ones) after the warm-up, its worst moments, its freezes, and
// which frame generation ran against which was asked for. Kept until the
// next game, so a tester sees whether 6x or FSR 4x took.
interface GameReport {
  frames: number
  us: number
  /** The worst of the windows' 99th percentiles, in ms. */
  worstMs: number
  /** Windows with a frame of more than FREEZE_MS. */
  freezes: number
  generator: string
  asked: number
  worked: number
  /** Frame generation went off for the rest of the run. */
  stopped: boolean
}

const reportKey = 'tequila.lastGame'
const WARMUP_MS = 90_000
const FREEZE_MS = 100
/** Fewer frames than this say nothing. */
const ENOUGH_FRAMES = 300

let game: (GameReport & { startedAt: number }) | null = null

function emptyReport(): GameReport {
  return { frames: 0, us: 0, worstMs: 0, freezes: 0, generator: '', asked: 0, worked: 0, stopped: false }
}

function startGame(now = Date.now()): void {
  game = { ...emptyReport(), startedAt: now }
}

function save(): void {
  if (!game || game.frames < ENOUGH_FRAMES) return
  const { startedAt: _, ...report } = game
  try { localStorage.setItem(reportKey, JSON.stringify(report)) } catch { /* session only */ }
}

/** One line of the core's log. */
function gameLine(text: string, now = Date.now()): void {
  if (!game) return
  const on = text.match(/\b(DLSS|FSR) frame generation: on, (\d+) generated to each frame/)
  if (on) {
    game.generator = on[1]
    game.asked = Number(on[2]) + 1
    game.worked = game.asked
    game.stopped = false
  }
  if (/stepped DLSS-G generated frame count down/.test(text)) {
    const active = text.match(/\bactive=(\d+)/)
    if (active) game.worked = Number(active[1]) + 1
  }
  if (/FSR frame generation: the runtime refused \d+ frames/.test(text)) game.worked = 2
  if (/\b(DLSS|FSR) frame generation is off for the rest of the run\b/.test(text)) game.stopped = true
  if (now - game.startedAt < WARMUP_MS) return
  const window = text.match(/\btimes between presents over (\d+) frames:.*?\b99th (\d+(?:\.\d+)?), longest (\d+(?:\.\d+)?);.*\btotal interval (\d+) us\b/)
  if (!window) return
  const [frames, p99, longest, us] = window.slice(1).map(Number)
  if (!(frames > 0 && us > 0)) return
  game.frames += frames
  game.us += us
  game.worstMs = Math.max(game.worstMs, p99)
  if (longest > FREEZE_MS) game.freezes++
  save()
}

function lastGame(): GameReport | null {
  try {
    const report = JSON.parse(localStorage.getItem(reportKey) ?? '') as GameReport
    return report.frames >= ENOUGH_FRAMES ? report : null
  } catch { return null }
}

function generationLine(report: GameReport): string {
  if (!report.generator) return t('{0}: {1}', t('Frame generation'), t('Off'))
  if (report.stopped) return t('Frame generation: {0} turned itself off during the game', report.generator)
  if (report.worked < report.asked) {
    return t('Frame generation: {0} {1}× asked, {2}× worked', report.generator, String(report.asked), String(report.worked))
  }
  return t('{0}: {1}', t('Frame generation'), `${report.generator} ${report.worked}×`)
}

/** The Play page's card, or nothing before a game long enough to say anything. */
function renderLastGame(report = lastGame()): string {
  if (!report) return ''
  const fps = Math.round(report.frames * 1e6 / report.us)
  const low = report.worstMs > 0 ? Math.round(1000 / report.worstMs) : fps
  const lines = [
    t('{0} real FPS on average, {1} at the worst moments', String(fps), String(Math.min(low, fps))),
    t('Freezes longer than 0.1 s: {0}', String(report.freezes)),
    generationLine(report),
  ]
  return `<div class="last-game" role="status">
    <strong class="quick-label">${t('Last game')}</strong>
    ${lines.map(line => `<small class="quick-hint">${line}</small>`).join('')}
  </div>`
}

export { gameLine, generationLine, lastGame, renderLastGame, startGame }
