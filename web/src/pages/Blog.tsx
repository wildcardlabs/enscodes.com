import { ArrowLeft, ArrowRight, Check, Link2, Rss, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Wrap } from '@/components/ds/primitives'
import { Socials, XMark } from '@/components/ds/Socials'
import { Ticky } from '@/components/ds/stickers'
import { Logo, LOGO_IN_HEADER, Mark } from '@/components/ds/Wordmark'
import { Markdown, stopped } from '@/components/Markdown'
import { Button } from '@/components/ui/button'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { POSTS, postBySlug } from '@/lib/blog'
import { avatarOf, type Author } from '@/lib/blogAuthors'
import { postPath, sections, type Post } from '@/lib/blogPost'
import { BLOG, FEED, postTitle, SITE_URL } from '@/lib/site'
import { cn } from '@/lib/utils'

/**
 * The blog: a list of posts at /blog and one page a post. The posts are Markdown files in src/blog.
 *
 * These pages are reading, not the app: there is no wallet here, and every link is a plain one that
 * loads its page afresh. That is on purpose. Only /blog is allowed to show a YouTube player
 * (vercel.json), and a fresh load is what puts each page under its own rule.
 *
 * What each part is for (DESIGN.md asks that of every section):
 *
 *   The list     search, topics     "Is there something here about my question?"
 *                the newest post    "What's new?", with its picture, so the page isn't a bare list
 *   A post       title, standfirst  "Is this the page I was looking for?"
 *                who and when       "Who is telling me this, and is it current?"
 *                the column         one measure of about 70 characters, the width people read longest at
 *                in this post       "Where is the part I need?", for someone who came for one step
 *                share              the reader who wants to pass it on
 *                the ending         who wrote it, the one thing to do next, and what else to read
 */

/** "6 December 2026", or "6 Dec 2026" where there is less room. */
const day = (date: string, month: 'long' | 'short' = 'long') => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month, year: 'numeric', timeZone: 'UTC' })

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 bg-background">
        <Wrap>
          <nav className="flex h-[72px] items-center gap-5">
            <a href="/" className={LOGO_IN_HEADER}>
              <Logo />
              <span className="sr-only">enscodes.com home</span>
            </a>
            <a href="/blog" className="ml-auto whitespace-nowrap text-[15px] font-medium text-heading transition-colors duration-200 hover:text-foreground/70">
              Blog
            </a>
            <a href="/codes" className="whitespace-nowrap text-[15px] font-medium text-heading transition-colors duration-200 hover:text-foreground/70">
              My codes
            </a>
            <Button asChild>
              <a href="/buy">Buy a code</a>
            </Button>
          </nav>
        </Wrap>
        <hr className="m-0 h-px border-0 bg-rule" />
      </header>

      <main className="flex-1 py-10 sm:py-14">
        <Wrap>{children}</Wrap>
      </main>

      <footer className="py-12 text-[13px] text-caption">
        <Wrap className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4">
          <span className="inline-flex items-center gap-2">
            <Mark className="h-4" />© {new Date().getFullYear()} Namepass LLC. All rights reserved.
          </span>
          <span className="flex flex-wrap items-center gap-x-6 gap-y-2 [&_a:hover]:text-foreground [&_a]:transition-colors [&_a]:duration-200">
            <a href="/terms">Terms</a>
            <a href="/privacy">Privacy</a>
            <Socials />
          </span>
        </Wrap>
      </footer>
    </div>
  )
}

/* ------------------------------------------------------------------ Shared pieces */

/** The author's ENS avatar, or the mark if they have none (or it doesn't load). */
function Avatar({ author, className }: { author: Author; className?: string }) {
  const [broken, setBroken] = useState(false)
  const src = avatarOf(author)
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-foreground text-background', className)}>
      {src && !broken ? <img src={src} alt="" className="size-full object-cover" onError={() => setBroken(true)} /> : <Mark className="h-[40%]" />}
    </span>
  )
}

/**
 * Who wrote it, when, and how long it takes to read, as one quiet line: a small face, the name, then
 * the two facts in the caption grey. It is information, not a control, so nothing in it looks pressable.
 */
