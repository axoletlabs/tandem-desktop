import { useEffect, useRef, useState } from 'react'

export function QrImage({ value, label, size }: { value: string; label: string; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failedValue, setFailedValue] = useState<string>()

  useEffect(() => {
    let active = true
    const target = canvas.current
    if (!target) return
    void import('qrcode')
      .then(({ default: QRCode }) => {
        if (!active || canvas.current !== target) return
        return QRCode.toCanvas(target, value, { width: size, margin: 3 })
      })
      .catch(() => {
        if (active) setFailedValue(value)
      })
    return () => { active = false }
  }, [size, value])

  if (failedValue === value) return <p role="alert">QR code could not load.</p>
  return <canvas ref={canvas} width={size} height={size} role="img" aria-label={label} />
}
