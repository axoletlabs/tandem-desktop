import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { CatalogRepository } from './core/stremio/catalogRepository'
import { native } from './native'
import { App } from './ui/App'
import './ui/styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Tandem root is missing')

createRoot(root).render(
  <StrictMode>
    <App repository={new CatalogRepository(native.http)} />
  </StrictMode>,
)
