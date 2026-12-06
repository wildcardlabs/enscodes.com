/**
 * What search engines and link previews are told about the site: each page's title and description,
 * and the questions on the landing page. Nothing here imports anything, because the build reads it
 * too (vite.config.ts writes these into each page's HTML) and the app uses it once it is running.
 */
export const SITE_URL = 'https://enscodes.com'
export const SITE_NAME = 'enscodes.com'

/** Where else the project lives. */
export const GITHUB_URL = 'https://github.com/wildcardlabs/enscodes.com'
export const X_HANDLE = 'enscodes'
export const X_URL = `https://x.com/${X_HANDLE}`

export type PageKey = 'home' | 'buy' | 'redeem' | 'codes' | 'dashboard' | 'terms' | 'privacy'
export type PageMeta = { path: string; title: string; description: string; /** False: kept out of search results. */ index: boolean }

const ABOUT = 'Buy a claim code with USDC and hand it to anyone. They redeem it to renew any .eth name. A code only ever pays for ENS renewals.'

export const PAGES: Record<PageKey, PageMeta> = {
  home: { path: '/', title: `Claim codes for ENS renewals | ${SITE_NAME}`, description: ABOUT, index: true },
  buy: {
    path: '/buy',
    title: `Buy a claim code for ENS renewals | ${SITE_NAME}`,
    description: 'Put USDC on a claim code, or on up to 200 at once, and hand them out as gifts or rewards. Each one renews any .eth name.',
    index: true,
  },
  redeem: {
    path: '/redeem',
    title: `Redeem a claim code | ${SITE_NAME}`,
    description: 'Have a claim code? Enter it and choose up to 5 .eth names to renew, yours or anyone’s, and how to split it between them.',
    index: true,
  },
  codes: { path: '/codes', title: `My codes | ${SITE_NAME}`, description: 'The claim codes bought with your wallet.', index: false },
  dashboard: { path: '/dashboard', title: `Dashboard | ${SITE_NAME}`, description: ABOUT, index: false },
  terms: { path: '/terms', title: `Terms of Use | ${SITE_NAME}`, description: `The terms that apply to using ${SITE_NAME}.`, index: true },
  privacy: { path: '/privacy', title: `Privacy Policy | ${SITE_NAME}`, description: `What ${SITE_NAME} does with information when you use it.`, index: true },
}

/** The landing page's questions, also given to search engines as they are. */
export const QUESTIONS: [string, string][] = [
  ['Who can use a code?', 'Anyone who has it, once. It can only pay for ENS renewals.'],
  ['What does it cost?', 'The code’s value plus a flat $0.05 service fee. A $10 code pays for $10 of renewals.'],
  ['Can I see my codes again later?', 'Yes. Connect the wallet you paid with and unlock them in My codes with your passkey.'],
  ['Does a code expire?', 'No.'],
  ['Can I get my money back?', 'Yes, if the code hasn’t been used. The service fee isn’t refunded.'],
]

export const urlOf = (page: PageMeta) => SITE_URL + (page.path === '/' ? '/' : page.path)

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** The site and its questions as schema.org data, for the landing page. */
function structuredData(): string {
  const data = [
    { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, url: `${SITE_URL}/` },
    { '@context': 'https://schema.org', '@type': 'Organization', name: SITE_NAME, url: `${SITE_URL}/`, logo: `${SITE_URL}/logo.png`, sameAs: [X_URL, GITHUB_URL] },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: QUESTIONS.map(([name, text]) => ({ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text } })),
    },
  ]
  // "<" is escaped so nothing in the data can end the script element.
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`
}

/** The tags that differ from page to page, as HTML for the document's head. */
export function headTags(key: PageKey): string {
  const page = PAGES[key]
  const url = urlOf(page)
  return [
    `<title>${attr(page.title)}</title>`,
    `<meta name="description" content="${attr(page.description)}" />`,
    page.index ? `<link rel="canonical" href="${url}" />` : '<meta name="robots" content="noindex, nofollow" />',
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${attr(page.title)}" />`,
    `<meta property="og:description" content="${attr(page.description)}" />`,
    `<meta property="og:image" content="${SITE_URL}/og.png" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    '<meta property="og:image:alt" content="A claim code ticket for ENS renewals, beside the words: Renewals you can hand over." />',
    // X falls back to the og: tags, but not always reliably, so its own are given too.
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:site" content="@${X_HANDLE}" />`,
    `<meta name="twitter:title" content="${attr(page.title)}" />`,
    `<meta name="twitter:description" content="${attr(page.description)}" />`,
    `<meta name="twitter:image" content="${SITE_URL}/og.png" />`,
    '<meta name="twitter:image:alt" content="A claim code ticket for ENS renewals, beside the words: Renewals you can hand over." />',
    ...(key === 'home' ? [structuredData()] : []),
  ].join('\n    ')
}

