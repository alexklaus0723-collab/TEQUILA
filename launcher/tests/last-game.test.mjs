import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { launcherScript, statements } from './launcher-source.mjs'

const names = ['emptyReport', 'startGame', 'save', 'gameLine', 'lastGame', 'generationLine', 'renderLastGame',
  'reportKey', 'WARMUP_MS', 'FREEZE_MS', 'ENOUGH_FRAMES', 'game']
const nameOf = node => ts.isFunctionDeclaration(node) ? node.name?.text
  : ts.isVariableStatement(node) ? node.declarationList.declarations[0].name.getText() : undefined
const parts = statements.filter(node => node.getSourceFile().fileName === 'last-game.ts' && names.includes(nameOf(node)))
assert.equal(parts.length, names.length)
const storage = new Map()
const s = {
  localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
  t: (key, ...values) => key.replace(/\{(\d+)\}/g, (_, index) => values[index]),
}
runInNewContext(launcherScript(parts.map(node => node.getText().replace(/^export /, '')).join('\n') + '\nglobalThis.current = () => game'), s)

const window = (frames, p99, longest, us) => `2026-12-17T01:00:00Z  INFO larp_gpu::host: times between presents over ${frames} frames: shortest 10.0 ms, median 20.0, 95th percentile 30.0, 99th ${p99}, longest ${longest}; change from one to the next: median 1.0 ms, 95th percentile 2.0, largest 3.0; total interval ${us} us`

test('the last game counts the title frames after the warm-up, its worst moments and freezes', () => {
  storage.clear()
  s.startGame(0)
  s.gameLine(window(3000, 90.0, 400.0, 60_000_000), 30_000)
  assert.equal(s.lastGame(), null, 'loading is not counted')
  s.gameLine(window(1350, 40.0, 60.0, 30_000_000), 100_000)
  s.gameLine(window(1350, 50.0, 150.0, 30_000_000), 130_000)
  const report = s.lastGame()
  assert.equal(report.frames, 2700)
  assert.equal(report.worstMs, 50)
  assert.equal(report.freezes, 1)
  const html = s.renderLastGame(report)
  assert.match(html, /45 real FPS on average, 20 at the worst moments/)
  assert.match(html, /Freezes longer than 0.1 s: 1/)
  assert.match(html, /Frame generation: Off/)
})

test('frame generation as it ran: stepped down, refused, or off', () => {
  storage.clear()
  s.startGame(0)
  s.gameLine('INFO larp_gpu::dlssfg: DLSS frame generation: on, 5 generated to each frame of the title (6x); Streamline presents and paces generated_each=5', 1000)
  assert.match(s.generationLine(s.current()), /DLSS 6×/)
  s.gameLine('INFO larp_gpu::streamline: Streamline: stepped DLSS-G generated frame count down to what this card supports requested=5 active=3', 2000)
  assert.equal(s.generationLine(s.current()), 'Frame generation: DLSS 6× asked, 4× worked')
  s.startGame(0)
  s.gameLine('INFO larp_gpu::dlssfg: FSR frame generation: on, 3 generated to each frame of the title (4x) generated_each=3', 1000)
  s.gameLine('WARN larp_gpu::fsrfg: FSR frame generation: the runtime refused 3 frames to each of the title\'s; one (2x) from now on asked=3 result=-1', 2000)
  assert.equal(s.generationLine(s.current()), 'Frame generation: FSR 4× asked, 2× worked')
  s.gameLine('ERROR larp_gpu::dlssfg: FSR frame generation is off for the rest of the run: 8 generations failed', 3000)
  assert.match(s.generationLine(s.current()), /turned itself off/)
  assert.equal(s.renderLastGame(null), '')
})
