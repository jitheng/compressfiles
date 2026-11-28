import React from 'react'
import { formatTarget } from '../utils/presets'

/** Shows whether the compressed file fits under the chosen target. */
export default function TargetSizeBadge({ targetKb, compressedSize, children }) {
  if (!targetKb || !compressedSize) return null
  const fits = compressedSize <= targetKb * 1024
  return fits ? (
    <p className="text-sm font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2" data-testid="target-fits">
      ✓ Fits under {formatTarget(targetKb)}
    </p>
  ) : (
    <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 space-y-2" data-testid="target-over">
      <p>Still above {formatTarget(targetKb)}.</p>
      {children}
    </div>
  )
}
