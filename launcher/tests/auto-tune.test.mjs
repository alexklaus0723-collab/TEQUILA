import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { launcherScript, statements } from './launcher-source.mjs'

const wanted = { 'auto-tune.ts': ['multipliers', 'tierPreset', 'autoPlan', 'REAL_FPS'], 'runtimePlan.ts': ['vendor'] }
const nameOf = node => ts.isFunctionDeclaration(node) ? node.name?.text
  : ts.isVariableStatement(node) ? node.declarationList.declarations[0].name.getText() : undefined
const parts = statements.filter(node => wanted[node.getSourceFile().fileName]?.includes(nameOf(node)))
assert.equal(parts.length, 5)
const s = {}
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
