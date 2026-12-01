/**
 * Vercel Serverless Function: POST /api/compress
 *
 * Accepts multipart/form-data:
 *   - file  : PDF binary (required, max 50 MB)
 *   - level : 'low' | 'medium' | 'high'  (optional, default 'medium')
 *
 * Returns the compressed PDF as application/pdf.
 *
 * ── Compression strategy ─────────────────────────────────────────────────────
 *
 * Engine 1 — Ghostscript (if `gs` binary is in PATH)
 *   Uses -dPDFSETTINGS to re-encode images at reduced DPI via native binary.
 *   Typical reduction: 50–90%.  NOT available on standard Vercel runtimes.
 *
 * Engine 2 — MuPDF WASM image recompression (default on Vercel)
 *   Re-encodes each large embedded image as a smaller JPEG and leaves
 *   everything else alone, so text stays selectable and searchable and links,
 *   form fields and bookmarks survive. A PDF that is mostly text barely
 *   shrinks, and the safety rule below then returns the original.
 *
 * Engine 3 — MuPDF WASM re-render (fallback if engine 2 throws)
 *   Pipeline per page:
 *     1. Render page → RGB Pixmap at target render scale
 *     2. Encode Pixmap → JPEG at target quality (asJPEG)
 *     3. Embed JPEG as /DCTDecode XObject stream in a new PDF
 *     4. Insert page into output page tree (insertPage)
 *   This forces full image re-encoding at a lower JPEG quality, achieving
 *   70–94% reduction on image-heavy PDFs in pure WASM on Vercel.
 *
 * Level mapping:
 *   low    → JPEG quality 85, render scale 1.5×  (high quality, ~70% reduction)
 *   medium → JPEG quality 60, render scale 1.2×  (balanced,     ~85% reduction)
 *   high   → JPEG quality 35, render scale 1.0×  (max savings,  ~90% reduction)
 *
 * Safety: if the re-encoded output is larger than the input, the original
 * is returned unchanged (rare for image PDFs, possible for pure-text PDFs).
 */

import { IncomingForm } from 'formidable'
import { readFileSync, unlinkSync, writeFileSync } from 'fs'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomBytes } from 'crypto'
import * as mupdf from 'mupdf'
import path from 'path'
import { del } from '@vercel/blob'

/**
 * Fetch a blob URL as a Buffer using native fetch (undici).
 * Retries up to 4 times with 1.5s delay to handle CDN propagation lag.
 *
 * NOTE: native fetch works reliably in Vercel serverless for Blob CDN URLs.
 * https.get was tried but returns HTTP 404 for some large blobs even when
 * fetch() successfully retrieves the same URL — do NOT switch back to https.get.
 */
async function fetchBlobAsBuffer(url) {
  const maxAttempts = 4
  const delayMs = 1500
  let lastErr
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (attempt > 1) {
        console.log(`[compress] Blob fetch attempt ${attempt}/${maxAttempts}: ${url}`)
        await new Promise(r => setTimeout(r, delayMs))
      }
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
      const buf = Buffer.from(await res.arrayBuffer())
      if (attempt > 1) console.log(`[compress] Blob fetch succeeded on attempt ${attempt}`)
      return buf
    } catch (err) {
      lastErr = err
      console.log(`[compress] Blob fetch attempt ${attempt} failed: ${err.message}`)
    }
  }
  throw new Error(`Failed to fetch blob after ${maxAttempts} attempts: ${lastErr.message}`)
}

/**
 * Dual-mode handler:
 *
 * Mode A — Vercel Blob (production, large files):
 *   POST /api/compress  application/json  { blobUrl: "https://...", level: "medium" }
 *   The browser already uploaded the file directly to Vercel Blob CDN
 *   (bypassing the 4.5 MB serverless body limit entirely). This function
 *   fetches the file from blobUrl, compresses it, deletes the blob, and
 *   returns the compressed PDF.
 *
 * Mode B — Direct multipart (local dev / fallback for files ≤4 MB):
 *   POST /api/compress  multipart/form-data  { file: <binary>, level: "medium" }
 *   Legacy path used when BLOB_READ_WRITE_TOKEN is not configured or file is small.
 */
export const config = {
  api: {
    bodyParser: false,
    responseLimit: '50mb',
    sizeLimit: '50mb',
    maxDuration: 60,
  },
}

const execFileAsync = promisify(execFile)

// ─── compression level configs ────────────────────────────────────────────────

const LEVEL_CONFIG = {
  //          JPEG quality  render scale  longest image side  GS PDFSETTINGS
  // maxSide keeps a full-page scan at about the resolution the re-render
  // engine used (A4 at 1.5x / 1.2x / 1.0x), so file sizes stay comparable.
  low:    { quality: 85,  scale: 1.5,  maxSide: 1300, gsSetting: '/printer' },
  medium: { quality: 60,  scale: 1.2,  maxSide: 1050, gsSetting: '/ebook'   },
  high:   { quality: 35,  scale: 1.0,  maxSide: 850,  gsSetting: '/screen'  },
}

