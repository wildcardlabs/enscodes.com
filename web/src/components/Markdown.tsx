import { useState, type ReactNode } from 'react'
import { Play } from 'lucide-react'
import { Rule } from '@/components/ds/primitives'
import { anchor, youtubeId } from '@/lib/blogPost'
import { SITE_URL } from '@/lib/site'

/**
 * A blog post's Markdown, drawn as the site's own elements. It knows what posts use: headings,
 * paragraphs, bold, italics, links, inline code, both kinds of list, tables, quotes, pictures with a
 * caption, fenced code, a rule, and a YouTube link on a line of its own, which becomes a player.
 * Nothing is written into the page as HTML, so the site's rule against that (Trusted Types, see
 * trustedTypes.ts) holds here too.
 */

/** Headlines end with a full stop (DESIGN.md), unless they already end in punctuation. */
export const stopped = (text: string) => (/[\w)]$/.test(text) ? `${text}.` : text)

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*)/g

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**'))
      return (
        <strong key={i} className="font-semibold text-foreground">
          {part.slice(2, -2)}
        </strong>
      )
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`'))
      return (
        <code key={i} className="t-code rounded-[6px] bg-panel px-1.5 py-0.5 text-[0.86em] text-foreground">
          {part.slice(1, -1)}
        </code>
      )
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) return <em key={i}>{part.slice(1, -1)}</em>
    const link = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/)
    if (!link) return part
    const [, label, url] = link
    // A link to this site stays on whichever copy of it is open (a preview, a local build).
    const here = url.startsWith(SITE_URL)
    return (
      <a key={i} href={here ? url.slice(SITE_URL.length) || '/' : url} className="font-medium t-link" {...(here || url.startsWith('#') ? {} : { target: '_blank', rel: 'noreferrer' })}>
        {label}
      </a>
    )
  })
}

const cells = (row: string) =>
  row
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim())

/**
 * A YouTube video. Nothing is loaded from YouTube until someone presses play: before that it is a
 * picture kept on this site. The player comes from youtube-nocookie.com, which sets no cookies until
 * it plays; the site's own pages allow no frames at all, and only /blog allows this one (vercel.json).
 */
export function Video({ id, title, poster }: { id: string; title: string; poster?: string }) {
  const [playing, setPlaying] = useState(false)
  return (
    <div className="relative mt-8 aspect-video overflow-hidden rounded-xl bg-panel">
      {playing ? (
        <iframe
          className="absolute inset-0 size-full border-0"
          src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`}
          title={title}
          // The site sends no referrer anywhere; YouTube's player refuses to start without one.
          referrerPolicy="strict-origin-when-cross-origin"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
        />
      ) : (
        <button type="button" onClick={() => setPlaying(true)} aria-label={`Play the video: ${title}`} className="group absolute inset-0 size-full cursor-pointer">
          {poster && <img src={poster} alt="" width={1280} height={720} className="absolute inset-0 size-full object-cover" />}
          <span className="absolute inset-0 rounded-xl shadow-[inset_0_0_0_1px_var(--rule)]" aria-hidden="true" />
          <span className="absolute bottom-4 left-4 inline-flex h-11 items-center gap-2 rounded-pill bg-foreground px-4 text-[15px] font-medium text-background transition-colors duration-150 group-hover:bg-foreground/85 sm:bottom-5 sm:left-5">
            <Play className="size-4 fill-current" aria-hidden="true" />
            Play video
          </span>
        </button>
      )}
    </div>
  )
}

/** The post's text as blocks: runs of lines between blank ones, with a fenced block kept whole. */
function blocksOf(text: string): string[] {
  const blocks: string[] = []
  let run: string[] = []
  let fenced = false
  const end = () => {
    if (run.length) blocks.push(run.join('\n'))
    run = []
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) {
      if (!fenced) end()
      run.push(line)
      fenced = !fenced
      if (!fenced) end()
    } else if (!fenced && line.trim() === '') end()
    else run.push(line)
  }
  end()
  return blocks
}

