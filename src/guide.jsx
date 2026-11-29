/**
 * Guide-page entry: puts the real compressor on the static guide pages in
 * /public, so a visitor searching "compress PDF to 200KB" can do it right
 * where they land instead of clicking through to the homepage.
 *
 * Each guide page has a host element:
 *
 *   <div id="compress-tool" data-preset="tool=pdf&target=200"> …fallback CTA… </div>
 *   <script type="module" src="/assets/guide-tool.js"></script>
 *
 * The tool renders inside a shadow root, so Tailwind's base styles never touch
 * the guide's own CSS (and the guide's CSS never touches the tool). The
 * fallback CTA stays in the light DOM: crawlers and visitors whose script
 * fails still see the link to the full tool.
 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import css from './index.css?inline'
import Compressor from './components/Compressor'
import ImageCompressor from './components/ImageCompressor'
import { parsePreset } from './utils/presets'

const HOST_STYLES = `
:host { display: block; margin: 2rem 0; }
.guide-tool { font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1e293b; line-height: 1.5; }
`

export function GuideTool({ preset }) {
  const props = { initialLevel: preset.level, initialTargetKb: preset.targetKb }
  return (
    <div className="guide-tool">
      {preset.tool === 'image' ? <ImageCompressor {...props} /> : <Compressor {...props} />}
    </div>
  )
}

export function mountGuideTool(doc = document) {
  const host = doc.getElementById('compress-tool')
  if (!host || host.shadowRoot) return null

  const preset = parsePreset(host.dataset.preset || '')
  const shadow = host.attachShadow({ mode: 'open' })

  const style = doc.createElement('style')
  style.textContent = css + HOST_STYLES
  shadow.appendChild(style)

  const container = doc.createElement('div')
  shadow.appendChild(container)

  const root = ReactDOM.createRoot(container)
  root.render(<GuideTool preset={preset} />)
  return { root, shadow, preset }
}

if (typeof document !== 'undefined' && !import.meta.env?.VITEST) {
  mountGuideTool()
}
