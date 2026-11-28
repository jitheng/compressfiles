/**
 * Deep-link presets for the compressor, read from the page URL.
 *
 *   /?tool=image                 → opens the Image tab
 *   /?tool=pdf&target=500        → PDF tab, aims for a file under 500 KB
 *   /?tool=image&level=low       → Image tab with Low compression selected
 *
 * Guide pages link here so a visitor lands on the right tool with the right
 * settings, instead of a generic homepage.
 */

const TOOLS = ['pdf', 'image']
const LEVELS = ['low', 'medium', 'high']

// Target sizes offered in the picker, in KB.
export const TARGET_SIZES_KB = [50, 100, 200, 500, 1024, 2048]

export function parsePreset(search = '') {
  const params = new URLSearchParams(search)

  const tool = TOOLS.includes(params.get('tool')) ? params.get('tool') : null
  const level = LEVELS.includes(params.get('level')) ? params.get('level') : null

  const rawTarget = Number.parseInt(params.get('target'), 10)
  const targetKb = Number.isFinite(rawTarget) && rawTarget >= 10 && rawTarget <= 10240
    ? rawTarget
    : null

  return { tool, level, targetKb }
}

export function readPreset() {
  if (typeof window === 'undefined') return { tool: null, level: null, targetKb: null }
  return parsePreset(window.location.search)
}

/**
 * Starting compression level for a PDF with a size target: the smaller the
 * target, the harder we compress. An explicit ?level= always wins.
 */
export function levelForTarget(targetKb, explicitLevel) {
  if (explicitLevel) return explicitLevel
  if (!targetKb) return 'medium'
  return targetKb <= 1024 ? 'high' : 'medium'
}

export function formatTarget(targetKb) {
  if (!targetKb) return ''
  return targetKb >= 1024 && targetKb % 1024 === 0 ? `${targetKb / 1024} MB` : `${targetKb} KB`
}
