import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/global.css'
// Imported for its side effect: captures `beforeinstallprompt` as early as
// possible, before the landing page mounts.
import './services/install/pwaInstall.js'
// Imported for its side effect: preloads the message sound and installs the
// first-gesture audio unlock before the app mounts.
import './services/sound/messageSound.js'
import App from './App.jsx'


createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Register service worker for browser push notifications
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then(reg => console.log('[SW] Registered:', reg.scope))
      .catch(err => console.error('[SW] Registration failed:', err));
  });
}

