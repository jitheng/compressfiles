// @vitest-environment node
import { PDFDocument, StandardFonts, PDFName, PDFString } from 'pdf-lib'
import * as mupdf from 'mupdf'
import { compressImagesWithMuPDF } from '../../api/compress.js'

// A noisy photo, so it doesn't compress to nothing as PNG
function photoPng(w, h) {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false)
  const px = pix.getPixels()
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3
      const n = (Math.sin(x / 37) + Math.cos(y / 23) + Math.sin((x + y) / 11)) * 40
      px[i] = 120 + n + ((x * 7919 + y * 104729) % 23)
      px[i + 1] = 90 + n / 2 + ((x * 31 + y * 17) % 19)
      px[i + 2] = 160 - n + ((x * 13 + y * 7) % 29)
    }
  }
  return pix.asPNG()
}

async function cvPdf() {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const photo = await doc.embedPng(photoPng(1600, 1200))
  const page = doc.addPage([595, 842])
  page.drawText('Jane Example, Senior Engineer', { x: 50, y: 790, size: 20, font })
  page.drawText('Kubernetes and React experience', { x: 50, y: 760, size: 11, font })
  page.drawImage(photo, { x: 50, y: 60, width: 495, height: 371 })
  const link = doc.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [50, 785, 300, 810], Border: [0, 0, 0],
    A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.com/portfolio') },
  })
  page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(link)]))
  return Buffer.from(await doc.save())
}

async function textOnlyPdf() {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage()
  page.drawText('Quarterly report', { x: 50, y: 750, size: 14, font })
  return Buffer.from(await doc.save())
}

function open(buffer) {
  return mupdf.Document.openDocument(new Uint8Array(buffer), 'application/pdf')
}

function renderFirstPage(buffer) {
  const pix = open(buffer).loadPage(0).toPixmap(mupdf.Matrix.scale(0.5, 0.5), mupdf.ColorSpace.DeviceRGB, false)
  return Uint8Array.from(pix.getPixels())
}

describe('compressImagesWithMuPDF', () => {
  let input
  beforeAll(async () => { input = await cvPdf() }, 30_000)

  it.each(['low', 'medium', 'high'])('shrinks the photo at %s and keeps text and links', (level) => {
    const { buffer, replaced } = compressImagesWithMuPDF(input, level)
    expect(replaced).toBe(1)
    expect(buffer.length).toBeLessThan(input.length / 3)

    const page = open(buffer).loadPage(0)
    expect(page.toStructuredText().asText()).toContain('Kubernetes and React experience')
    expect(page.getLinks().map((l) => l.getURI())).toEqual(['https://example.com/portfolio'])
  })

  it('keeps the photo upright and in place', () => {
    const { buffer } = compressImagesWithMuPDF(input, 'medium')
    const before = renderFirstPage(input)
    const after = renderFirstPage(buffer)
    let diff = 0
    for (let i = 0; i < before.length; i++) diff += Math.abs(before[i] - after[i])
    // A flipped or misplaced photo averages well above 5 per channel
    expect(diff / before.length).toBeLessThan(3)
  })

  it('leaves a text-only PDF alone', async () => {
    const text = await textOnlyPdf()
    const { buffer, replaced } = compressImagesWithMuPDF(text, 'high')
    expect(replaced).toBe(0)
    expect(open(buffer).loadPage(0).toStructuredText().asText()).toContain('Quarterly report')
  })
})
