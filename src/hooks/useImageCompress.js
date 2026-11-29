import { useState, useCallback, useRef } from 'react'

const QUALITY_MAP = {
  low:    0.85,
  medium: 0.60,
  high:   0.35,
}

const MIN_QUALITY = 0.1
const MAX_QUALITY = 0.92

/**
 * compressToTarget — binary-searches JPEG quality so the output fits under
 * targetBytes, then steps the dimensions down (up to 4 times) if the lowest
 * quality is still too large. Returns the best blob found (the smallest one if
 * nothing fits).
 */
export async function compressToTarget(drawAt, encode, targetBytes, onProgress = () => {}) {
  let scale = 1
  let smallest = null

  for (let pass = 0; pass < 5; pass++) {
    const canvas = drawAt(scale)
    let lo = MIN_QUALITY
    let hi = MAX_QUALITY
    let best = null

    for (let i = 0; i < 7; i++) {
      const q = (lo + hi) / 2
      const blob = await encode(canvas, q)
      if (!blob) break
      if (!smallest || blob.size < smallest.size) smallest = blob
      if (blob.size <= targetBytes) {
        best = blob
        lo = q
      } else {
        hi = q
      }
      onProgress(Math.min(85, 45 + pass * 8 + i * 2))
    }

    if (best) return best

    // Shrink so the area scales roughly with the size we still need to lose
    const ratio = smallest ? targetBytes / smallest.size : 0.5
    scale = scale * Math.max(0.3, Math.min(0.9, Math.sqrt(ratio) * 0.95))
  }

  return smallest
}

/**
 * useImageCompress — browser-side image compression using the Canvas API.
 *
 * States: idle → processing → done | error
 *
 * No server roundtrip. Uses createImageBitmap + canvas.toBlob to re-encode
 * JPG/PNG/WebP as JPEG at a reduced quality. Entirely client-side — no
 * Vercel body limit concerns.
 *
 * If the canvas-encoded output is larger than the original file, the original
 * file bytes are used as the download (no point making it bigger).
 *
 * Pass targetBytes to compress() to aim for a file under that size instead
 * of a fixed quality.
 */
export function useImageCompress() {
  const [status, setStatus]               = useState('idle')
  const [progress, setProgress]           = useState(0)
  const [originalSize, setOriginalSize]   = useState(null)
  const [compressedSize, setCompressedSize] = useState(null)
  const [downloadUrl, setDownloadUrl]     = useState(null)
  const [downloadName, setDownloadName]   = useState(null)
  const [errorMessage, setErrorMessage]   = useState(null)

  const blobRef    = useRef(null)
  const blobUrlRef = useRef(null)

  const reset = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current)
      blobUrlRef.current = null
    }
    blobRef.current = null
    setStatus('idle')
    setProgress(0)
    setOriginalSize(null)
    setCompressedSize(null)
    setDownloadUrl(null)
    setDownloadName(null)
    setErrorMessage(null)
  }, [])

  /**
   * triggerDownload — programmatic download for Android Chrome compatibility.
   * Android Chrome/Samsung Browser can silently ignore <a download> on blob
   * URLs already in the DOM. Creating a transient anchor + clicking it within
   * a user gesture is the only reliable path.
   */
  const triggerDownload = useCallback(() => {
    if (!blobRef.current || !downloadName) return
    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current)
    const url = URL.createObjectURL(blobRef.current)
    blobUrlRef.current = url

    const a = document.createElement('a')
    a.href = url
    a.download = downloadName
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    setTimeout(() => {
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      blobUrlRef.current = null
    }, 60_000)
  }, [downloadName])

  const compress = useCallback(async (file, level = 'medium', targetBytes = null) => {
    reset()
    setOriginalSize(file.size)
    setStatus('processing')
    setProgress(10)

    try {
      // Decode the image file into an ImageBitmap
      const bitmap = await createImageBitmap(file)
      setProgress(40)

      const { width, height } = bitmap

      // Draw the bitmap onto a white canvas at the given scale.
      // (Regular canvas element: OffscreenCanvas is not available in jsdom.)
      const drawAt = (scale) => {
        const canvas = document.createElement('canvas')
        canvas.width  = Math.max(1, Math.round(width * scale))
        canvas.height = Math.max(1, Math.round(height * scale))
        const ctx = canvas.getContext('2d')
        // Fill white before drawing — transparent PNG areas become white in JPEG
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        return canvas
      }

      // canvas.toBlob is callback-based — wrap in Promise
      const encode = (canvas, quality) =>
        new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))

      let compressedBlob
      if (targetBytes) {
        // Target-size mode: find the highest quality that fits, and shrink the
        // dimensions only if even low quality is still too big.
        compressedBlob = await compressToTarget(drawAt, encode, targetBytes, (p) => setProgress(p))
      } else {
        const canvas = drawAt(1)
        setProgress(80)
        compressedBlob = await encode(canvas, QUALITY_MAP[level] ?? 0.60)
      }
      bitmap.close?.()

      setProgress(90)

      // If canvas output is larger than original, use the original file as-is
      // (File extends Blob — no need to copy bytes)
      let finalBlob
      let finalSize
      if (compressedBlob && compressedBlob.size < file.size) {
        finalBlob = compressedBlob
        finalSize = compressedBlob.size
      } else {
        finalBlob = file
        finalSize = file.size
      }

      blobRef.current = finalBlob

      const url = URL.createObjectURL(finalBlob)
      blobUrlRef.current = url

      setCompressedSize(finalSize)
      setDownloadUrl(url)

      const baseName = file.name.replace(/\.[^.]+$/, '')
      setDownloadName(`${baseName}_compressed.jpg`)

      setProgress(100)
      setStatus('done')

    } catch (err) {
      setErrorMessage(err.message || 'Failed to compress image. Please try again.')
      setStatus('error')
      setProgress(0)
    }
  }, [reset])

  return {
    compress,
    reset,
    triggerDownload,
    status,
    progress,
    originalSize,
    compressedSize,
    downloadUrl,
    downloadName,
    errorMessage,
  }
}
