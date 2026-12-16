import { LITE } from './edition'
import { applyGraphicsPreset, applyPreset, graphicsPresets, graphicsSnapshot, matchesPreset } from './graphics-presets'
import { t } from './i18n'
import { compactGpuName, settingValue } from './render'
import { vendor } from './runtimePlan'
import { state } from './state'
import type { Hardware } from './types'
import { views } from './views'

// Auto setup: a preset for this PC's card, then the FPS cap and frame
// generation for the FPS the player asked for. Until this PC has played
// on the preset, the only number known is about 30 real FPS in the city on
// an 8 GB RTX 3070 with DLSS Quality, so each card tier gets the preset
// meant to hold about 30, and frame generation multiplies that. After a
// game on it, the real FPS measured there (the title's own frames, from
// the core's log) take that guess's place.
interface AutoPlan {
  preset: string
  frameRate: string
  generation: string
  shown: number
}

const REAL_FPS = 30
const autoKey = 'tequila.targetFps'
const appliedKey = 'tequila.autoApplied'
const measuredKey = 'tequila.measuredFps'
/** Loading, the menus and shader preparation come first: not counted. */
const WARMUP_MS = 90_000
/** A measurement counts from this many of the title's frames. */
const ENOUGH_FRAMES = 900

/** Real FPS measured on this card with a preset: whether the cap held them down. */
interface Measured { fps: number, capped: boolean }

function load<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? '') as T } catch { return fallback }
}

function store(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* session only */ }
}

function measuredFor(gpu: string | null | undefined, preset: string): Measured | undefined {
  return load<Record<string, Measured>>(measuredKey, {})[`${gpu ?? ''}|${preset}`]
}

/** The frame generation multipliers this card can ask for (6x experimental on RTX 50; FSR's 3x and 4x experimental). */
function multipliers(hw: Hardware | undefined): number[] {
  if (vendor(hw) !== 'nvidia') return [2, 3, 4]
  if (hw?.arch === 'blackwell') return [2, 3, 4, 6]
  if (hw?.arch === 'ada') return [2, 3, 4]
  return [2]
}

/** The preset meant to hold about 30 real FPS on this card. */
function tierPreset(hw: Hardware | undefined): string {
  const gb = (hw?.vramBytes ?? 0) / 2 ** 30
  const kind = vendor(hw)
  // Integrated graphics report a small carve-out or nothing at all.
  if (kind === 'unknown' || gb < 6 || (kind === 'intel' && hw?.arch !== 'arc')) return 'lite'
  if (gb < 8) return 'performance'
  if (kind === 'nvidia' && (hw?.arch === 'ada' || hw?.arch === 'blackwell')) return 'tequila'
  return 'balanced'
}

/** `real`: the real FPS measured with a preset on this card, if it has been. */
function autoPlan(hw: Hardware | undefined, target: number, lite = false, real?: (preset: string) => number | undefined): AutoPlan {
  const base = lite ? 'lite' : tierPreset(hw)
  const fps = Math.max(20, Math.min(360, Math.round(target) || 60))
  const baseFps = real?.(base) ?? REAL_FPS
  if (fps <= 40) {
    const frameRate = fps <= 20 ? '20' : fps <= 30 ? '30' : '40'
    return { preset: base, frameRate, generation: 'off', shown: Number(frameRate) }
  }
  // 60 real frames: the title's own upscaler, no generated frames. Only
  // where the card is meant for more than the Lite preset.
  // A preset measured at 60 needs no other.
  if (fps <= 60 && baseFps >= 57) return { preset: base, frameRate: '60', generation: 'off', shown: 60 }
  if (fps <= 60 && base !== 'lite') return { preset: 'sixty', frameRate: '60', generation: 'off', shown: 60 }
  const steps = multipliers(hw)
  const times = steps.find(step => baseFps * step >= fps) ?? steps[steps.length - 1]
  return { preset: base, frameRate: '60', generation: `${times}x`, shown: Math.round(baseFps * times) }
}

function savedTarget(): number {
  try { return Number(localStorage.getItem(autoKey)) || 60 } catch { return 60 }
}

let lastNote = ''