// GS search paths (macOS Homebrew + standard Linux)
const GS_CANDIDATES = [
  'gs',
  '/usr/local/bin/gs',
  '/usr/bin/gs',
  '/opt/homebrew/bin/gs',
  '/opt/local/bin/gs',
]

// ─── helpers ─────────────────────────────────────────────────────────────────

function parseForm(req) {
  return new Promise((resolve, reject) => {
    const form = new IncomingForm({
      keepExtensions: true,
      maxFileSize: 50 * 1024 * 1024,
    })
    form.parse(req, (err, fields, files) => {
      if (err) reject(err)
      else resolve({ fields, files })
    })
  })
}

async function findGhostscript() {
  for (const candidate of GS_CANDIDATES) {
    try {
      await execFileAsync(candidate, ['--version'], { timeout: 3000 })
      return candidate
    } catch { /* try next */ }
  }
  return null
}

/**
 * Ghostscript compression — re-encodes images via native binary.
 * Only runs when gs is available (local dev / custom Docker).
 */
async function compressWithGhostscript(gs, inputBuffer, level) {
  const id      = randomBytes(8).toString('hex')
  const inPath  = join(tmpdir(), `pdfcomp-in-${id}.pdf`)
  const outPath = join(tmpdir(), `pdfcomp-out-${id}.pdf`)
  try {
    writeFileSync(inPath, inputBuffer)
    await execFileAsync(gs, [
      '-sDEVICE=pdfwrite', '-dNOPAUSE', '-dBATCH', '-dQUIET',
      `-dPDFSETTINGS=${LEVEL_CONFIG[level].gsSetting}`,
      '-dCompatibilityLevel=1.5',
      `-sOutputFile=${outPath}`,
      inPath,
    ], { timeout: 55_000 })
    return readFileSync(outPath)
  } finally {
    try { unlinkSync(inPath)  } catch (_) {}
    try { unlinkSync(outPath) } catch (_) {}
  }
}

// Embedded images smaller than this are left alone: little to gain.
const MIN_IMAGE_BYTES = 20 * 1024

const isName = (obj, name) => obj.isName() && obj.asName() === name

/**
 * MuPDF WASM image recompression.
 *
 * Walks every object in the PDF, and for each large raster image draws it at
 * no more than `maxSide` pixels on its longest side, encodes it as JPEG at the
 * level's quality, and writes it back into the same object. Text, fonts,
 * vector graphics, links, form fields and bookmarks are not touched.
 *
 * Skipped: image masks, images with a soft or hard mask (redrawing them would
 * bake the mask in twice), 1-bit images such as fax scans (JPEG would blur
 * them), and images where the JPEG would not save at least 10%.
 *
 * Key API notes (MuPDF 1.27):
 *   - newIndirect(i) is the object reference; call isStream()/get()/put()/
 *     writeRawStream() on the reference, not on resolve()
 *   - DrawDevice.fillImage maps the unit square to the image, so the matrix
 *     [w, 0, 0, h, 0, 0] draws it upright onto a w x h pixmap
 */
export function compressImagesWithMuPDF(inputBuffer, level) {
  const { quality, maxSide } = LEVEL_CONFIG[level]
  const doc = mupdf.Document.openDocument(new Uint8Array(inputBuffer), 'application/pdf')
  const pdf = doc.asPDF()
  if (!pdf) throw new Error('Not a PDF document')

  let replaced = 0
  const count = pdf.countObjects()
  for (let i = 1; i < count; i++) {
    const ref = pdf.newIndirect(i)
    if (!ref.isStream()) continue
    if (!isName(ref.get('Subtype'), 'Image')) continue
    const imageMask = ref.get('ImageMask')
    if (imageMask.isBoolean() && imageMask.asBoolean()) continue
    if (!ref.get('SMask').isNull() || !ref.get('Mask').isNull()) continue
    const bpc = ref.get('BitsPerComponent')
    if (bpc.isNumber() && bpc.asNumber() < 8) continue

    const oldLength = ref.readRawStream().length
    if (oldLength < MIN_IMAGE_BYTES) continue

    let image
    try { image = pdf.loadImage(ref) } catch (_) { continue }

    const iw = image.getWidth()
    const ih = image.getHeight()
    const k = Math.min(1, maxSide / Math.max(iw, ih))
    const w = Math.max(1, Math.round(iw * k))
    const h = Math.max(1, Math.round(ih * k))
    const cs = image.getColorSpace()
    const gray = !!(cs && cs.isGray())
    const outCs = gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB

    const pix = new mupdf.Pixmap(outCs, [0, 0, w, h], false)
    pix.clear(255)
    const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, pix)
    dev.fillImage(image, [w, 0, 0, h, 0, 0], 1)
    dev.close()
    const jpeg = pix.asJPEG(quality, false)
    pix.destroy && pix.destroy()

    if (jpeg.length >= oldLength * 0.9) continue

    ref.writeRawStream(jpeg)
    ref.put('Filter', pdf.newName('DCTDecode'))
    ref.delete('DecodeParms')
    ref.delete('Decode')
    ref.put('Width', w)
    ref.put('Height', h)
    ref.put('BitsPerComponent', 8)
    ref.put('ColorSpace', pdf.newName(gray ? 'DeviceGray' : 'DeviceRGB'))
    replaced++
  }

  const out = pdf.saveToBuffer('garbage=compact,compress')
  return { buffer: Buffer.from(out.asUint8Array()), replaced }
}

