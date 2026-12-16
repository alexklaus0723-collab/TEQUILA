import { advancedEngineFields, graphicsTabFields, postfxFields, upscalingTabFields, worldFields } from './controls'
import { t } from './i18n'
import { flushSettingWrites, saveConfig } from './persistence'
import { formatChoiceLabel, isNvidiaGpu, settingValue } from './render'
import { state } from './state'
import { type LaunchOptions, type Values } from './types'
import { views } from './views'

type GraphicsPreset = {
  launch: Partial<LaunchOptions>
  settings: Values
}

type Profile = {
  id: string, label: string, console: string, mode: string, texture: string, draw: string, density: string, blur: string,
  // Only TEQUILA sets the output size; the others keep the player's.
  resolution?: string
  // TEQUILA 60: the title's own upscaler (TAAU) instead of DLSS or FSR, no
  // frame generation, this frame-rate cap, and full shader preparation.
  fps?: string
}

const profiles: Profile[] = [
  { id: 'performance', label: 'Performance', console: 'series-s', mode: 'performance', texture: '1 level down', draw: '80%', density: '65%', blur: 'off' },
  { id: 'balanced', label: 'Balanced', console: 'series-s', mode: 'quality', texture: 'full', draw: '100%', density: '100%', blur: 'default' },
  { id: 'quality', label: 'Quality', console: 'series-x', mode: 'native', texture: 'full', draw: '125%', density: '100%', blur: 'default' },
  // TEQUILA, for an 8 GB RTX 50 card at 2560x1440: Series S keeps the title's memory
  // inside the card (Series X is flagged Heavy VRAM), DLSS Quality renders
  // 1707x960, frame generation doubles the frames shown. Textures stay full;
  // the card budget lowers them only when memory nearly runs out.
  { id: 'tequila', label: 'TEQUILA', console: 'series-s', mode: 'quality', texture: 'full', draw: '125%', density: '100%', blur: 'default', resolution: '2560x1440' },
  // TEQUILA Lite, for weak laptops and integrated graphics (AMD Radeon,
  // Intel): 1920x1080 rendered at 960x540, frame generation 2x (FSR on
  // AMD and Intel, DLSS on RTX). Integrated graphics take their memory
  // from system RAM, so textures drop two levels. Frame generation from a
  // low frame rate adds input lag; FSR and XeSS go no higher than 2x.
  // TEQUILA 60, for real frames rather than generated ones: the title's
  // own upscaler (1920x1080 rendered at 1280x720) costs the card least and
  // has no DLSS or FSR ghosting; no frame generation, whose made-up frames
  // smear at high speed; the cap raised to 60. Fast driving streams the
  // world fastest, so the draw distance stays at 100%, crowds and traffic
  // drop to 65%, and shaders are prepared in full before play (no lazy
  // compilation) so that new stretches of road do not stall on them.
  // Whether 60 is reached depends on the scene: the city is the hardest.
  { id: 'sixty', label: 'TEQUILA 60', console: 'series-s', mode: 'quality', texture: 'full', draw: '100%', density: '65%', blur: 'off', resolution: '1920x1080', fps: '60' },
  { id: 'lite', label: 'TEQUILA Lite', console: 'series-s', mode: 'performance', texture: '2 levels down', draw: '50%', density: '40%', blur: 'off', resolution: '1920x1080' },
]

function presetOverrides(): [string, string][] {
  const pins = state.config.linux?.pins
  if (!pins) return []
  return (['upscaler', 'upscaler_mode', 'frame_generation'] as const)
    .flatMap(key => pins[key] ? [[key, pins[key]]] : [])
}

function upscalingPreset(nvidia: boolean, mode: string): GraphicsPreset {
  const provider = nvidia ? 'dlss' : 'fsr'
  const settings: Values = {
    upscaler: provider, upscaler_mode: mode, frame_generator: provider, frame_generation: '2x',
  }
  // Compute the writable subset once. Matching, preview and apply must agree.
  for (const [key] of presetOverrides()) delete settings[key]
  if (nvidia) settings.reflex = 'on'
  return { launch: nvidia ? { useMfgUnlocker: true } : {}, settings }
}

// No upscaler but the title's own and no frame generation; the player's
// pinned upscaling and frame-rate rows stay as they are.
function realFramesPreset(fps: string): GraphicsPreset {
  const settings: Values = { upscaler: 'off', frame_generation: 'off', frame_rate: fps }
  const pins = state.config.linux?.pins
  for (const key of Object.keys(settings)) if (pins?.[key as keyof typeof pins]) delete settings[key]
  return { launch: { prepareMode: 'full', lazyPipelines: false }, settings }
}

function realFramesLabels(settings: Values, fps: string): string[] {
  return [
    ...('upscaler' in settings ? [t('{0}: {1}', t('Upscaler'), t('Game Default (TAAU)'))] : []),
    ...('frame_generation' in settings ? [t('{0}: {1}', t('Frame generation'), t('Off'))] : []),
    ...('frame_rate' in settings ? [t('{0}: {1}', t('Frame-rate cap'), fps)] : []),
    t('{0}: {1}', t('Shader preparation'), t('Full')),
  ]
}