function applyAutoPlan(target: number): void {
  if (state.hardwarePending) return
  const gpu = state.hardware?.gpu
  const plan = autoPlan(state.hardware, target, LITE, preset => measuredFor(gpu, preset)?.fps)
  const measured = measuredFor(gpu, plan.preset === 'sixty' ? 'sixty' : (LITE ? 'lite' : tierPreset(state.hardware)))
  try { localStorage.setItem(autoKey, String(Math.round(target))) } catch { /* session only */ }
  applyGraphicsPreset(plan.preset)
  // The preset's own frame generation stays where the plan agrees.
  const settings: Record<string, string> = { frame_rate: plan.frameRate }
  if (plan.preset !== 'sixty') settings.frame_generation = plan.generation
  const pins = state.config.linux?.pins
  for (const key of Object.keys(settings)) if (pins?.[key as keyof typeof pins]) delete settings[key]
  applyPreset({ launch: {}, settings })
  // The game played on what this left is measured for its preset.
  store(appliedKey, { preset: plan.preset, snapshot: graphicsSnapshot() })
  const label = graphicsPresets().find(item => item.id === plan.preset)?.label ?? plan.preset
  // 6x anywhere, and FSR above 2x, are experiments.
  const experimental = plan.generation === '6x' || (vendor(state.hardware) !== 'nvidia' && (plan.generation === '3x' || plan.generation === '4x'))
  const generation = plan.generation === 'off' ? t('Off') : plan.generation.replace('x', '×') +
    (experimental ? ` (${t('experimental')})` : '')
  lastNote = measured
    ? t('{0}: {1}, FPS cap {2}, frame generation {3}, target {4} FPS on the counter, from {5} real FPS measured last game.',
      compactGpuName(gpu), t(label), plan.frameRate, generation, String(plan.shown), String(Math.round(measured.fps)))
    : t('{0}: {1}, FPS cap {2}, frame generation {3}, target {4} FPS on the counter. Not measured: check with F9.',
      compactGpuName(gpu), t(label), plan.frameRate, generation, String(plan.shown))
  views.refreshSettingsViewPreservingFocus()
}

// The game being played: what it is measured for, and its frames so far.
let session: { key: string, cap: number, startedAt: number, frames: number, us: number } | null = null

/** At the start of a game: the preset it runs on (the one auto setup left, or a preset as it stands), if any. */
function startMeasuring(now = Date.now()): void {
  session = null
  const applied = load<{ preset?: string, snapshot?: string }>(appliedKey, {})
  const preset = applied.preset && applied.snapshot === graphicsSnapshot()
    ? applied.preset : graphicsPresets().find(matchesPreset)?.id
  if (!preset) return
  const cap = Number(settingValue('frame_rate')) || 0
  session = { key: `${state.hardware?.gpu ?? ''}|${preset}`, cap, startedAt: now, frames: 0, us: 0 }
}

/** A line of the core's log: its times between the title's presents count after the warm-up. */
function measureLine(text: string, now = Date.now()): void {
  if (!session || now - session.startedAt < WARMUP_MS) return
  const report = text.match(/\btimes between presents over (\d+) frames:.*\btotal interval (\d+) us\b/)
  if (!report) return
  const frames = Number(report[1])
  const us = Number(report[2])
  if (!Number.isSafeInteger(frames) || !Number.isSafeInteger(us) || frames <= 0 || us <= 0) return
  session.frames += frames
  session.us += us
  if (session.frames < ENOUGH_FRAMES) return
  const fps = session.frames * 1e6 / session.us
  const all = load<Record<string, Measured>>(measuredKey, {})
  all[session.key] = { fps, capped: session.cap > 0 && fps >= session.cap * 0.9 }
  store(measuredKey, all)
}

function renderAutoRow(): { hint: string; control: string } {
  const disabled = state.hardwarePending ? ' disabled' : ''
  return {
    hint: lastNote || t('Enter the FPS you want: the launcher picks the settings for this PC.'),
    control: `<div class="auto-tune"><input id="auto-fps" class="input num" type="number" min="20" max="360" step="10" value="${savedTarget()}"
      aria-label="${t('Target FPS')}"${disabled}>
      <button type="button" class="btn sm" data-action="auto-tune"${disabled}>${t('Pick')}</button></div>`,
  }
}

export { applyAutoPlan, autoPlan, measureLine, measuredFor, multipliers, renderAutoRow, savedTarget, startMeasuring, tierPreset }
