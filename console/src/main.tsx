import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

document.documentElement.style.height = '100%'
document.body.style.height = '100%'
createRoot(document.getElementById('root')!).render(<App />)