/* ---------- The blog ---------- */

/** The list of posts at /blog. */
export const BLOG = { path: '/blog', title: `Blog | ${SITE_NAME}`, description: 'Guides and notes on ENS, renewals and what we’re building.' }

/** The feed of posts, for readers that follow sites that way. The build writes it (vite.config.ts). */
export const FEED = '/blog/rss.xml'
const feedTag = `<link rel="alternate" type="application/rss+xml" title="${SITE_NAME} blog" href="${SITE_URL}${FEED}" />`

/** What the tags need to know about a post (see blogPost.ts, which this file must not import). */
type PostMeta = { slug: string; title: string; description: string; date: string; topic: string; author: { name: string; url?: string }; poster?: string; video?: string }

export const postTitle = (post: Pick<PostMeta, 'title'>) => `${post.title} | ${SITE_NAME}`

const ld = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`

/** The picture a link preview shows when a page has none of its own, and a post's cover (blogPost.ts), with their sizes. */
const SITE_IMAGE = { url: `${SITE_URL}/og.png`, width: 1200, height: 630, alt: 'A claim code ticket for ENS renewals, beside the words: Renewals you can hand over.' }
const POSTER = { width: 1280, height: 720 }

/**
 * `title` is the browser tab's, with the site's name after it; `headline` is what a link preview
 * prints over the picture, where the site's name is already shown beside it.
 */
function shareTags({ type, url, title, headline = title, description, image }: { type: string; url: string; title: string; headline?: string; description: string; image: { url: string; width: number; height: number; alt: string } }): string[] {
  return [
    `<title>${attr(title)}</title>`,
    `<meta name="description" content="${attr(description)}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:type" content="${type}" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${attr(headline)}" />`,
    `<meta property="og:description" content="${attr(description)}" />`,
    `<meta property="og:image" content="${image.url}" />`,
    `<meta property="og:image:width" content="${image.width}" />`,
    `<meta property="og:image:height" content="${image.height}" />`,
    `<meta property="og:image:alt" content="${attr(image.alt)}" />`,
    // X falls back to the og: tags, but not always reliably, so its own are given too.
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:site" content="@${X_HANDLE}" />`,
    `<meta name="twitter:title" content="${attr(headline)}" />`,
    `<meta name="twitter:description" content="${attr(description)}" />`,
    `<meta name="twitter:image" content="${image.url}" />`,
    `<meta name="twitter:image:alt" content="${attr(image.alt)}" />`,
  ]
}

/** The tags for the list of posts. */
export function blogHeadTags(): string {
  return [...shareTags({ type: 'website', url: SITE_URL + BLOG.path, title: BLOG.title, description: BLOG.description, image: SITE_IMAGE }), feedTag].join('\n    ')
}

/**
 * The tags for one post, with the post itself (and its video, if it has one) described as schema.org
 * data: that is what lets a search engine show its date and the video beside the result.
 */
export function postHeadTags(post: PostMeta): string {
  const url = `${SITE_URL}/blog/${post.slug}`
  // A post's cover is its preview picture; a post without one borrows the site's.
  const cover = post.poster ? { url: SITE_URL + post.poster, ...POSTER, alt: post.title } : SITE_IMAGE
  const image = cover.url
  const org = { '@type': 'Organization', name: SITE_NAME, url: `${SITE_URL}/`, logo: `${SITE_URL}/logo.png` }
  const data: unknown[] = [
    {
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: post.title,
      description: post.description,
      datePublished: post.date,
      articleSection: post.topic,
      image,
      mainEntityOfPage: url,
      author: { '@type': 'Organization', name: post.author.name, url: post.author.url ?? `${SITE_URL}/` },
      publisher: org,
    },
  ]
  if (post.video)
    data.push({
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: post.title,
      description: post.description,
      thumbnailUrl: image,
      uploadDate: post.date,
      embedUrl: `https://www.youtube-nocookie.com/embed/${post.video}`,
      contentUrl: `https://www.youtube.com/watch?v=${post.video}`,
    })
  return [...shareTags({ type: 'article', url, title: postTitle(post), headline: post.title, description: post.description, image: cover }), `<meta property="article:published_time" content="${post.date}" />`, `<meta property="article:section" content="${attr(post.topic)}" />`, feedTag, ...data.map(ld)].join('\n    ')
}
