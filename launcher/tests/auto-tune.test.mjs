import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { launcherScript, statements } from './launcher-source.mjs'

const wanted = {
  'auto-tune.ts': ['multipliers', 'tierPreset', 'autoPlan', 'REAL_FPS', 'load', 'store', 'measuredFor', 'startMeasuring', 'measureLine',
    'appliedKey', 'measuredKey', 'WARMUP_MS', 'ENOUGH_FRAMES', 'session'],
  'runtimePlan.ts': ['vendor'],
}
const nameOf = node => ts.isFunctionDeclaration(node) ? node.name?.text
  : ts.isVariableStatement(node) ? node.declarationList.declarations[0].name.getText() : undefined
const parts = statements.filter(node => wanted[node.getSourceFile().fileName]?.includes(nameOf(node)))
assert.equal(parts.length, 15)
const storage = new Map()
const s = {
  localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
  hardware: { gpu: 'NVIDIA GeForce RTX 5060' }, snapshot: 'A', frameRate: '60', matched: undefined,
  graphicsSnapshot: () => s.snapshot, graphicsPresets: () => [{ id: 'balanced' }], matchesPreset: () => s.matched === 'balanced',
  settingValue: () => s.frameRate,
}
runInNewContext(launcherScript(parts.map(node => node.getText().replace(/^export /, '')).join('\n')), s)

const gib = n => n * 2 ** 30
const rtx5060 = { vendorId: 0x10de, arch: 'blackwell', gpu: 'NVIDIA GeForce RTX 5060', vramBytes: gib(8) }
const rtx3070 = { vendorId: 0x10de, arch: 'ampere', gpu: 'NVIDIA GeForce RTX 3070', vramBytes: gib(8) }
const rtx4090 = { vendorId: 0x10de, arch: 'ada', gpu: 'NVIDIA GeForce RTX 4090', vramBytes: gib(24) }
const radeon780m = { vendorId: 0x1002, arch: 'rdna3', gpu: 'AMD Radeon 780M Graphics', vramBytes: gib(2) }
const rx6700 = { vendorId: 0x1002, arch: 'rdna2', gpu: 'AMD Radeon RX 6700 XT', vramBytes: gib(12) }
const uhd = { vendorId: 0x8086, arch: 'unknown', gpu: 'Intel(R) UHD Graphics', vramBytes: gib(1) }

test('the card picks the preset meant to hold about 30 real FPS', () => {
  assert.equal(s.tierPreset(rtx5060), 'tequila')
  assert.equal(s.tierPreset(rtx4090), 'tequila')
  assert.equal(s.tierPreset(rtx3070), 'balanced')
  assert.equal(s.tierPreset(rx6700), 'balanced')
  assert.equal(s.tierPreset(radeon780m), 'lite')
  assert.equal(s.tierPreset(uhd), 'lite')
  assert.equal(s.tierPreset(undefined), 'lite')
  assert.equal(s.tierPreset({ ...rtx3070, vramBytes: gib(6) }), 'performance')
})

test('frame generation goes no higher than the card can: 6x only on RTX 50, FSR to 4x', () => {
  assert.deepEqual([...s.multipliers(rtx5060)], [2, 3, 4, 6])
  assert.deepEqual([...s.multipliers(rtx4090)], [2, 3, 4])
  assert.deepEqual([...s.multipliers(rtx3070)], [2])
  assert.deepEqual([...s.multipliers(radeon780m)], [2, 3, 4])
})

