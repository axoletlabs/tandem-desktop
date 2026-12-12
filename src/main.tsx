import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './ui/App'
import './ui/styles.css'
import { startTimings } from './native/timing'

startTimings()

const root = document.getElementById('root')
if (!root) throw new Error('Tandem root is missing')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