function graphicsPresets() {
  const nvidia = isNvidiaGpu()
  return profiles.map(profile => {
    const { launch, settings } = profile.fps ? realFramesPreset(profile.fps) : upscalingPreset(nvidia, profile.mode)
    launch.console = profile.console
    if (profile.resolution) launch.resolution = profile.resolution
    Object.assign(settings, {
      texture_detail: profile.texture, draw_scale: profile.draw, crowd_density: profile.density,
      traffic_density: profile.density, motion_blur: profile.blur, depth_of_field: profile.blur,
    })
    const mode = profile.mode === 'native' && !nvidia ? t('Native') : formatChoiceLabel(profile.mode)
    const description = [
      ...(profile.resolution ? [profile.resolution.replace('x', '×')] : []),
      profile.console === 'series-s' ? 'Series S' : 'Series X',
      ...(profile.fps ? realFramesLabels(settings, profile.fps) : presetOverrides().length
        ? [upscalingPresetLabel(nvidia, profile.mode)]
        : [t('{0} {1} + {0} FG 2×', nvidia ? 'DLSS' : 'FSR', mode), ...(nvidia ? [t('Reflex and MFG-Unlocker on')] : [])]),
      t('Textures {0}', formatChoiceLabel(profile.texture)),
      t('Draw distance {0}', profile.draw), t('Crowds and traffic {0}', profile.density),
      t('Motion blur and depth of field {0}', formatChoiceLabel(profile.blur)),
    ].join(' · ')
    return { id: profile.id, label: profile.label, description, launch, settings }
  })
}

// Preserve the player's output size, FPS cap and other independent choices.
// Track them alongside the preset so changing any graphics row also clears it.
function graphicsSnapshot(): string {
  return JSON.stringify([...graphicsTabFields, ...postfxFields, ...upscalingTabFields, ...worldFields, ...advancedEngineFields]
    .map(key => key in state.config.launch ? state.config.launch[key as keyof LaunchOptions] : settingValue(key)))
}

const snapshotKey = 'vodka.graphicsPreset'
let snapshot: string | null = null
function matchesPreset({ launch, settings }: GraphicsPreset): boolean {
  if (state.hardwarePending) return false
  if (!snapshot) {
    try { snapshot = localStorage.getItem(snapshotKey) } catch { /* session only */ }
  }
  return (!snapshot || snapshot === graphicsSnapshot()) &&
    Object.entries(launch).every(([key, value]) => state.config.launch[key as keyof LaunchOptions] === value) &&
    Object.entries(settings).every(([key, value]) => settingValue(key) === value)
}

function applyPreset({ launch, settings }: GraphicsPreset, label?: string): void {
  if (Object.keys(launch).length) {
    Object.assign(state.config.launch, launch)
    void saveConfig().catch(() => undefined) // saveConfig reports the error.
  }
  for (const [key, value] of Object.entries(settings)) {
    state.pendingSettingWrites[key] = value
    if (value === 'default') delete state.values[key]
    else state.values[key] = value
  }
  void flushSettingWrites(label)
}

function applyGraphicsPreset(id: string): void {
  const preset = graphicsPresets().find(item => item.id === id)
  if (!preset || state.hardwarePending) return
  applyPreset(preset, presetOverrides().length ? preset.description : t(preset.label))
  snapshot = graphicsSnapshot()
  try { localStorage.setItem(snapshotKey, snapshot) } catch { /* session only */ }
  views.refreshSettingsViewPreservingFocus()
}

function upscalingPresetLabel(nvidia: boolean, mode = 'quality'): string {
  const overrides = presetOverrides()
  if (overrides.length) {
    const { settings } = upscalingPreset(nvidia, mode)
    const applied = ['upscaler', 'upscaler_mode', 'frame_generator', 'frame_generation']
      .filter(key => key in settings)
      .map(key => t('{0}: {1}', t(state.definitions.get(key)?.label ?? key), formatChoiceLabel(settings[key])))
    if (nvidia) applied.push(t('Reflex and MFG-Unlocker on'))
    const excluded = overrides.map(([key, value]) =>
      t('{0}: {1}', t(state.definitions.get(key)?.label ?? key), formatChoiceLabel(value)))
    return [...applied, t('Unchanged by preset · {0}', excluded.join(', '))].join(' · ')
  }
  return nvidia ? t('DLSS Quality + DLSS FG 2× + Reflex + MFG-Unlocker') : t('FSR Quality + FSR FG 2×')
}

// The Settings shortcut changes only upscaling and frame generation.
function applyBestPreset(): void {
  if (state.hardwarePending) return
  const nvidia = isNvidiaGpu()
  applyPreset(upscalingPreset(nvidia, 'quality'), upscalingPresetLabel(nvidia))
  views.refreshSettingsViewPreservingFocus()
}

export { applyBestPreset, applyGraphicsPreset, applyPreset, graphicsPresets, graphicsSnapshot, matchesPreset, presetOverrides, upscalingPresetLabel }