test('the target FPS sets the cap and the multiplier', () => {
  const plan = (hw, fps, lite) => { const { preset, frameRate, generation, shown } = s.autoPlan(hw, fps, lite); return [preset, frameRate, generation, shown] }
  assert.deepEqual(plan(rtx5060, 30), ['tequila', '30', 'off', 30])
  assert.deepEqual(plan(rtx5060, 40), ['tequila', '40', 'off', 40])
  assert.deepEqual(plan(rtx5060, 60), ['sixty', '60', 'off', 60])
  assert.deepEqual(plan(rtx5060, 120), ['tequila', '60', '4x', 120])
  assert.deepEqual(plan(rtx5060, 144), ['tequila', '60', '6x', 180])
  assert.deepEqual(plan(rtx5060, 500), ['tequila', '60', '6x', 180])
  assert.deepEqual(plan(rtx4090, 240), ['tequila', '60', '4x', 120])
  assert.deepEqual(plan(rtx3070, 90), ['balanced', '60', '2x', 60])
  assert.deepEqual(plan(radeon780m, 60), ['lite', '60', '2x', 60])
  assert.deepEqual(plan(radeon780m, 120), ['lite', '60', '4x', 120])
  assert.deepEqual(plan(rx6700, 90), ['balanced', '60', '3x', 90])
  assert.deepEqual(plan(radeon780m, 25), ['lite', '30', 'off', 30])
  // The Lite edition keeps its preset; an RTX 50 laptop still gets DLSS up to 6x.
  assert.deepEqual(plan(rtx5060, 60, true), ['lite', '60', '2x', 60])
  assert.deepEqual(plan(rtx5060, 180, true), ['lite', '60', '6x', 180])
  assert.deepEqual(plan(rtx5060, 0), ['sixty', '60', 'off', 60])
})

test('a measured preset replaces the 30 FPS guess', () => {
  const plan = (hw, fps, real) => { const { preset, frameRate, generation, shown } = s.autoPlan(hw, fps, false, real); return [preset, frameRate, generation, shown] }
  const measured = fps => preset => preset === 'tequila' ? fps : undefined
  assert.deepEqual(plan(rtx5060, 120, measured(45)), ['tequila', '60', '3x', 135])
  assert.deepEqual(plan(rtx5060, 120, measured(25)), ['tequila', '60', '6x', 150])
  assert.deepEqual(plan(rtx5060, 60, measured(59)), ['tequila', '60', 'off', 60])
  assert.deepEqual(plan(rtx5060, 60, measured(40)), ['sixty', '60', 'off', 60])
  assert.deepEqual(plan(rtx5060, 120, () => undefined), ['tequila', '60', '4x', 120])
})

test('a game is measured after its warm-up, for the preset auto setup left', () => {
  const line = (frames, us) => `times between presents over ${frames} frames: shortest 1.0 ms, median 20.0, 95th percentile 30.0, 99th 40.0, longest 50.0; change from one to the next: median 1.0 ms, 95th percentile 2.0, largest 3.0; total interval ${us} us`
  storage.clear()
  s.localStorage.setItem('tequila.autoApplied', JSON.stringify({ preset: 'tequila', snapshot: 'A' }))
  s.startMeasuring(0)
  s.measureLine(line(600, 10_000_000), 60_000)
  assert.equal(s.measuredFor(s.hardware.gpu, 'tequila'), undefined, 'loading is not counted')
  s.measureLine(line(600, 13_333_333), 100_000)
  assert.equal(s.measuredFor(s.hardware.gpu, 'tequila'), undefined, 'too few frames yet')
  s.measureLine(line(600, 13_333_333), 120_000)
  const got = s.measuredFor(s.hardware.gpu, 'tequila')
  assert.equal(Math.round(got.fps), 45)
  assert.equal(got.capped, false)
  // Changed since: a preset as it stands, or nothing at all.
  s.snapshot = 'B'
  s.matched = 'balanced'
  s.frameRate = '30'
  s.startMeasuring(0)
  s.measureLine(line(1000, 33_400_000), 100_000)
  assert.deepEqual({ ...s.measuredFor(s.hardware.gpu, 'balanced') }, { fps: 1000 * 1e6 / 33_400_000, capped: true })
  s.matched = undefined
  s.startMeasuring(0)
  s.measureLine(line(1000, 10_000_000), 100_000)
  assert.equal(Object.keys(JSON.parse(storage.get('tequila.measuredFps'))).length, 2)
})
