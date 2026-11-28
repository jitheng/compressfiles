import { describe, it, expect } from 'vitest'
import { parsePreset, levelForTarget, formatTarget } from '../utils/presets'

describe('parsePreset', () => {
  it('reads tool, level and target', () => {
    expect(parsePreset('?tool=image&level=low&target=200')).toEqual({ tool: 'image', level: 'low', targetKb: 200 })
  })
  it('ignores unknown or out-of-range values', () => {
    expect(parsePreset('?tool=zip&level=max&target=5')).toEqual({ tool: null, level: null, targetKb: null })
  })
  it('handles an empty query', () => {
    expect(parsePreset('')).toEqual({ tool: null, level: null, targetKb: null })
  })
})

describe('levelForTarget', () => {
  it('uses High for targets up to 1 MB', () => {
    expect(levelForTarget(500)).toBe('high')
    expect(levelForTarget(1024)).toBe('high')
  })
  it('uses Medium above 1 MB or with no target', () => {
    expect(levelForTarget(2048)).toBe('medium')
    expect(levelForTarget(null)).toBe('medium')
  })
  it('lets an explicit level win', () => {
    expect(levelForTarget(200, 'low')).toBe('low')
  })
})

describe('formatTarget', () => {
  it('formats KB and MB', () => {
    expect(formatTarget(500)).toBe('500 KB')
    expect(formatTarget(2048)).toBe('2 MB')
  })
})