function Byline({ post, compact, className }: { post: Post; /** In a card: a smaller face and a shorter date. */ compact?: boolean; className?: string }) {
  const dot = 'size-[3px] shrink-0 rounded-full bg-caption'
  return (
    <div className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-caption', compact ? 'text-[13px] leading-[18px]' : 'text-[15px] leading-[22px]', className)}>
      {/* On a phone the full line doesn't fit beside the share icons: the name takes its own line, with no dot left hanging after it. */}
      <span className={cn('inline-flex items-center gap-2 font-medium text-foreground', !compact && 'basis-full sm:basis-auto')}>
        <Avatar author={post.author} className={compact ? 'size-5' : 'size-7'} />
        {post.author.name}
      </span>
      <span className={cn(dot, !compact && 'hidden sm:block')} aria-hidden="true" />
      <time dateTime={post.date} className="whitespace-nowrap">
        {day(post.date, compact ? 'short' : 'long')}
      </time>
      <span className={dot} aria-hidden="true" />
      <span className="whitespace-nowrap">{post.minutes} min read</span>
    </div>
  )
}

const Topic = ({ children }: { children: ReactNode }) => <span className="inline-flex h-6 items-center rounded-pill bg-pill px-2.5 text-[13px] font-medium text-heading">{children}</span>

/** A post's picture, or the mark on a panel for a post that has none: every card keeps the same shape. */
function Cover({ post, className }: { post: Post; className?: string }) {
  return (
    <span className={cn('relative block aspect-video overflow-hidden rounded-xl bg-panel', className)}>
      {post.poster ? <img src={post.poster} alt="" width={1280} height={720} className="absolute inset-0 size-full object-cover" /> : <Mark className="absolute left-1/2 top-1/2 h-12 -translate-x-1/2 -translate-y-1/2 text-heading" />}
      <span className="absolute inset-0 rounded-xl shadow-[inset_0_0_0_1px_var(--rule)]" aria-hidden="true" />
    </span>
  )
}

/** A post as a card. Cards share one skeleton, so their pictures, titles and bylines line up across a row. */
function Card({ post }: { post: Post }) {
  return (
    <a href={postPath(post)} className="group flex h-full flex-col">
      <Cover post={post} />
      <span className="mt-4 block">
        <Topic>{post.topic}</Topic>
      </span>
      <h3 className="t-display mt-3 text-[22px] leading-[28px] transition-colors duration-150 group-hover:text-foreground/70">{stopped(post.title)}</h3>
      <p className="mb-5 mt-2 text-[16px] leading-[24px] text-body">{post.description}</p>
      <Byline post={post} compact className="mt-auto" />
    </a>
  )
}

/**
 * Copy the post's address, or post it on X. Beside the byline these are two small grey icons, so they
 * don't compete with the title; at the end of the post, where passing it on is the point, they are
 * buttons with their words.
 */
function Share({ post, quiet }: { post: Post; quiet?: boolean }) {
  const { copied, copy } = useCopyFeedback()
  const url = SITE_URL + postPath(post)
  const done = copied === url
  const onX = `https://x.com/intent/post?text=${encodeURIComponent(post.title)}&url=${encodeURIComponent(url)}`
  if (quiet)
    return (
      <div className="flex items-center gap-0.5 text-caption">
        <Button variant="ghost" size="icon" className="text-inherit hover:text-foreground" onClick={() => void copy(url)} aria-label={done ? 'Link copied' : 'Copy link'} title={done ? 'Copied' : 'Copy link'}>
          {done ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />}
        </Button>
        <Button variant="ghost" size="icon" className="text-inherit hover:text-foreground" asChild>
          <a href={onX} target="_blank" rel="noreferrer" aria-label="Share on X" title="Share on X">
            <XMark className="size-[13px]" />
          </a>
        </Button>
      </div>
    )
  return (
    <div className="flex items-center gap-2">
      <Button variant="soft" onClick={() => void copy(url)}>
        {done ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />}
        {done ? 'Copied' : 'Copy link'}
      </Button>
      <Button variant="soft" asChild>
        <a href={onX} target="_blank" rel="noreferrer">
          <XMark className="size-[13px]" />
          Share on X
        </a>
      </Button>
    </div>
  )
}

/* ------------------------------------------------------------------ The list of posts */

/** Everything a search looks through, a post at a time. */
const TEXT = new Map(POSTS.map((p) => [p.slug, `${p.title} ${p.description} ${p.topic} ${p.author.name} ${p.body}`.toLowerCase()]))
const TOPICS = [...new Set(POSTS.map((p) => p.topic))].sort()

const tab = 'inline-flex h-8 items-center gap-1.5 rounded-pill px-3.5 text-[15px] font-medium tracking-[-0.01em] transition-colors duration-100'

/**
 * Browsing, the newest post leads with its picture beside it and the rest follow as cards. Searching
 * or choosing a topic turns the page into its answer: the matching posts, as the same cards.
 */
