/**
 * The CSP requires Trusted Types (vercel.json), so a plain string can't be written into the page as
 * HTML. Radix's Select and ScrollArea still do one such write: a <style> element holding a few lines
 * of CSS that hide the scrollbar, set with dangerouslySetInnerHTML. Without help that throws and the
 * whole page goes blank (the dashboard's period picker, the page-size picker on My codes).
 *
 * This is the "default" policy, which the browser asks about any string written to such a place.
 * It lets through only Radix's own CSS, and only text with no "<" in it, which can never become an
 * element or a script. Everything else is still refused. The CSP allows no other policy, so nothing
 * else (a script or an extension) can register a looser one.
 */
type Policy = { createHTML: (input: string) => string | null }
const tt = (window as { trustedTypes?: { createPolicy: (name: string, rules: Policy) => unknown } }).trustedTypes

try {
  tt?.createPolicy('default', {
    createHTML: (input) => (input.startsWith('[data-radix-') && !input.includes('<') ? input : null),
  })
} catch {
  // Already created (a hot reload in development).
}