const IMAGE = /^!\[([^\]]*)\]\((\S+?)(?:\s+"([^"]*)")?\)$/

export function Markdown({ text, title, poster }: { text: string; title: string; poster?: string }) {
  return (
    <>
      {blocksOf(text).map((block, i) => {
        const lines = block.split('\n')
        // The page draws the title itself, from the post's heading block.
        if (block.startsWith('# ') || block.startsWith('<!--')) return null
        if (block.startsWith('## '))
          return (
            <h2 key={i} id={anchor(block.slice(3))} className="t-display mt-14 scroll-mt-24 text-[26px] leading-[32px] sm:text-[30px] sm:leading-[36px]">
              {stopped(block.slice(3))}
            </h2>
          )
        if (block.startsWith('### '))
          return (
            <h3 key={i} className="mt-9 text-[20px] font-semibold leading-[28px] tracking-[-0.02em] text-foreground">
              {block.slice(4)}
            </h3>
          )
        if (block === '---') return <Rule key={i} className="mt-12" />
        if (block.startsWith('```'))
          return (
            <pre key={i} className="t-code mt-6 overflow-x-auto rounded-xl bg-panel px-5 py-4 text-[14px] leading-[22px] text-foreground">
              <code>{lines.slice(1, -1).join('\n')}</code>
            </pre>
          )
        const video = lines.length === 1 ? youtubeId(block) : null
        if (video) return <Video key={i} id={video} title={title} poster={poster} />
        const image = lines.length === 1 ? block.match(IMAGE) : null
        if (image)
          return (
            <figure key={i} className="mt-8">
              <img src={image[2]} alt={image[1]} loading="lazy" className="w-full rounded-xl shadow-[0_0_0_1px_var(--rule)]" />
              {image[3] && <figcaption className="mt-3 text-center text-[14px] leading-[20px] text-caption">{image[3]}</figcaption>}
            </figure>
          )
        if (lines.every((l) => l.startsWith('>')))
          return (
            <blockquote key={i} className="t-display mt-8 border-l-2 border-foreground pl-5 text-[22px] leading-[32px] sm:text-[24px] sm:leading-[34px]">
              {lines.map((l, j) => (
                <span key={j} className="block">
                  {inline(l.replace(/^>\s?/, ''))}
                </span>
              ))}
            </blockquote>
          )
        if (lines.every((l) => l.startsWith('|'))) {
          const [head, , ...rows] = lines.map(cells)
          return (
            <div key={i} className="mt-6 overflow-x-auto rounded-xl ringed">
              <table className="w-full border-collapse text-left text-[15px] leading-[22px]">
                <thead>
                  <tr>
                    {head.map((c, j) => (
                      <th key={j} className="whitespace-nowrap px-4 py-3 font-medium text-caption">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, r) => (
                    <tr key={r} className="border-t border-rule">
                      {row.map((c, j) => (
                        <td key={j} className={j === 0 ? 'whitespace-nowrap px-4 py-3 font-semibold text-foreground' : 'px-4 py-3'}>
                          {inline(c)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
        if (lines.every((l) => /^\d+\. /.test(l)))
          return (
            <ol key={i} className="mt-5 grid list-decimal gap-2 pl-6 marker:text-caption">
              {lines.map((l, j) => (
                <li key={j} className="pl-1">
                  {inline(l.replace(/^\d+\. /, ''))}
                </li>
              ))}
            </ol>
          )
        if (lines.every((l) => l.startsWith('- ')))
          return (
            <ul key={i} className="mt-5 grid list-disc gap-2 pl-6 marker:text-caption">
              {lines.map((l, j) => (
                <li key={j} className="pl-1">
                  {inline(l.slice(2))}
                </li>
              ))}
            </ul>
          )
        return (
          <p key={i} className="mt-6">
            {lines.map((l, j) => (
              <span key={j} className="block">
                {inline(l)}
              </span>
            ))}
          </p>
        )
      })}
    </>
  )
}