function Index() {
  const [query, setQuery] = useState('')
  const [topic, setTopic] = useState<string | null>(null)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = POSTS.filter((p) => (!topic || p.topic === topic) && words.every((w) => TEXT.get(p.slug)!.includes(w)))
  const browsing = words.length === 0 && !topic
  const [lead, ...rest] = browsing ? found : []

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
        <div>
          <h1 className="t-title">Blog.</h1>
          <p className="t-lede mt-3">{BLOG.description}</p>
        </div>
        <label className="relative block w-full sm:w-[300px]">
          <span className="sr-only">Search posts</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-caption" aria-hidden="true" />
          <input
            type="text"
            role="searchbox"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search posts"
            autoComplete="off"
            className="h-10 w-full rounded-pill bg-background pl-9 pr-9 text-[15px] text-foreground shadow-[inset_0_0_0_1px_var(--rule)] outline-none transition-shadow duration-100 placeholder:text-caption focus-visible:shadow-[inset_0_0_0_2px_var(--foreground)]"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear the search" className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-pill text-caption transition-colors duration-100 hover:bg-pill hover:text-foreground">
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </label>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-1">
        {[null, ...TOPICS].map((t) => (
          <button key={t ?? 'all'} type="button" onClick={() => setTopic(t)} aria-pressed={topic === t} className={cn(tab, topic === t ? 'bg-pill text-foreground' : 'text-caption hover:text-foreground')}>
            {t ?? 'All'}
            <span className="text-[13px] font-normal text-caption">{t ? POSTS.filter((p) => p.topic === t).length : POSTS.length}</span>
          </button>
        ))}
        <a href={FEED} className="ml-auto inline-flex h-8 items-center gap-1.5 px-1 text-[14px] font-medium text-caption transition-colors duration-150 hover:text-foreground">
          <Rss className="size-3.5" aria-hidden="true" />
          RSS
        </a>
      </div>

      {lead && (
        // Beside its picture on a wide screen the newest post is set large. Stacked on a narrow one it is
        // the same size as a card, so the page reads the same whichever topic is chosen.
        <a href={postPath(lead)} className="group mt-6 grid items-center gap-4 lg:grid-cols-[1.15fr_1fr] lg:gap-12">
          <Cover post={lead} />
          <span className="block">
            <Topic>{lead.topic}</Topic>
            <h2 className="t-display mt-3 text-balance text-[22px] leading-[28px] transition-colors duration-150 group-hover:text-foreground/70 lg:mt-4 lg:text-[44px] lg:leading-[48px]">{stopped(lead.title)}</h2>
            <p className="mt-2 text-[16px] leading-[24px] text-body lg:mt-4 lg:text-[19px] lg:leading-[27px] lg:tracking-[-0.01em]">{lead.description}</p>
            <Byline post={lead} compact className="mt-5 lg:hidden" />
            <Byline post={lead} className="mt-6 hidden lg:flex" />
          </span>
        </a>
      )}

      {rest.length > 0 && (
        <ul className="mt-14 grid gap-x-8 gap-y-12 border-t border-rule pt-12 sm:grid-cols-2 lg:grid-cols-3">
          {rest.map((post) => (
            <li key={post.slug}>
              <Card post={post} />
            </li>
          ))}
        </ul>
      )}

      {!browsing &&
        (found.length > 0 ? (
          <>
            <p className="mt-8 text-[14px] text-caption">
              {found.length} {found.length === 1 ? 'post' : 'posts'}
            </p>
            <ul className="mt-6 grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
              {found.map((post) => (
                <li key={post.slug}>
                  <Card post={post} />
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="panel mt-10 px-6 py-10 text-center">
            <p className="t-display text-[22px] leading-[28px]">Nothing matches that.</p>
            <Button
              variant="soft"
              className="mt-5"
              onClick={() => {
                setQuery('')
                setTopic(null)
              }}
            >
              See all posts
            </Button>
          </div>
        ))}
    </>
  )
}

/* ------------------------------------------------------------------ A post */

/** The post's sections, beside it on a wide screen, with the one being read marked. */
function Contents({ items }: { items: { id: string; text: string }[] }) {
  const [active, setActive] = useState(items[0]?.id)
  useEffect(() => {
    const seen = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(e.target.id)
      },
      // A heading counts once it is under the header and in the top third of the window.
      { rootMargin: '-96px 0px -65% 0px' },
    )
    for (const s of items) {
      const el = document.getElementById(s.id)
      if (el) seen.observe(el)
    }
    return () => seen.disconnect()
  }, [items])
  if (items.length < 3) return null
  return (
    <nav aria-label="In this post" className="sticky top-28 text-[14px] leading-[20px]">
      <p className="font-semibold text-foreground">In this post</p>
      <ul className="mt-3 grid gap-2.5 border-l border-rule">
        {items.map((s) => (
          <li key={s.id}>
            <a href={`#${s.id}`} className={cn('-ml-px block border-l pl-4 transition-colors duration-150', active === s.id ? 'border-foreground text-foreground' : 'border-transparent text-caption hover:text-foreground')}>
              {s.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

function Article({ post }: { post: Post }) {
  const contents = useMemo(() => sections(post.body), [post])
  const more = POSTS.filter((p) => p.slug !== post.slug).slice(0, 3)
  return (
    <>
      <div className="mx-auto max-w-[680px] xl:grid xl:max-w-none xl:grid-cols-[minmax(0,680px)_208px] xl:justify-center xl:gap-16">
        <article className="min-w-0">
          {/* One line above the title, not two: the way back and the topic share it, so the title isn't pushed down the page. */}
          <div className="flex items-center gap-2 text-[14px] font-medium text-caption">
            <a href="/blog" className="inline-flex items-center gap-1.5 transition-colors duration-200 hover:text-foreground">
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              All posts
            </a>
            <span className="size-[3px] shrink-0 rounded-full bg-caption" aria-hidden="true" />
            <span>{post.topic}</span>
          </div>
          <h1 className="t-display mt-6 text-balance text-[36px] leading-[40px] sm:text-[52px] sm:leading-[56px]">{stopped(post.title)}</h1>
          <p className="mt-5 text-[20px] leading-[30px] tracking-[-0.01em] text-body sm:text-[22px] sm:leading-[32px]">{post.description}</p>
          <div className="mt-7 flex items-center justify-between gap-4 pb-2">
            <Byline post={post} />
            <Share post={post} quiet />
          </div>

          {/* A post with a video shows its picture on the player. One without shows it here, above the words. */}
          {post.poster && !post.video && <Cover post={post} className="mt-6" />}

          <div className="text-[18px] leading-[30px] text-body">
            <Markdown text={post.body} title={post.title} poster={post.poster} />
          </div>

          <div className="mt-14 flex flex-wrap items-center justify-between gap-4 border-t border-rule pt-6">
            <p className="text-[15px] font-medium text-foreground">Know someone this would help?</p>
            <Share post={post} />
          </div>

          <div className="mt-8 flex gap-4 rounded-xl p-5 ringed sm:p-6">
            <Avatar author={post.author} className="size-12" />
            <div className="min-w-0 text-[15px] leading-[22px]">
              <p className="text-[13px] text-caption">Written by</p>
              <p className="font-semibold text-foreground">{post.author.name}</p>
              <p className="mt-1 text-body">{post.author.bio}</p>
              {post.author.url && (
                <a href={post.author.url} target="_blank" rel="noreferrer" className="mt-2 inline-block font-medium t-link">
                  Follow on X
                </a>
              )}
            </div>
          </div>

          <div className="panel mt-4 flex flex-wrap items-center gap-x-6 gap-y-5 p-6 sm:p-8">
            <Ticky size={84} className="-rotate-6" />
            <div className="min-w-0 flex-1 basis-[220px]">
              <p className="t-display text-[24px] leading-[30px]">Ready when you are.</p>
              <p className="mt-1 text-[16px] leading-[24px] text-body">From $1 a code. Takes less than a minute.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="md" asChild>
                <a href="/buy">
                  Buy a claim code
                  <ArrowRight aria-hidden="true" />
                </a>
              </Button>
              <Button size="md" variant="soft" asChild>
                <a href="/redeem">Redeem a code</a>
              </Button>
            </div>
          </div>
        </article>

        <aside className="hidden xl:block">
          <Contents items={contents} />
        </aside>
      </div>

      {more.length > 0 && (
        <section className="mt-20 border-t border-rule pt-12">
          <h2 className="t-display text-[26px] leading-[32px]">More posts.</h2>
          <ul className="mt-8 grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
            {more.map((p) => (
              <li key={p.slug}>
                <Card post={p} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Missing() {
  return (
    <div className="max-w-[720px]">
      <h1 className="t-page">That post isn’t here.</h1>
      <p className="mt-2 text-[17px] leading-[26px] text-body">
        <a href="/blog" className="font-medium t-link">
          See all posts
        </a>
      </p>
    </div>
  )
}

/** `path` is the address being shown: /blog, or /blog/ and a post's file name. */
export default function Blog({ path }: { path: string }) {
  const slug = path.replace(/^\/blog\/?/, '').replace(/\/$/, '')
  const post = slug ? postBySlug(slug) : undefined
  // A built page already carries its title (vite.config.ts); this is for the dev server, which serves one page for all.
  useEffect(() => {
    document.title = post ? postTitle(post) : BLOG.title
  }, [post])
  return <Shell>{!slug ? <Index /> : post ? <Article post={post} /> : <Missing />}</Shell>
}
