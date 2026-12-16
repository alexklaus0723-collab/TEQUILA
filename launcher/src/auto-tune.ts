import { LITE } from './edition'
import { applyGraphicsPreset, applyPreset, graphicsPresets } from './graphics-presets'
import { t } from './i18n'
import { compactGpuName } from './render'
import { vendor } from './runtimePlan'
import { state } from './state'
import type { Hardware } from './types'
import { views } from './views'

// Auto setup: a preset for this PC's card, then the FPS cap and frame
// generation for the FPS the player asked for. Nothing here is measured:
// the only number known is about 30 real FPS in the city on an 8 GB RTX
// 3070 with DLSS Quality, so each card tier gets the preset meant to hold
// about 30, and frame generation multiplies that.
interface AutoPlan {
  preset: string
  frameRate: string
  generation: string
  shown: number
}

const REAL_FPS = 30
const autoKey = 'tequila.targetFps'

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

function autoPlan(hw: Hardware | undefined, target: number, lite = false): AutoPlan {
  const base = lite ? 'lite' : tierPreset(hw)
  const fps = Math.max(20, Math.min(360, Math.round(target) || 60))
  if (fps <= 40) {
    const frameRate = fps <= 20 ? '20' : fps <= 30 ? '30' : '40'
    return { preset: base, frameRate, generation: 'off', shown: Number(frameRate) }
  }
  // 60 real frames: the title's own upscaler, no generated frames. Only
  // where the card is meant for more than the Lite preset.
  if (fps <= 60 && base !== 'lite') return { preset: 'sixty', frameRate: '60', generation: 'off', shown: 60 }
  const steps = multipliers(hw)
  const times = steps.find(step => REAL_FPS * step >= fps) ?? steps[steps.length - 1]
  return { preset: base, frameRate: '60', generation: `${times}x`, shown: REAL_FPS * times }
}

function savedTarget(): number {
  try { return Number(localStorage.getItem(autoKey)) || 60 } catch { return 60 }
}

let lastNote = ''

function applyAutoPlan(target: number): void {
  if (state.hardwarePending) return
  const plan = autoPlan(state.hardware, target, LITE)
  try { localStorage.setItem(autoKey, String(Math.round(target))) } catch { /* session only */ }
  applyGraphicsPreset(plan.preset)
  // The preset's own frame generation stays where the plan agrees.
  const settings: Record<string, string> = { frame_rate: plan.frameRate }
  if (plan.preset !== 'sixty') settings.frame_generation = plan.generation
  const pins = state.config.linux?.pins
  for (const key of Object.keys(settings)) if (pins?.[key as keyof typeof pins]) delete settings[key]
  applyPreset({ launch: {}, settings })
  const label = graphicsPresets().find(item => item.id === plan.preset)?.label ?? plan.preset
  // 6x anywhere, and FSR above 2x, are experiments.
  const experimental = plan.generation === '6x' || (vendor(state.hardware) !== 'nvidia' && (plan.generation === '3x' || plan.generation === '4x'))
  const generation = plan.generation === 'off' ? t('Off') : plan.generation.replace('x', '×') +
    (experimental ? ` (${t('experimental')})` : '')
  lastNote = t('{0}: {1}, FPS cap {2}, frame generation {3}, target {4} FPS on the counter. Not measured: check with F9.',
    compactGpuName(state.hardware?.gpu), t(label), plan.frameRate, generation, String(plan.shown))
  views.refreshSettingsViewPreservingFocus()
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

export { applyAutoPlan, autoPlan, multipliers, renderAutoRow, savedTarget, tierPreset }
