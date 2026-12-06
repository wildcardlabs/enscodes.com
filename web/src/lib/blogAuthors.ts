/**
 * Who writes the blog. A post names its author in its heading block (`author: enscodes`); one that
 * names nobody is by the first author here. Like blogPost.ts, this imports nothing, so the build can
 * read it too.
 *
 * An author who has a .eth name is shown with that name's own ENS avatar.
 */
export type Author = {
  name: string
  /** One line under the name. */
  role: string
  /** A sentence for the end of a post. */
  bio: string
  /** Where the name links to. */
  url?: string
  /** A .eth name whose avatar to show. */
  ens?: string
}

export const AUTHORS: Record<string, Author> = {
  enscodes: {
    name: 'enscodes.eth',
    role: 'The team behind enscodes.com',
    bio: 'We build enscodes.com: claim codes that pay for ENS renewals.',
    url: 'https://x.com/enscodes',
    ens: 'enscodes.eth',
  },
}

export const DEFAULT_AUTHOR = 'enscodes'

/** The picture ENS serves for a name's avatar record. */
export const avatarOf = (author: Author): string | undefined => (author.ens ? `https://metadata.ens.domains/mainnet/avatar/${author.ens}` : undefined)