/**
 * MuPDF WASM re-render compression.
 *
 * Re-renders every page to a Pixmap then encodes as JPEG and embeds as a
 * /DCTDecode XObject.  This is the primary engine on Vercel where no native
 * binary is available.
 *
 * Key API notes (MuPDF 1.27):
 *   - addPage(mediabox, rotate, resources, contentString) → pageObj
 *   - insertPage(-1, pageObj)  ← must call separately to add to page tree
 *   - addRawStream(uint8Array, dictObj)  ← note: buffer first, dict second
 *   - saveToBuffer('compress')  ← do NOT use garbage=N; removes new objects
 */
function compressWithMuPDF(inputBuffer, level) {
  const { quality, scale } = LEVEL_CONFIG[level]
  const src    = mupdf.Document.openDocument(new Uint8Array(inputBuffer), 'application/pdf')
  const outDoc = new mupdf.PDFDocument()

  for (let i = 0; i < src.countPages(); i++) {
    const page = src.loadPage(i)
    const [x0, y0, x1, y1] = page.getBounds()
    const pw = x1 - x0
    const ph = y1 - y0

    // 1. Render to RGB Pixmap at target scale
    const pix  = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false)
    const imgW = pix.getWidth()
    const imgH = pix.getHeight()

    // 2. Encode as JPEG then free the Pixmap immediately — large PDFs can
    //    exhaust WASM heap if all pages' Pixmaps are kept alive in parallel
    const jpegBytes = pix.asJPEG(quality, false)   // → Uint8Array
    pix.destroy && pix.destroy()

    // 3. Build Image XObject dictionary with /DCTDecode filter
    const imgDict = outDoc.newDictionary()
    imgDict.put('Type',             outDoc.newName('XObject'))
    imgDict.put('Subtype',          outDoc.newName('Image'))
    imgDict.put('Width',            outDoc.newInteger(imgW))
    imgDict.put('Height',           outDoc.newInteger(imgH))
    imgDict.put('ColorSpace',       outDoc.newName('DeviceRGB'))
    imgDict.put('BitsPerComponent', outDoc.newInteger(8))
    imgDict.put('Filter',           outDoc.newName('DCTDecode'))

    // 4. Embed JPEG stream (addRawStream: buffer first, dict second)
    const imgObj  = outDoc.addRawStream(jpegBytes, imgDict)

    // 5. Page resources
    const xobj      = outDoc.newDictionary()
    const resources = outDoc.newDictionary()
    xobj.put('Im0', imgObj)
    resources.put('XObject', xobj)

    // 6. Create page + insert into page tree (-1 = append)
    const pageObj = outDoc.addPage(
      [0, 0, pw, ph], 0, resources,
      `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`,
    )
    outDoc.insertPage(-1, pageObj)
  }

  const buf = outDoc.saveToBuffer('compress')  // flate-compress streams; no garbage
  return Buffer.from(buf.asUint8Array())
}

// ─── plain-Node response helpers ─────────────────────────────────────────────

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function sendBuffer(res, statusCode, headers, buffer) {
  res.writeHead(statusCode, headers)
  res.end(buffer)
}

