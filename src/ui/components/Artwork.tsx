import { Film } from 'lucide-react'
import { useState } from 'react'
import { native } from '../../native'

export function Artwork({ url, lazy = false }: { url?: string | null; lazy?: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string>()
  const showImage = url && /^https?:\/\//i.test(url) && url !== failedUrl
  return (
    <span className="artwork" aria-hidden="true">
      {showImage
        ? <img src={native.artworkUrl(url)} alt="" loading={lazy ? 'lazy' : 'eager'} decoding="async"
            onLoad={(event) => { if (event.currentTarget.naturalWidth <= 1) setFailedUrl(url) }}
            onError={() => setFailedUrl(url)} />
        : <Film className="artwork-fallback" size={24} strokeWidth={1.5} />}
    </span>
  )
}
