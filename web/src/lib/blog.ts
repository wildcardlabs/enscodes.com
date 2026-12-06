import { byPlace, parsePost, type Post } from './blogPost'

/** Every post in src/blog, newest first. The files are read when the site is built. */
const files = import.meta.glob<string>('../blog/*.md', { query: '?raw', import: 'default', eager: true })

export const POSTS: Post[] = Object.entries(files)
  .map(([file, raw]) => parsePost(raw, file))
  .sort(byPlace)

export const postBySlug = (slug: string): Post | undefined => POSTS.find((p) => p.slug === slug)