// ─── handler ─────────────────────────────────────────────────────────────────

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (req.method === 'OPTIONS') {
    res.writeHead(200)
    return res.end()
  }
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' })
  }

  let formTmpPath = null
  let blobUrl     = null   // track blob URL for cleanup on error

  try {
    const contentType = req.headers['content-type'] || ''
    let inputBuffer, level, originalFilename

    if (contentType.includes('application/json')) {
      // ── Mode A: Vercel Blob — browser already uploaded, we just fetch ──
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())

      blobUrl  = body.blobUrl
      level    = body.level
      originalFilename = body.filename || 'file.pdf'

      if (!blobUrl) return sendJson(res, 400, { error: 'Missing blobUrl.' })

      const ext = path.extname(originalFilename).toLowerCase()
      if (ext !== '.pdf') return sendJson(res, 400, { error: 'Only PDF files are accepted.' })

      // Fetch the PDF from Vercel Blob CDN using Node https module
      // (native fetch / undici can throw "fetch failed" on Vercel serverless)
      console.log(`[compress] Fetching blob: ${blobUrl}`)
      inputBuffer = await fetchBlobAsBuffer(blobUrl)
      console.log(`[compress] Blob buffer size: ${inputBuffer.length} bytes`)

    } else {
      // ── Mode B: Legacy multipart (local dev / small files ≤4.5 MB) ─────
      const { fields, files } = await parseForm(req)

      const uploadedFile = Array.isArray(files.file) ? files.file[0] : files.file
      if (!uploadedFile) return sendJson(res, 400, { error: 'No file uploaded.' })

      const ext = path.extname(uploadedFile.originalFilename || '').toLowerCase()
      if (ext !== '.pdf') return sendJson(res, 400, { error: 'Only PDF files are accepted.' })

      formTmpPath      = uploadedFile.filepath
      originalFilename = uploadedFile.originalFilename || 'file.pdf'

      const rawLevel = Array.isArray(fields.level) ? fields.level[0] : fields.level
      level = rawLevel

      inputBuffer = readFileSync(formTmpPath)
      try { unlinkSync(formTmpPath) } catch (_) {}
      formTmpPath = null
    }

    // ── validate level ──────────────────────────────────────────────────
    if (!Object.keys(LEVEL_CONFIG).includes(level)) level = 'medium'

    // ── compress: try GS first, fall back to MuPDF ─────────────────────
    let compressedBuffer
    let engine

    console.log(`[compress] Input: ${inputBuffer.length} bytes, level: ${level}`)
    const gs = await findGhostscript()
    if (gs) {
      console.log(`[compress] Using Ghostscript: ${gs}`)
      compressedBuffer = await compressWithGhostscript(gs, inputBuffer, level)
      engine = 'ghostscript'
    } else {
      try {
        const result = compressImagesWithMuPDF(inputBuffer, level)
        compressedBuffer = result.buffer
        engine = 'mupdf-images'
        console.log(`[compress] Recompressed ${result.replaced} images, text kept`)
      } catch (err) {
        // Unusual PDFs the image walk can't handle still get compressed,
        // the old way, rather than failing outright.
        console.log(`[compress] Image recompression failed (${err.message}); re-rendering pages`)
        compressedBuffer = compressWithMuPDF(inputBuffer, level)
        engine = 'mupdf'
      }
    }
    console.log(`[compress] Output: ${compressedBuffer.length} bytes (engine: ${engine})`)

    // Return original if compression made it larger
    if (compressedBuffer.length >= inputBuffer.length) {
      compressedBuffer = inputBuffer
    }

    // ── delete blob after successful compression ──────────────────────
    if (blobUrl) {
      try { await del(blobUrl) } catch (_) { /* non-fatal */ }
      blobUrl = null
    }

    // ── respond ───────────────────────────────────────────────────────
    const baseName   = originalFilename.replace(/\.pdf$/i, '')
    const outputName = `${baseName}_compressed.pdf`

    return sendBuffer(res, 200, {
      'Content-Type':        'application/pdf',
      'Content-Disposition': `attachment; filename="${outputName}"`,
      'Content-Length':      compressedBuffer.length,
      'X-Original-Size':     inputBuffer.length,
      'X-Compressed-Size':   compressedBuffer.length,
      'X-Engine':            engine,
      'Cache-Control':       'no-store',
      'Access-Control-Allow-Origin':   '*',
      'Access-Control-Expose-Headers': 'X-Original-Size, X-Compressed-Size, X-Engine',
    }, compressedBuffer)

  } catch (err) {
    console.error('[compress] Error:', err)
    if (formTmpPath) try { unlinkSync(formTmpPath) } catch (_) {}
    // Clean up the blob on error so it doesn't linger
    if (blobUrl) { try { await del(blobUrl) } catch (_) {} }

    const is413 = err.code === 'LIMIT_FILE_SIZE' || err.statusCode === 413 || err.status === 413
    const statusCode = is413 ? 413 : 500
    const msg = err.message || ''
    const message =
      is413                            ? 'File too large. Maximum upload size is 50 MB.'
      : msg.includes('encrypted') ||
        msg.includes('password')       ? 'Encrypted PDFs are not supported. Please remove the password first.'
      : msg.includes('timeout')        ? 'Compression timed out. Please try the High compression level for large files.'
      : msg.includes('Failed to fetch blob') ? `Could not retrieve uploaded file: ${msg}`
      : msg.includes('corrupt') ||
        msg.includes('repair')         ? 'The PDF appears to be corrupted or uses an unsupported format.'
      : `Compression failed: ${msg}`   // surface actual error in production logs

    return sendJson(res, statusCode, { error: message })
  }
}
