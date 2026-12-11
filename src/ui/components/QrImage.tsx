import QRCode from 'qrcode'
import { useEffect, useRef, useState } from 'react'

export function QrImage({ value, label, size }: { value: string; label: string; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failedValue, setFailedValue] = useState<string>()

  useEffect(() => {
    let active = true
    if (canvas.current) void QRCode.toCanvas(canvas.current, value, { width: size, margin: 3 }).catch(() => {
      if (active) setFailedValue(value)
    })
    return () => { active = false }
  }, [size, value])

  if (failedValue === value) return <p role="alert">QR code could not load.</p>
  return <canvas ref={canvas} role="img" aria-label={label} />
}
