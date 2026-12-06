// First, so the policy is in place before anything draws.
import './trustedTypes'
import { MotionConfig } from 'motion/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { hideFromSearch, Moved, OLD_HOSTS } from './pages/Moved'

/**
 * The site never runs inside another page. The response headers already refuse framing
 * (frame-ancestors, X-Frame-Options); this is the same rule for a copy served without them, so a
 * page that embeds the site can't draw over it to trick someone into a signature or a purchase.
 */
function framed(): boolean {
  try {
    return window.self !== window.top
  } catch {
    return true
  }
}

const root = document.getElementById('root')!
if (framed()) {
  root.textContent = 'enscodes.com does not run inside another page. Open it directly.'
} else if (OLD_HOSTS.includes(location.hostname)) {
  // The old address: only the note that the site has moved, never the app (see pages/Moved.tsx).
  hideFromSearch()
  createRoot(root).render(<Moved />)
} else if (/^\/blog(\/|$)/.test(location.pathname)) {
  // The blog is reading, not the app, and its own bundle. Its pages arrive as built HTML, which stays on
  // screen until the code that redraws it is here.
  void import('./pages/Blog').then(({ default: Blog }) =>
    createRoot(root).render(
      <StrictMode>
        <Blog path={location.pathname} />
      </StrictMode>,
    ),
  )
} else {
  // On the landing, buy and redeem pages the root already holds the page as built HTML; the app draws over it.
  createRoot(root).render(
    <StrictMode>
      <MotionConfig reducedMotion="user">
        <App />
      </MotionConfig>
    </StrictMode>,
  )
}
