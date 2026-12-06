import { AUTHORS, DEFAULT_AUTHOR, type Author } from './blogAuthors'

/**
 * A blog post, read from its Markdown file (src/blog). Like site.ts, this imports nothing from the
 * app: the app reads posts with it, and so does the build (vite.config.ts), which writes each post's
 * page, its search tags, its line in the sitemap and its entry in the feed.
 *
 * A post starts with its title, description and date between two `---` lines:
 *
 *     ---
 *     title: How to gift an ENS renewal
 *     description: One or two sentences, shown under the title in search results.
 *     date: 2026-12-06
 *     topic: Guides
 *     author: enscodes
 *     poster: /blog/how-to-gift-an-ens-renewal.jpg
 *     pinned: yes
 *     ---
 *
 * `topic` is the shelf it goes on in the list of posts. `author` is a key in blogAuthors.ts, and can
 * be left out. Its address is its file name: how-to-gift-an-ens-renewal.md is /blog/how-to-gift-an-ens-renewal.
 * A YouTube link on a line of its own becomes a player. `poster` is the post's picture: its cover in
 * the list of posts, what the video shows until someone presses play, and what link previews use
 * (on X, in chats). Make it 1280 × 720 and keep anything that matters away from the top and bottom
 * edges: X trims a little off both to fit its wider card. `pinned: yes` keeps the post at the top of
 * the list of posts, above newer ones; leave the line out otherwise.
 */
export type Post = {
  slug: string
  title: string
  description: string
  /** The day it was published, as YYYY-MM-DD. */
  date: string
  /** The shelf it sits on in the list of posts: Guides, ENSv2, Engineering and so on. */
  topic: string
  author: Author
  /** Kept at the top of the list of posts, above newer ones. */
  pinned: boolean
  /** A picture in public/, for the video before it plays and for link previews. */
  poster?: string
  /** The id of the YouTube video in the post, if it has one. */
  video?: string
  /** About how long it takes to read, in minutes. */
  minutes: number
  /** The Markdown after the heading block. */
  body: string
}

const YOUTUBE = /^https:\/\/(?:www\.)?youtube\.com\/watch\?v=([\w-]{11})$/

/** The video's id, if this line is nothing but a YouTube link. */
export const youtubeId = (line: string): string | null => line.trim().match(YOUTUBE)?.[1] ?? null

export function parsePost(raw: string, file: string): Post {
  const parts = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!parts) throw new Error(`${file}: a post starts with its title, description and date between two --- lines.`)
  const head: Record<string, string> = {}
  for (const line of parts[1].split('\n')) {
    const colon = line.indexOf(':')
    if (colon > 0) head[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }
  for (const key of ['title', 'description', 'date', 'topic']) if (!head[key]) throw new Error(`${file}: the post has no ${key}.`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(head.date)) throw new Error(`${file}: write the date as YYYY-MM-DD.`)
  const author = AUTHORS[head.author || DEFAULT_AUTHOR]
  if (!author) throw new Error(`${file}: there is no author "${head.author}" in blogAuthors.ts.`)
  const body = parts[2].trim()
  const slug = file.replace(/^.*\//, '').replace(/\.md$/, '')
  // At an unhurried 220 words a minute.
  const minutes = Math.max(1, Math.round(body.split(/\s+/).length / 220))
  return { slug, title: head.title, description: head.description, date: head.date, topic: head.topic, author, pinned: head.pinned === 'yes', poster: head.poster || undefined, video: body.split('\n').map(youtubeId).find(Boolean) ?? undefined, minutes, body }
}

/** Newest first. */
export const byDate = (a: Post, b: Post) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.title.localeCompare(b.title))

/** The order of the list of posts: pinned ones first, then newest first. The feed stays newest first. */
export const byPlace = (a: Post, b: Post) => Number(b.pinned) - Number(a.pinned) || byDate(a, b)

export const postPath = (post: Pick<Post, 'slug'>) => `/blog/${post.slug}`

/** A heading as the end of an address: "Do you need a code at all?" is #do-you-need-a-code-at-all. */
export const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

/** A post's sections: its second-level headings, in order. */
export const sections = (body: string): { id: string; text: string }[] =>
  body
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => ({ id: anchor(line.slice(3)), text: line.slice(3) }))

