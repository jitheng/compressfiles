import React from 'react'
import { TARGET_SIZES_KB, formatTarget } from '../utils/presets'

/** Optional "fit under" size target. null = no target. */
export default function TargetSizePicker({ value, onChange, disabled }) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span className="font-semibold text-slate-600">Target size</span>
      <select
        className="border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-700"
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
        data-testid="target-size"
      >
        <option value="">No target</option>
        {TARGET_SIZES_KB.map((kb) => (
          <option key={kb} value={kb}>Under {formatTarget(kb)}</option>
        ))}
      </select>
    </label>
  )
}
