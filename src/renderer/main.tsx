import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Api } from '../shared/api'
import { App } from './App'
import './style.css'

declare global {
  interface Window { api: Api }
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
