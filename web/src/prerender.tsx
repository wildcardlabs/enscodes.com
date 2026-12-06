import { renderToString } from 'react-dom/server'
import { AppShell } from '@/components/AppShell'
import { POSTS } from '@/lib/blog'
import { postPath } from '@/lib/blogPost'
import Blog from '@/pages/Blog'
import Buy from '@/pages/Buy'
import Home from '@/pages/Home'
import Redeem from '@/pages/Redeem'

/** The pages the build draws to HTML, each with words it must contain (see vite.config.ts). */
export const PRERENDERED = { home: 'Renewals you can hand over.', buy: 'Buy a claim code.', redeem: 'Redeem a claim code.' } as const
export type Prerendered = keyof typeof PRERENDERED

const go = () => {}

/**
 * A page as HTML, as a logged-out visitor first sees it. The build puts this into the page's file, so
 * its words are there for anything that reads it without running the app: search engines, AI
 * assistants, link previews. In a browser the app then draws the same page over it.
 */
export function render(page: Prerendered): string {
  if (page === 'home') return renderToString(<Home go={go} onCode={go} />)
  return renderToString(
    <AppShell page={page} go={go}>
      {page === 'buy' ? <Buy go={go} /> : <Redeem go={go} />}
    </AppShell>,
  )
}

/**
 * The blog as HTML: the list of posts and every post, each with words it must contain. These pages are
 * all text, so the whole of each is there for a reader that doesn't run the app.
 */
export function renderBlog(): { path: string; html: string; words: string }[] {
  return [{ path: '/blog', words: 'Blog.' }, ...POSTS.map((post) => ({ path: postPath(post), words: post.title }))].map((page) => ({ ...page, html: renderToString(<Blog path={page.path} />) }))
}

