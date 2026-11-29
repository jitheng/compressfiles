import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { mountGuideTool } from '../guide'
import { parsePreset } from '../utils/presets'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const PUBLIC_DIR = join(__dirname, '..', '..', 'public')
const guidePages = readdirSync(PUBLIC_DIR)
  .map((name) => join(PUBLIC_DIR, name, 'index.html'))
  .filter((file) => existsSync(file))

describe('guide pages', () => {
  it('finds all the guide pages', () => {
    expect(guidePages.length).toBeGreaterThanOrEqual(17)
  })

  it.each(guidePages)('%s has the tool host, a valid preset and the guide script', (file) => {
    const html = readFileSync(file, 'utf8')
    const host = html.match(/<div id="compress-tool" data-preset="([^"]*)">/)
    expect(host).not.toBeNull()
    const preset = parsePreset(host[1].replace(/&amp;/g, '&'))
    expect(['pdf', 'image']).toContain(preset.tool)
    expect(html).toContain('<script type="module" src="/assets/guide-tool.js"></script>')
    // The fallback link to the full tool stays for crawlers and no-JS visitors
    expect(html).toMatch(/<div id="compress-tool"[^>]*>\s*<div class="cta-box">[\s\S]*?class="btn" href="https:\/\/compressfiles\.online\/\?/)
  })
})

describe('mountGuideTool', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('does nothing on a page without a tool host', () => {
    expect(mountGuideTool(document)).toBeNull()
  })

  it('renders the PDF compressor with the page preset inside a shadow root', async () => {
    document.body.innerHTML = '<div id="compress-tool" data-preset="tool=pdf&amp;target=200"><div class="cta-box">fallback</div></div>'
    let mounted
    await act(async () => { mounted = mountGuideTool(document) })
    expect(mounted.preset).toEqual({ tool: 'pdf', level: null, targetKb: 200 })
    expect(mounted.shadow.querySelector('style').textContent).toContain(':host')
    expect(mounted.shadow.querySelector('.guide-tool')).not.toBeNull()
    // The light-DOM fallback is kept, not removed
    expect(document.querySelector('.cta-box')).not.toBeNull()
    await act(async () => { mounted.root.unmount() })
  })

  it('renders the image compressor for image guides and mounts only once', async () => {
    document.body.innerHTML = '<div id="compress-tool" data-preset="tool=image&amp;level=low"></div>'
    let mounted
    await act(async () => { mounted = mountGuideTool(document) })
    expect(mounted.preset.tool).toBe('image')
    expect(mountGuideTool(document)).toBeNull()
    await act(async () => { mounted.root.unmount() })
  })
})
