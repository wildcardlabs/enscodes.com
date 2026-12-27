import { ArrowUpRight, Fuel, Loader2, LogOut, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { toast } from 'sonner'
import { type Address, formatGwei, getAddress, isAddress, parseEther, parseUnits } from 'viem'
import { Rows, SplitBar, StatusPill, Wrap } from '@/components/ds/primitives'
import { Logo } from '@/components/ds/Wordmark'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { WalletChoices } from '@/components/wallet'
import { chain, EXPLORER_URL, publicClient } from '@/lib/config'
import {
  type Activity,
  type Bucket,
  change,
  DashboardError,
  fmtAgo,
  fmtCount,
  fmtEth,
  fmtPercent,
  fmtWait,
  loadStats,
  type OpenCall,
  type OwnerCall,
  ownerRoute,
  period,
  type Range,
  RANGES,
  savedSession,
  sendAsOwner,
  sendOpen,
  series,
  type Session,
  signIn,
  signOut,
  type Stats,
  sweepFees,
  topUpRelayer,
  totals,
} from '@/lib/dashboard'
import { useEnsProfile } from '@/lib/ensProfile'
import { fmtDateSecs, fmtDelivered, fmtUsdc, truncAddress } from '@/lib/format'
import { errorMessage } from '@/lib/util'
import { cn } from '@/lib/utils'
import { type Connected, disconnect, useWallet } from '@/lib/wallet'

/**
 * The owner's dashboard: how the vault is doing, from its own events. It lives at /dashboard and
 * nothing on the site links to it. The numbers come from /api/stats, which only answers a request
 * signed by the vault's owner or a signer of the Safe that owns it. From its Operations tab the owner
 * can also change the vault.
 */

/* One colour per thing, the same in every chart: buying is orange, redeeming blue (as on My codes),
   cancelling grey, and codes still unused green. */
const BOUGHT = 'var(--orange)'
const REDEEMED = 'var(--app-blue)'
const CANCELLED = 'var(--caption)'
const UNUSED = 'var(--green)'
const RELAYED = 'var(--purple)'

const usd = (micro: number) => fmtUsdc(BigInt(Math.round(micro)))
const count = (n: number) => n.toLocaleString('en-US')
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`

export default function Dashboard() {
  const { connected, restoring } = useWallet()
  const [session, setSession] = useState<Session | null>(savedSession)
  const [stats, setStats] = useState<Stats | null>(null)
  const [state, setState] = useState<'idle' | 'signing' | 'loading' | 'forbidden' | 'unavailable'>('idle')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (s: Session, quiet = false, fresh = false) => {
    if (!quiet) setState('loading')
    try {
      setStats(await loadStats(s, fresh))
      setState('idle')
    } catch (err) {
      const kind = err instanceof DashboardError ? err.kind : 'unavailable'
      if (kind === 'unavailable' && quiet) return
      if (kind !== 'unavailable') {
        signOut()
        setSession(null)
        setStats(null)
      }
      setState(kind === 'sign_in' ? 'idle' : kind)
    }
  }, [])

  useEffect(() => {
    if (!session) return
    void load(session)
    // Fresh numbers every minute while the page is in view.
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(session, true), 60_000)
    return () => clearInterval(timer)
  }, [session, load])

  const enter = async () => {
    if (!connected) return
    setError(null)
    setState('signing')
    try {
      setSession(await signIn(connected.client, connected.address))
    } catch (err) {
      const e = err as { code?: number; shortMessage?: string }
      // A WalletConnect session keeps the permissions it was made with, so one without signing needs replacing.
      if (e.code === 4200) disconnect()
      setError(e.code === 4200 ? 'This connection can’t sign messages. Connect your wallet again.' : e.code === 4001 ? 'You cancelled the request in your wallet.' : (e.shortMessage ?? 'Could not sign in.'))
      setState('idle')
    }
  }
  // A wallet that has just connected starts without the last one's error.
  useEffect(() => {
    if (connected) setError(null)
  }, [connected])
  const leave = () => {
    signOut()
    setSession(null)
    setStats(null)
    setState('idle')
  }

  if (session && stats) return <Board stats={stats} session={session} refresh={(fresh) => load(session, true, fresh)} leave={leave} />

  return (
    <div className="grid min-h-dvh place-items-center px-5 py-16">
      <div className="w-full max-w-[380px]">
        <Logo className="h-[34px]" />
        <h1 className="t-page mt-8">Dashboard.</h1>
        {session ? (
          state === 'unavailable' ? (
            <>
              <p className="mt-2 text-[15px] text-body">The numbers couldn’t be loaded.</p>
              <Button className="mt-5" onClick={() => void load(session)}>
                Try again
              </Button>
            </>
          ) : (
            <p className="mt-4 flex items-center gap-2 text-[15px] text-caption">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Loading
            </p>
          )
        ) : restoring ? null : !connected ? (
          <>
            <p className="mt-2 text-[15px] text-body">Log in with the owner’s wallet, or a signer of its Safe.</p>
            <WalletChoices className="mt-5" onError={setError} />
          </>
        ) : state === 'forbidden' ? (
          <>
            <p className="mt-2 text-[15px] text-body">This wallet can’t open the dashboard.</p>
            <p className="t-code mt-1 text-[13px] text-caption">{truncAddress(connected.address)}</p>
            <Button
              variant="soft"
              className="mt-5"
              onClick={() => {
                disconnect()
                setState('idle')
              }}
            >
              Use another wallet
            </Button>
          </>
        ) : (
          <>
            <p className="mt-2 text-[15px] text-body">Sign a message to prove this wallet may open the dashboard. It’s free and moves nothing.</p>
            <p className="t-code mt-1 text-[13px] text-caption">{truncAddress(connected.address)}</p>
            <Button size="md" className="mt-5" disabled={state === 'signing'} onClick={() => void enter()}>
              {state === 'signing' && <Loader2 className="animate-spin" aria-hidden="true" />}
              Sign in
            </Button>
          </>
        )}
        {error && <p className="mt-3 text-[13px] text-red">{error}</p>}
      </div>
    </div>
  )
}

// -------------------------------------------------------------------------------------- board

function Board({ stats, session, refresh, leave }: { stats: Stats; session: Session; refresh: (fresh?: boolean) => Promise<void>; leave: () => void }) {
  const [range, setRange] = useState<Range>('30d')
  const [busy, setBusy] = useState(false)
  const again = () => {
    setBusy(true)
    void refresh().finally(() => setBusy(false))
  }

  return (
    <div className="min-h-dvh pb-16">
      <header className="sticky top-0 z-20 bg-background">
        <Wrap className="max-w-[1240px]">
          <div className="flex h-[64px] items-center gap-3">
            {/* The logo, then "Dashboard" and the network on one baseline. */}
            <div className="flex items-center gap-3 text-heading">
              <Logo className="h-[26px]" />
              <div className="flex translate-y-px items-baseline gap-2.5">
                <span className="text-[15px] leading-none font-medium text-heading">Dashboard</span>
                <span className="hidden text-[13px] leading-none text-caption sm:inline">· {chain.name}</span>
              </div>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <span className="hidden text-[13px] text-caption md:inline" title={`Block ${stats.block}`}>
                Updated {new Date(stats.asOf * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
              </span>
              <Button variant="soft" size="icon" onClick={again} disabled={busy} aria-label="Refresh">
                <RefreshCw className={cn(busy && 'animate-spin')} aria-hidden="true" />
              </Button>
              <Button variant="soft" onClick={leave} title={session.address}>
                <LogOut aria-hidden="true" />
                <span className="hidden sm:inline">Sign out</span>
              </Button>
            </div>
          </div>
        </Wrap>
        <hr className="m-0 h-px border-0 bg-rule" />
      </header>

      <Wrap className="max-w-[1240px] pt-8">
        {stats.days.length === 0 ? (
          <p className="panel p-6 text-[15px] text-body">Nothing has happened at the vault yet. The first purchase will show up here.</p>
        ) : (
          <Tabs defaultValue="overview" className="gap-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <TabsList className="w-full sm:w-fit">
                <TabsTrigger value="overview" className="flex-auto px-1.5 sm:px-3">
                  Overview
                </TabsTrigger>
                <TabsTrigger value="buyers" className="flex-auto px-1.5 sm:px-3">
                  Buyers
                </TabsTrigger>
                <TabsTrigger value="activity" className="flex-auto px-1.5 sm:px-3">
                  Activity
                </TabsTrigger>
                <TabsTrigger value="operations" className="flex-auto px-1.5 sm:px-3">
                  Operations
                </TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="overview">
              <Overview stats={stats} range={range} setRange={setRange} />
            </TabsContent>
            <TabsContent value="buyers">
              <Buyers stats={stats} />
            </TabsContent>
            <TabsContent value="activity">
              <ActivityLog stats={stats} />
            </TabsContent>
            <TabsContent value="operations">
              <Operations stats={stats} refresh={() => refresh(true)} />
            </TabsContent>
          </Tabs>
        )}
      </Wrap>
    </div>
  )
}

/** A beige panel, as elsewhere on the site: no border, no shadow. */
function Tile({ className, ...props }: React.ComponentProps<typeof Card>) {
  return <Card className={cn('ring-0', className)} {...props} />
}

/** One headline number, with how it moved against the period before. */
function Stat({ label, value, delta, note }: { label: string; value: string; delta?: number | null; note?: ReactNode }) {
  return (
    <Tile>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="font-display text-[28px] leading-8 font-semibold tracking-[-0.03em] tabular-nums">{value}</CardTitle>
        {delta !== undefined && delta !== null && (
          <CardAction>
            <Badge variant="outline" className="bg-background tabular-nums">
              {delta < 0 ? <TrendingDown aria-hidden="true" /> : <TrendingUp aria-hidden="true" />}
              {/* Past ten times as much, a percentage stops meaning anything: say "12×". */}
              {delta >= 9 ? `${Math.round(delta + 1)}×` : `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${fmtPercent(Math.abs(delta))}`}
            </Badge>
          </CardAction>
        )}
      </CardHeader>
      {note && <CardContent className="text-[13px] text-caption">{note}</CardContent>}
    </Tile>
  )
}

function RangePicker({ range, setRange }: { range: Range; setRange: (r: Range) => void }) {
  return (
    <>
      <ToggleGroup type="single" variant="outline" value={range} onValueChange={(v) => v && setRange(v as Range)} className="hidden sm:flex" aria-label="Period">
        {RANGES.map((r) => (
          <ToggleGroupItem key={r.value} value={r.value} className="px-3 data-[state=on]:bg-pill">
            {r.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Select value={range} onValueChange={(v) => setRange(v as Range)}>
        <SelectTrigger className="w-[130px] sm:hidden" aria-label="Period">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {RANGES.map((r) => (
            <SelectItem key={r.value} value={r.value}>
              {r.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  )
}

// ----------------------------------------------------------------------------------- overview

const soldConfig = { sold: { label: 'Value sold', color: BOUGHT } } satisfies ChartConfig
const codesConfig = {
  boughtTotal: { label: 'Bought', color: BOUGHT },
  redeemedTotal: { label: 'Redeemed', color: REDEEMED },
  cancelledTotal: { label: 'Cancelled', color: CANCELLED },
} satisfies ChartConfig

const CODE_LINES = ['boughtTotal', 'redeemedTotal', 'cancelledTotal'] as const

/** Axis numbers, short: 950, 1.2k, 10k, 2.5m. */
const compact = (v: number) => (v >= 1e6 ? `${+(v / 1e6).toFixed(1)}m` : v >= 1e3 ? `${+(v / 1e3).toFixed(1)}k` : `${v}`)

/** A tooltip row: the series' swatch and name, then its value in ink. */
const tipRow = (config: ChartConfig, fmt: (v: number) => string) => (value: unknown, name: unknown, item: { color?: string }) => (
  <>
    <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: item.color }} aria-hidden="true" />
    <span className="text-muted-foreground">{config[String(name)]?.label ?? String(name)}</span>
    <span className="ml-auto pl-4 font-medium text-foreground tabular-nums">{fmt(Number(value))}</span>
  </>
)

function Overview({ stats, range, setRange }: { stats: Stats; range: Range; setRange: (r: Range) => void }) {
  const { all, now, before } = useMemo(() => period(stats.days, range), [stats.days, range])
  const t = useMemo(() => totals(now), [now])
  const b = useMemo(() => (before ? totals(before) : null), [before])
  const { points, weekly } = useMemo(() => series(all, now), [all, now])
  const label = RANGES.find((r) => r.value === range)!
  const each = weekly ? 'week' : 'day'

  const { codes } = stats
  const life = useMemo(() => totals(stats.days), [stats.days])
  // A leftover the buyer couldn't receive stays in the vault until they claim it, so it isn't returned yet.
  const directChange = Math.max(0, life.change - stats.refunds.held)
  const returned = directChange + stats.refunds.claimed + life.cancelledValue
  const inVault = codes.unusedValue + stats.owed.total

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-[13px] text-caption">{before ? `Compared with the ${label.label} before.` : range === 'all' ? 'Since the vault’s first day.' : `The last ${label.label}.`}</p>
        <RangePicker range={range} setRange={setRange} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Value sold" value={usd(t.sold)} delta={change(t.sold, b?.sold)} note={`${plural(t.purchases, 'purchase')} · ${usd(t.purchases ? t.sold / t.purchases : 0)} each`} />
        <Stat label="Codes sold" value={count(t.codes)} delta={change(t.codes, b?.codes)} note={`${usd(t.codes ? t.sold / t.codes : 0)} a code on average`} />
        <Stat label="Codes redeemed" value={count(t.redeemed)} delta={change(t.redeemed, b?.redeemed)} note={`${usd(t.spent)} paid to ENS`} />
        <Stat label="New buyers" value={count(t.newBuyers)} delta={change(t.newBuyers, b?.newBuyers)} note={`${count(stats.buyerCount)} in total`} />
        <Stat label="Names renewed" value={count(t.names)} delta={change(t.names, b?.names)} note={t.seconds ? `${fmtDelivered(BigInt(t.seconds))} added` : 'No time added yet'} />
        <Stat label="Fees earned" value={usd(t.fees)} delta={change(t.fees, b?.fees)} note={`${usd(stats.fee)} a code`} />
        <Stat label="Codes cancelled" value={count(t.cancelled)} delta={change(t.cancelled, b?.cancelled)} note={`${usd(t.cancelledValue)} returned`} />
        <Stat label="Sponsored redemptions" value={t.redeemed ? fmtPercent(t.relayed / t.redeemed) : '–'} note={`${count(t.relayed)} of ${count(t.redeemed)}, fee paid by the relayer`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Tile>
          <CardHeader>
            <CardTitle>Value sold</CardTitle>
            <CardDescription>USDC put on codes, each {each}.</CardDescription>
          </CardHeader>
          <CardContent>
            <ChartContainer config={soldConfig} className="aspect-auto h-[260px] w-full">
              <BarChart data={points.map((p) => ({ ...p, sold: p.sold / 1e6 }))} margin={{ left: 0, right: 8, top: 8 }} maxBarSize={28}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={(v: string) => v.replace('Week of ', '')} />
                <YAxis width={48} tickLine={false} axisLine={false} tickFormatter={(v: number) => `$${compact(v)}`} />
                <ChartTooltip cursor={{ fill: 'var(--pill)' }} content={<ChartTooltipContent formatter={tipRow(soldConfig, (v) => usd(v * 1e6))} />} />
                <Bar dataKey="sold" fill="var(--color-sold)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ChartContainer>
          </CardContent>
        </Tile>

        <Tile>
          <CardHeader>
            <CardTitle>Codes</CardTitle>
            <CardDescription>Running totals since the first day. The gap between bought and the rest is what’s still unused.</CardDescription>
          </CardHeader>
          <CardContent>
            <ChartContainer config={codesConfig} className="aspect-auto h-[260px] w-full">
              <LineChart data={points} margin={{ left: 0, right: 8, top: 8 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={(v: string) => v.replace('Week of ', '')} />
                <YAxis width={48} tickLine={false} axisLine={false} allowDecimals={false} tickFormatter={compact} />
                <ChartTooltip content={<ChartTooltipContent formatter={tipRow(codesConfig, count)} />} />
                <ChartLegend content={<ChartLegendContent />} itemSorter={(item) => CODE_LINES.indexOf(item.dataKey as (typeof CODE_LINES)[number])} />
                {CODE_LINES.map((key) => (
                  <Line key={key} dataKey={key} type="stepAfter" stroke={`var(--color-${key})`} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
                ))}
              </LineChart>
            </ChartContainer>
          </CardContent>
        </Tile>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Tile>
          <CardHeader>
            <CardTitle>Where the codes are</CardTitle>
            <CardDescription>Every code sold so far.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5">
            <SplitBar
              segments={[
                { key: 'unused', label: 'Unused', detail: count(codes.unused), value: codes.unused, color: UNUSED },
                { key: 'redeemed', label: 'Redeemed', detail: count(codes.redeemed), value: codes.redeemed, color: REDEEMED },
                { key: 'cancelled', label: 'Cancelled', detail: count(codes.cancelled), value: codes.cancelled, color: CANCELLED },
              ]}
            />
            <Rows
              rows={[
                ['Redeemed so far', codes.sold ? fmtPercent(codes.redeemed / codes.sold) : '–'],
                ['Typical wait before redeeming', stats.redeemTime.median === null ? '–' : fmtWait(stats.redeemTime.median)],
                ['Value still unused', usd(codes.unusedValue)],
              ]}
            />
          </CardContent>
        </Tile>

        <Tile>
          <CardHeader>
            <CardTitle>Where the money went</CardTitle>
            <CardDescription>{usd(life.sold)} put on codes so far.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5">
            <SplitBar
              segments={[
                { key: 'vault', label: 'Waiting in the vault', detail: usd(inVault), value: inVault, color: UNUSED },
                { key: 'ens', label: 'Paid to ENS', detail: usd(life.spent), value: life.spent, color: REDEEMED },
                { key: 'back', label: 'Returned to buyers', detail: usd(returned), value: returned, color: CANCELLED },
              ]}
            />
            <Rows
              rows={[
                ['Returned as change from redeemed codes', usd(directChange)],
                ...(stats.refunds.held > 0
                  ? ([
                      ['Change claimed later by buyers', usd(stats.refunds.claimed)],
                      ['Change held for buyers to claim', usd(stats.owed.total)],
                    ] as [string, string][])
                  : []),
                ['Returned from cancelled codes', usd(life.cancelledValue)],
                ['Fees earned', usd(life.fees)],
              ]}
            />
          </CardContent>
        </Tile>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <BarList title="Purchase size" note="Purchases by how many codes they held." rows={stats.sizes.map((s) => ({ label: s.label, value: s.purchases ?? 0 }))} unit="purchase" color={BOUGHT} />
        <BarList title="Code value" note="Codes by what was put on them." rows={asRows(stats.values)} unit="code" color={BOUGHT} />
        <BarList title="Time to redeem" note="How long codes waited after they were bought." rows={asRows(stats.redeemTime.buckets)} unit="code" color={REDEEMED} />
      </div>

      <Tile>
        <CardHeader>
          <CardTitle>Names renewed most</CardTitle>
          <CardDescription>{plural(stats.uniqueNames, 'name')} renewed so far.</CardDescription>
        </CardHeader>
        <CardContent>
          {stats.topNames.length === 0 ? (
            <p className="text-[14px] text-caption">No code has been redeemed yet.</p>
          ) : (
            <div className="overflow-hidden rounded-lg bg-background">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead className="text-right">Codes used on it</TableHead>
                    <TableHead className="text-right">Time added</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stats.topNames.map((n) => (
                    <TableRow key={n.name}>
                      <TableCell className="font-medium text-foreground">{n.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{count(n.times)}</TableCell>
                      <TableCell className="text-right">{fmtDelivered(BigInt(n.seconds))}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Tile>
    </div>
  )
}

const asRows = (buckets: Bucket[]) => buckets.map((b) => ({ label: b.label, value: b.codes }))

/** A short ranked list as bars: the label, a thin bar, the number. Every bar is labelled, so it reads without a hover. */
function BarList({ title, note, rows, unit, color }: { title: string; note: string; rows: { label: string; value: number }[]; unit: string; color: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  return (
    <Tile>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{note}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-2.5">
          {rows.map((r) => (
            <li key={r.label} className="grid grid-cols-[108px_1fr_auto] items-center gap-3 text-[13px]" title={`${r.label}: ${plural(r.value, unit)}`}>
              <span className="truncate text-body">{r.label}</span>
              <span className="h-2 rounded-full bg-pill">
                {r.value > 0 && <span className="block h-full min-w-1.5 rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: color }} />}
              </span>
              <span className="min-w-8 text-right font-medium text-foreground tabular-nums">{count(r.value)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Tile>
  )
}

// ------------------------------------------------------------------------------------- buyers

/** A wallet: a given name, or its ENS name if it has one, linked to the explorer. */
function Who({ address, name }: { address: string; name?: string }) {
  const profile = useEnsProfile(name ? undefined : (address as Address))
  const text = name ?? profile?.name ?? truncAddress(address)
  const cls = cn('whitespace-nowrap', !name && !profile && 't-code text-[13px]')
  return EXPLORER_URL ? (
    <a href={`${EXPLORER_URL}/address/${address}`} target="_blank" rel="noreferrer" title={address} className={cn(cls, 'text-foreground hover:text-app-blue')}>
      {text}
    </a>
  ) : (
    <span title={address} className={cn(cls, 'text-foreground')}>
      {text}
    </span>
  )
}

function TxLink({ tx }: { tx: string }) {
  if (!EXPLORER_URL) return <span className="t-code text-[12px] text-caption">{tx.slice(0, 10)}</span>
  return (
    <a href={`${EXPLORER_URL}/tx/${tx}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-caption hover:text-app-blue" aria-label="Open the transaction">
      <span className="t-code text-[12px]">{tx.slice(0, 8)}</span>
      <ArrowUpRight className="size-3.5" aria-hidden="true" />
    </a>
  )
}

const PAGE = 25

function Buyers({ stats }: { stats: Stats }) {
  const [shown, setShown] = useState(PAGE)
  const life = useMemo(() => totals(stats.days), [stats.days])
  const top = stats.buyers[0]
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Buyers" value={count(stats.buyerCount)} note="Wallets that bought at least once" />
        <Stat label="Came back" value={stats.buyerCount ? fmtPercent(stats.repeatBuyers / stats.buyerCount) : '–'} note={`${plural(stats.repeatBuyers, 'buyer')} bought more than once`} />
        <Stat label="Spent per buyer" value={usd(stats.buyerCount ? life.sold / stats.buyerCount : 0)} note={`${count(stats.buyerCount ? Math.round(life.codes / stats.buyerCount) : 0)} codes each on average`} />
        <Stat label="Largest buyer" value={top && life.sold ? fmtPercent(top.sold / life.sold) : '–'} note="Share of everything sold" />
      </div>
      <Tile>
        <CardHeader>
          <CardTitle>Buyers</CardTitle>
          <CardDescription>Largest first.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-hidden rounded-lg bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Wallet</TableHead>
                  <TableHead className="text-right">Value</TableHead>
                  <TableHead className="text-right">Purchases</TableHead>
                  <TableHead className="text-right">Codes</TableHead>
                  <TableHead className="text-right">Redeemed</TableHead>
                  <TableHead className="text-right">Cancelled</TableHead>
                  <TableHead className="text-right">Unused</TableHead>
                  <TableHead className="text-right">First bought</TableHead>
                  <TableHead className="text-right">Last bought</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.buyers.slice(0, shown).map((b) => (
                  <TableRow key={b.address}>
                    <TableCell>
                      <Who address={b.address} />
                    </TableCell>
                    <TableCell className="text-right font-medium text-foreground tabular-nums">{usd(b.sold)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(b.purchases)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(b.codes)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(b.redeemed)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(b.cancelled)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {count(b.unused)} <span className="text-caption">· {usd(b.unusedValue)}</span>
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">{fmtDateSecs(b.first)}</TableCell>
                    <TableCell className="text-right whitespace-nowrap">{fmtDateSecs(b.last)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {stats.buyers.length > shown && (
            <Button variant="soft" className="mt-4" onClick={() => setShown((n) => n + PAGE)}>
              Show more
            </Button>
          )}
        </CardContent>
      </Tile>
    </div>
  )
}

// ----------------------------------------------------------------------------------- activity

const KINDS: Record<Activity['kind'], { text: string; color: string }> = {
  bought: { text: 'Bought', color: BOUGHT },
  redeemed: { text: 'Redeemed', color: REDEEMED },
  cancelled: { text: 'Cancelled', color: CANCELLED },
  swept: { text: 'Fees swept', color: RELAYED },
  refund: { text: 'Change held', color: CANCELLED },
  renewer: { text: 'Renewers', color: 'var(--red)' },
  verifier: { text: 'Signature schemes', color: 'var(--red)' },
  admin: { text: 'Settings', color: 'var(--caption)' },
}

const RENEWER_TEXT = { proposed: 'Renewer proposed', added: 'Renewer added', cancelled: 'Renewer proposal cancelled', removed: 'Renewer removed' } as const
const VERIFIER_TEXT = {
  proposed: 'Signature scheme proposed',
  added: 'Signature scheme put on sale',
  cancelled: 'Signature scheme proposal cancelled',
  removed: 'Signature scheme taken off sale',
  frozen: 'Signature scheme frozen',
  unfrozen: 'Signature scheme unfrozen',
} as const
const ADMIN_TEXT = {
  paused: 'Vault paused',
  unpaused: 'Vault reopened',
  limit: 'Largest code changed',
  ownershipStarted: 'Ownership handover started',
  ownershipTransferred: 'Ownership transferred',
} as const

function detail(a: Activity): ReactNode {
  if (a.kind === 'bought') return `${plural(a.codes, 'code')} bought`
  if (a.kind === 'cancelled') return `${plural(a.codes, 'code')} cancelled`
  if (a.kind === 'swept') return 'Fees sent to the fee wallet'
  if (a.kind === 'refund') return a.claimed ? 'Held change claimed by the buyer' : 'Change the buyer couldn’t receive, held for them'
  if (a.kind === 'renewer') return a.activatesAt ? `${RENEWER_TEXT[a.change]}, can be activated from ${fmtWhen(a.activatesAt)}` : RENEWER_TEXT[a.change]
  if (a.kind === 'verifier') return a.activatesAt ? `${VERIFIER_TEXT[a.change]}, can be activated from ${fmtWhen(a.activatesAt)}` : VERIFIER_TEXT[a.change]
  if (a.kind === 'admin') return a.change === 'limit' && a.amount !== null ? `${ADMIN_TEXT.limit} to ${usd(a.amount)}` : ADMIN_TEXT[a.change]
  return (
    <>
      {a.names.slice(0, 2).join(', ')}
      {a.names.length > 2 && ` and ${a.names.length - 2} more`}
    </>
  )
}

const amountOf = (a: Activity): number | null => (a.kind === 'redeemed' ? a.spent : a.kind === 'renewer' || a.kind === 'verifier' || a.kind === 'admin' ? null : a.amount)
const fmtWhen = (secs: number) => new Date(secs * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function ActivityLog({ stats }: { stats: Stats }) {
  const [kind, setKind] = useState<'all' | Activity['kind']>('all')
  const [shown, setShown] = useState(PAGE)
  const rows = useMemo(() => stats.activity.filter((a) => kind === 'all' || a.kind === kind), [stats.activity, kind])
  return (
    <Tile>
      <CardHeader>
        <CardTitle>Activity</CardTitle>
        <CardDescription>The latest {count(stats.activity.length)} things that happened at the vault, newest first.</CardDescription>
        <CardAction>
          <Select
            value={kind}
            onValueChange={(v) => {
              setKind(v as typeof kind)
              setShown(PAGE)
            }}
          >
            <SelectTrigger className="w-[150px] bg-background" aria-label="Show">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="all">Everything</SelectItem>
              {(Object.keys(KINDS) as Activity['kind'][]).map((k) => (
                <SelectItem key={k} value={k}>
                  {KINDS[k].text}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardAction>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-[14px] text-caption">Nothing of this kind yet.</p>
        ) : (
          <div className="overflow-hidden rounded-lg bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>What</TableHead>
                  <TableHead>Wallet</TableHead>
                  <TableHead>Details</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Transaction</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.slice(0, shown).map((a, i) => (
                  <TableRow key={`${a.tx}:${a.kind}:${i}`}>
                    <TableCell className="whitespace-nowrap" title={new Date(a.at * 1000).toLocaleString('en-GB')}>
                      {fmtAgo(a.at, stats.asOf)}
                    </TableCell>
                    <TableCell>
                      <StatusPill color={KINDS[a.kind].color}>{KINDS[a.kind].text}</StatusPill>
                    </TableCell>
                    <TableCell>{a.who === null ? <span className="text-caption">–</span> : a.kind === 'redeemed' && a.relayed ? <Who address={a.who} name="Relayer" /> : <Who address={a.who} />}</TableCell>
                    <TableCell className="max-w-[320px] truncate" title={a.kind === 'redeemed' && a.buyer ? `Code bought by ${a.buyer}` : undefined}>
                      {detail(a)}
                    </TableCell>
                    <TableCell className="text-right font-medium text-foreground tabular-nums">{amountOf(a) === null ? <span className="text-caption">–</span> : usd(amountOf(a)!)}</TableCell>
                    <TableCell className="text-right">
                      <TxLink tx={a.tx} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {rows.length > shown && (
          <Button variant="soft" className="mt-4" onClick={() => setShown((n) => n + PAGE)}>
            Show more
          </Button>
        )}
      </CardContent>
    </Tile>
  )
}

// --------------------------------------------------------------------------------- operations

function Operations({ stats, refresh }: { stats: Stats; refresh: () => Promise<void> }) {
  const { connected } = useWallet()
  const { relayer, relayed, byWallet, state, owed, governance } = stats
  const life = useMemo(() => totals(stats.days), [stats.days])
  const [login, setLogin] = useState(false)
  const [topUp, setTopUp] = useState(false)
  const [sweeping, setSweeping] = useState(false)
  const balance = BigInt(relayer.balance)
  const gas = BigInt(relayed.gas)
  const each = relayed.count ? gas / BigInt(relayed.count) : 0n
  const priced = relayer.maxFeeUsd !== null
  const why = !relayer.address ? 'Not set up' : !relayer.signer ? 'Can’t sign' : !relayer.funded ? 'Out of gas' : priced && relayer.ethUsd === null ? 'No ETH price' : !relayer.affordable ? 'Network fee too high' : 'Off'
  // Fees under a dollar keep their third decimal: one name costs a few cents.
  const dollars = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 3 : 2 })}`
  const address = (a: string) =>
    EXPLORER_URL ? (
      <a href={`${EXPLORER_URL}/address/${a}`} target="_blank" rel="noreferrer" className="t-code text-[13px] hover:text-app-blue" title={a}>
        {truncAddress(a)}
      </a>
    ) : (
      <span className="t-code text-[13px]" title={a}>
        {truncAddress(a)}
      </span>
    )

  useEffect(() => {
    if (connected) setLogin(false)
  }, [connected])

  // Everything the vault holds is owed to someone: unused codes, held change, or fees. More than that
  // is USDC sent to it directly; less would mean something is wrong.
  const gap = state.usdc - stats.codes.unusedValue - owed.total - state.feesAccrued

  const sweep = async () => {
    if (!connected) return setLogin(true)
    setSweeping(true)
    try {
      const sent = await sweepFees(connected.client, connected.address)
      toast.success(`${usd(Number(sent))} sent to the fee wallet.`)
      await refresh()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSweeping(false)
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Tile>
        <CardHeader>
          <CardTitle>Relayer</CardTitle>
          <CardDescription>Pays the network fee for sponsored redemptions.</CardDescription>
          <CardAction>
            <StatusPill color={relayer.enabled ? 'var(--green)' : 'var(--red)'}>{relayer.enabled ? 'Working' : why}</StatusPill>
          </CardAction>
        </CardHeader>
        <CardContent className="grid gap-5">
          <Rows
            rows={[
              ['Address', relayer.address ? address(relayer.address) : '–'],
              ['Balance', fmtEth(balance)],
              ['Spent on fees so far', fmtEth(gas)],
              ['Fee per redemption', relayed.count ? fmtEth(each) : '–'],
              ['Redemptions left', each > 0n ? `About ${fmtCount(Number(balance / each))}` : '–'],
              ['Network fee now', `${fmtGwei(BigInt(relayer.gasPrice))} gwei`],
              ...(priced
                ? ([
                    ['Covers up to', `${dollars(relayer.maxFeeUsd!)} a redemption`],
                    ['One name now', relayer.oneNameUsd !== null ? `About ${dollars(relayer.oneNameUsd)}, typically` : '–'],
                    ['ETH price', relayer.ethUsd !== null ? `${dollars(relayer.ethUsd)} · Chainlink, ${fmtAgo(relayer.ethUsdAt!, stats.asOf)}` : 'Unavailable'],
                  ] as [string, string][])
                : ([['Stops sponsoring above', `${fmtGwei(BigInt(relayer.maxFee))} gwei`]] as [string, string][])),
            ]}
          />
          <SplitBar
            segments={[
              { key: 'relayed', label: 'Sponsored', detail: count(relayed.count), value: relayed.count, color: RELAYED },
              { key: 'wallet', label: 'From a wallet', detail: count(byWallet.count), value: byWallet.count, color: CANCELLED },
            ]}
          />
          {relayer.address && (
            <Button variant="soft" className="justify-self-start" onClick={() => (connected ? setTopUp(true) : setLogin(true))}>
              <Fuel aria-hidden="true" />
              Top up ETH
            </Button>
          )}
        </CardContent>
      </Tile>

      <Tile>
        <CardHeader>
          <CardTitle>Vault</CardTitle>
          <CardDescription>The contract that holds every unused code’s value.</CardDescription>
          <CardAction>
            <StatusPill color={state.paused ? 'var(--red)' : 'var(--green)'}>{state.paused ? 'Paused' : 'Open'}</StatusPill>
          </CardAction>
        </CardHeader>
        <CardContent>
          <Rows
            rows={[
              ['Address', address(stats.vault)],
              ['Network', chain.name],
              ['USDC held', usd(state.usdc)],
              ['For unused codes', usd(stats.codes.unusedValue)],
              ['Held for buyers', usd(owed.total)],
              ['Fees waiting', usd(state.feesAccrued)],
              gap === 0
                ? ['Balance check', 'Adds up']
                : gap > 0
                  ? ['Extra, sent in directly', usd(gap)]
                  : ['Short by', <span className="font-medium text-red">{usd(-gap)}</span>],
              ['Largest code allowed', usd(state.maxCodeAmount)],
              ['Read at block', count(stats.block)],
            ]}
          />
        </CardContent>
      </Tile>

      <Tile>
        <CardHeader>
          <CardTitle>Fees</CardTitle>
          <CardDescription>{usd(stats.fee)} on every code sold.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5">
          <Rows
            rows={[
              ['Earned so far', usd(life.fees)],
              ['Waiting in the vault', usd(state.feesAccrued)],
              ['Already swept', usd(stats.feesSwept)],
              ['Fee wallet', address(state.feeRecipient)],
            ]}
          />
          <Button variant="soft" className="justify-self-start" disabled={sweeping || state.feesAccrued === 0} onClick={() => void sweep()}>
            {sweeping && <Loader2 className="animate-spin" aria-hidden="true" />}
            {state.feesAccrued === 0 ? 'Nothing to sweep' : `Sweep ${usd(state.feesAccrued)}`}
          </Button>
        </CardContent>
      </Tile>

      {governance && <Control governance={governance} asOf={stats.asOf} address={address} />}
      {governance && <OwnerActions stats={stats} governance={governance} address={address} refresh={refresh} askLogin={() => setLogin(true)} />}

      {owed.buyers.length > 0 && (
        <Tile className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Change held for buyers</CardTitle>
            <CardDescription>Leftovers a buyer’s wallet couldn’t receive when their code was redeemed. Only that buyer can claim them.</CardDescription>
          </CardHeader>
          <CardContent>
            <Rows rows={owed.buyers.map((b) => [<Who key={b.address} address={b.address} />, usd(b.amount)] as [ReactNode, string])} />
          </CardContent>
        </Tile>
      )}

      <Dialog open={login} onOpenChange={setLogin}>
        <DialogContent className="gap-0 p-7">
          <DialogTitle className="t-display text-[24px] leading-[28px]">Log in.</DialogTitle>
          <DialogDescription className="mt-2 text-[15px] leading-[22px] text-body">Pick the wallet that will send the transaction.</DialogDescription>
          <WalletChoices className="mt-5" onError={(m) => toast.error(m)} />
        </DialogContent>
      </Dialog>
      {relayer.address && connected && (
        <TopUp open={topUp} close={() => setTopUp(false)} relayer={relayer.address as Address} balance={balance} from={connected} done={refresh} />
      )}
    </div>
  )
}

const fmtGwei = (wei: bigint) => {
  const g = Number(formatGwei(wei))
  return g >= 10 ? g.toFixed(0) : g >= 1 ? g.toFixed(1) : g === 0 ? '0' : String(Number(g.toPrecision(2)))
}

type Governance = NonNullable<Stats['governance']>

const SCHEME_STATUS = { listed: 'On sale', delisted: 'Redeem only', frozen: 'Frozen' } as const

/**
 * Who controls the vault. A proposed renewer or signature scheme can be activated by anyone once
 * its delay is over, so one the owner didn't expect must be stopped before then: this is where it
 * shows.
 */
function Control({ governance, asOf, address }: { governance: Governance; asOf: number; address: (a: string) => ReactNode }) {
  const { owner, pendingOwner, renewers, proposals, verifiers, verifierProposals } = governance
  const stateOf = (p: { activatesAt: number; closesAt: number }) => (asOf < p.activatesAt ? 'waiting' : asOf <= p.closesAt ? 'ready' : 'lapsed')
  const live = [...proposals, ...verifierProposals].filter((p) => stateOf(p) !== 'lapsed')
  const label = (a: { address: string; name: string | null }) => (
    <span className="inline-flex items-baseline gap-2">
      {a.name && <span className="text-foreground">{a.name}</span>}
      {/* The vault's own ECDSA check has no contract of its own: its name says what it is. */}
      {!/^0x0+$/.test(a.address) && address(a.address)}
    </span>
  )
  const pending = [
    ...proposals.map((p) => ({ ...p, key: `renewer ${p.address}`, what: 'This renewer', then: '', stop: 'cancel it with cancelRenewer', clear: 'cancelRenewer' })),
    ...verifierProposals.map((p) => ({
      ...p,
      key: `scheme ${p.address}`,
      what: 'This signature scheme',
      then: p.does === 'list' ? ' That puts it on sale.' : ' That lets its codes be redeemed again, without putting it back on sale.',
      stop: 'stop it with freezeVerifier',
      clear: 'cancelVerifier',
    })),
  ]
  return (
    <Tile>
      <CardHeader>
        <CardTitle>Owner, renewers and schemes</CardTitle>
        <CardDescription>The vault only pays the renewers and only sells the signature schemes listed here. A new one waits 2 days after it is proposed.</CardDescription>
        <CardAction>
          <StatusPill color={live.length || pendingOwner ? 'var(--red)' : 'var(--green)'}>
            {live.length ? `${plural(live.length, 'proposal')} pending` : pendingOwner ? 'Handover pending' : 'No changes pending'}
          </StatusPill>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-5">
        <Rows
          rows={[
            ['Owner', address(owner)],
            ...(pendingOwner ? ([['Handing over to', address(pendingOwner)]] as [string, ReactNode][]) : []),
            ...renewers.map((r, i) => [i === 0 ? 'Renewers' : '', label(r)] as [string, ReactNode]),
            ...(renewers.length === 0 ? ([['Renewers', 'None']] as [string, ReactNode][]) : []),
            ...verifiers.map(
              (v, i) =>
                [
                  i === 0 ? 'Signature schemes' : '',
                  <span key={v.address} className="inline-flex items-baseline gap-2">
                    {label(v)}
                    <span className={`whitespace-nowrap ${v.status === 'listed' ? 'text-caption' : 'text-red'}`}>{SCHEME_STATUS[v.status]}</span>
                  </span>,
                ] as [string, ReactNode],
            ),
          ]}
        />
        {pending.length > 0 && (
          <div className="grid gap-3">
            {pending.map((p) => {
              const s = stateOf(p)
              return (
                <div key={p.key} className="rounded-lg bg-background p-3 text-[13px] leading-[19px]">
                  <div className="flex items-center justify-between gap-2">
                    {label(p)}
                    <StatusPill color={s === 'lapsed' ? 'var(--caption)' : 'var(--red)'}>{s === 'waiting' ? 'Proposed' : s === 'ready' ? 'Can be activated' : 'Lapsed'}</StatusPill>
                  </div>
                  <p className="mt-1.5 text-caption">
                    {s === 'waiting'
                      ? `${p.what} can be activated by anyone from ${fmtWhen(p.activatesAt)} until ${fmtWhen(p.closesAt)}.${p.then} If you didn’t propose it, ${p.stop} before then.`
                      : s === 'ready'
                        ? `${p.what} can be activated by anyone until ${fmtWhen(p.closesAt)}.${p.then} If you didn’t propose it, ${p.stop} now.`
                        : `Its window closed on ${fmtWhen(p.closesAt)}, so it can no longer be activated. The owner can clear it with ${p.clear}.`}
                  </p>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Tile>
  )
}

/** Something the owner is about to send: a set call, or one that first needs an amount or an address. */
type Ask =
  | { kind: 'owner'; title: string; text: string; call: OwnerCall }
  | { kind: 'open'; title: string; text: string; call: OpenCall }
  | { kind: 'limit' }
  | { kind: 'propose'; what: 'renewer' | 'scheme' }

const TWO_DAYS = 'Starts the 2-day wait. After it, anyone can activate it'

/**
 * What the vault's owner can change, as buttons. The owner's own wallet sends them directly; a
 * signer of the Safe that owns the vault sends them through the Safe, when one signature is enough.
 * Every one is checked against the vault before the wallet is asked, and the vault has the last word.
 */
function OwnerActions({
  stats,
  governance,
  address,
  refresh,
  askLogin,
}: {
  stats: Stats
  governance: Governance
  address: (a: string) => ReactNode
  refresh: () => Promise<void>
  askLogin: () => void
}) {
  const { connected } = useWallet()
  const [ask, setAsk] = useState<Ask | null>(null)
  const route = ownerRoute(governance, connected?.address)
  const can = route === 'direct' || route === 'safe'
  const { state, asOf } = stats
  const builtIn = (a: string) => /^0x0+$/.test(a)
  const pendingScheme = new Set(governance.verifierProposals.map((p) => p.address.toLowerCase()))
  const label = (a: { address: string; name: string | null }) => (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      {a.name && <span className="text-foreground">{a.name}</span>}
      {!builtIn(a.address) && address(a.address)}
    </span>
  )
  const owner = (text: string, title: string, body: string, call: OwnerCall): Act => ({ text, ask: { kind: 'owner', title, text: body, call } })
  const freeze = (a: string): Act =>
    owner('Freeze', 'Freeze this scheme.', 'No new codes can be bought with it, and its codes can’t be redeemed until it is unfrozen. Buyers can still cancel them. Any proposal for it is withdrawn.', {
      functionName: 'freezeVerifier',
      args: [getAddress(a)],
    })

  type Act = { text: string; ask: Ask; anyone?: boolean }
  const lines: { key: string; what: ReactNode; status: ReactNode; acts: Act[] }[] = [
    {
      key: 'sales',
      what: 'New purchases',
      status: state.paused ? 'Paused' : 'Open',
      acts: [
        state.paused
          ? owner('Reopen', 'Reopen the vault.', 'Claim codes can be bought again.', { functionName: 'unpause', args: [] })
          : owner('Pause', 'Pause the vault.', 'No new claim codes can be bought. Codes already bought can still be redeemed or cancelled.', { functionName: 'pause', args: [] }),
      ],
    },
    { key: 'limit', what: 'Largest code', status: usd(state.maxCodeAmount), acts: [{ text: 'Change', ask: { kind: 'limit' } }] },
    ...governance.renewers.map((r) => ({
      key: `renewer ${r.address}`,
      what: label(r),
      status: 'Renewer',
      acts: [
        owner('Remove', 'Remove this renewer.', 'The vault stops paying this contract at once. Adding it back takes a new proposal and the 2-day wait.', {
          functionName: 'removeRenewer',
          args: [getAddress(r.address)],
        }),
      ],
    })),
    ...governance.verifiers.map((v) => ({
      key: `scheme ${v.address}`,
      what: label(v),
      status: `Scheme · ${SCHEME_STATUS[v.status]}`,
      acts: [
        ...(v.status === 'listed'
          ? [
              owner('Take off sale', 'Take this scheme off sale.', 'No new codes can be bought with it. Codes already bought with it still redeem. Putting it back takes a new proposal and the 2-day wait.', {
                functionName: 'removeVerifier',
                args: [getAddress(v.address)],
              }),
            ]
          : []),
        ...(v.status === 'delisted' && !pendingScheme.has(v.address.toLowerCase())
          ? [owner('Put on sale', 'Propose putting this scheme on sale.', `${TWO_DAYS} and it goes on sale.`, { functionName: 'proposeVerifier', args: [getAddress(v.address)] })]
          : []),
        ...(v.status === 'frozen' && !pendingScheme.has(v.address.toLowerCase())
          ? [
              owner('Propose unfreeze', 'Propose unfreezing this scheme.', `${TWO_DAYS} and its codes can be redeemed again. It stays off sale.`, {
                functionName: 'proposeVerifier',
                args: [getAddress(v.address)],
              }),
            ]
          : []),
        ...(v.status !== 'frozen' && !builtIn(v.address) ? [freeze(v.address)] : []),
      ],
    })),
    ...governance.proposals.map((p) => {
      const ready = asOf >= p.activatesAt && asOf <= p.closesAt
      return {
        key: `proposed renewer ${p.address}`,
        what: label(p),
        status: `Renewer · ${asOf < p.activatesAt ? `proposed, from ${fmtWhen(p.activatesAt)}` : ready ? `can be activated until ${fmtWhen(p.closesAt)}` : 'proposal lapsed'}`,
        acts: [
          ...(ready
            ? [
                {
                  text: 'Activate',
                  anyone: true,
                  ask: { kind: 'open', title: 'Activate this renewer.', text: 'The vault starts paying this contract for renewals.', call: { functionName: 'activateRenewer', args: [getAddress(p.address)] } },
                } satisfies Act,
              ]
            : []),
          owner('Cancel', 'Cancel this proposal.', 'The proposal is withdrawn and can never be activated.', { functionName: 'cancelRenewer', args: [getAddress(p.address)] }),
        ],
      }
    }),
    ...governance.verifierProposals.map((p) => {
      const ready = asOf >= p.activatesAt && asOf <= p.closesAt
      return {
        key: `proposed scheme ${p.address}`,
        what: label(p),
        status: `Scheme · ${asOf < p.activatesAt ? `proposed, from ${fmtWhen(p.activatesAt)}` : ready ? `can be activated until ${fmtWhen(p.closesAt)}` : 'proposal lapsed'}`,
        acts: [
          ...(ready
            ? [
                {
                  text: 'Activate',
                  anyone: true,
                  ask: {
                    kind: 'open',
                    title: 'Activate this scheme.',
                    text: p.does === 'list' ? 'It goes on sale.' : 'Its codes can be redeemed again. It stays off sale.',
                    call: { functionName: 'activateVerifier', args: [getAddress(p.address)] },
                  },
                } satisfies Act,
              ]
            : []),
          owner('Cancel', 'Cancel this proposal.', 'The proposal is withdrawn and can never be activated.', { functionName: 'cancelVerifier', args: [getAddress(p.address)] }),
          ...(builtIn(p.address) ? [] : [freeze(p.address)]),
        ],
      }
    }),
  ]

  const who = !connected
    ? 'Log in with the owner’s wallet, or a signer of the Safe that owns the vault.'
    : route === 'direct'
      ? 'You’re connected as the vault’s owner.'
      : route === 'safe'
        ? 'You sign for the Safe that owns the vault. Each change is one transaction from your wallet, through the Safe.'
        : route === 'more'
          ? `The Safe that owns the vault needs ${governance.safe?.threshold} signatures. Start these changes in the Safe app.`
          : 'The connected wallet isn’t the vault’s owner or a signer of its Safe.'

  const act = (a: Act) => (connected ? setAsk(a.ask) : askLogin())
  return (
    <Tile className="lg:col-span-2">
      <CardHeader>
        <CardTitle>Owner actions</CardTitle>
        <CardDescription>{who}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="divide-y divide-rule text-[14px]">
          {lines.map((line) => (
            <div key={line.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 first:pt-0 last:pb-0">
              <div className="min-w-0">
                <div className="font-medium text-foreground">{line.what}</div>
                <div className="text-[13px] text-caption">{line.status}</div>
              </div>
              <div className="flex flex-wrap gap-2">
                {line.acts.map((a) => (
                  <Button key={a.text} variant="soft" size="sm" disabled={!!connected && !a.anyone && !can} onClick={() => act(a)}>
                    {a.text}
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="soft" size="sm" disabled={!!connected && !can} onClick={() => act({ text: '', ask: { kind: 'propose', what: 'renewer' } })}>
            Propose a renewer
          </Button>
          <Button variant="soft" size="sm" disabled={!!connected && !can} onClick={() => act({ text: '', ask: { kind: 'propose', what: 'scheme' } })}>
            Propose a scheme
          </Button>
        </div>
      </CardContent>
      {connected && ask && <OwnerDialog ask={ask} close={() => setAsk(null)} from={connected} governance={governance} largest={state.maxCodeAmount} done={refresh} />}
    </Tile>
  )
}

/** Confirm one change, with exactly what will be sent, then send it. */
function OwnerDialog({ ask, close, from, governance, largest, done }: { ask: Ask; close: () => void; from: Connected; governance: Governance; largest: number; done: () => Promise<void> }) {
  const [value, setValue] = useState(ask.kind === 'limit' ? String(largest / 1e6) : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const route = ownerRoute(governance, from.address)

  // The call to send, once any amount or address typed for it can be used.
  let call: OwnerCall | OpenCall | null = null
  let title: string
  let text: string
  if (ask.kind === 'limit') {
    title = 'Change the largest code.'
    text = 'The most one claim code can be worth, from 1 USDC. Codes already bought are not affected.'
    try {
      const amount = /^\d+\.?\d{0,6}$/.test(value) ? parseUnits(value, 6) : 0n
      if (amount >= 1_000000n && amount <= 2n ** 48n - 1n) call = { functionName: 'setMaxCodeAmount', args: [amount] }
    } catch {
      // Not a number yet.
    }
  } else if (ask.kind === 'propose') {
    title = ask.what === 'renewer' ? 'Propose a renewer.' : 'Propose a signature scheme.'
    text =
      ask.what === 'renewer'
        ? `${TWO_DAYS} and the vault pays it for renewals. It must be a contract.`
        : `${TWO_DAYS} and codes can be bought with it. It must be a verifier contract that cannot change.`
    if (isAddress(value)) call = { functionName: ask.what === 'renewer' ? 'proposeRenewer' : 'proposeVerifier', args: [getAddress(value)] }
  } else {
    ;({ title, text, call } = ask)
  }
  const open = ask.kind === 'open'
  const typed = ask.kind === 'limit' || ask.kind === 'propose'

  const send = async () => {
    if (!call) return
    setError(null)
    setBusy(true)
    try {
      if (open) await sendOpen(from.client, from.address, call as OpenCall)
      else await sendAsOwner(from.client, from.address, getAddress(governance.owner), call as OwnerCall)
      toast.success('Done.')
      close()
      await done()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const shown = (a: unknown) => (typeof a === 'bigint' ? usd(Number(a)) : truncAddress(String(a)))
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && close()}>
      <DialogContent className="gap-0 p-7">
        <DialogTitle className="t-display text-[24px] leading-[28px]">{title}</DialogTitle>
        <DialogDescription className="mt-2 text-[15px] leading-[22px] text-body">{text}</DialogDescription>
        {typed && (
          <>
            <label htmlFor="owner-value" className="mt-5 text-[14px] font-medium text-heading">
              {ask.kind === 'limit' ? 'Largest code, in USDC' : 'Contract address'}
            </label>
            <Input
              id="owner-value"
              inputMode={ask.kind === 'limit' ? 'decimal' : 'text'}
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(e) => setValue(e.target.value.replace(',', '.').trim())}
              placeholder={ask.kind === 'limit' ? '500' : '0x…'}
              className="mt-1.5 h-10 bg-background text-[15px]"
            />
          </>
        )}
        <div className="panel mt-5 p-4">
          <Rows
            rows={[
              ['Vault call', <span className="t-code text-[13px]">{call ? `${call.functionName}(${call.args.map(shown).join(', ')})` : '–'}</span>],
              ['From', <span className="t-code text-[13px]" title={from.address}>{truncAddress(from.address)}</span>],
              ...(open || route === 'direct'
                ? []
                : ([['Through the Safe', <span className="t-code text-[13px]" title={governance.owner}>{truncAddress(governance.owner)}</span>]] as [ReactNode, ReactNode][])),
            ]}
          />
        </div>
        {error && <p className="mt-2 text-[13px] text-red">{error}</p>}
        <div className="mt-5 grid grid-cols-2 gap-2">
          <Button variant="soft" size="md" disabled={busy} onClick={close}>
            Not now
          </Button>
          <Button size="md" disabled={busy || !call} onClick={() => void send()}>
            {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
            Send
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const TOP_UPS = ['0.02', '0.05', '0.1']

/** Send ETH from the connected wallet to the relayer. */
function TopUp({ open, close, relayer, balance, from, done }: { open: boolean; close: () => void; relayer: Address; balance: bigint; from: Connected; done: () => Promise<void> }) {
  const [amount, setAmount] = useState('0.05')
  const [mine, setMine] = useState<bigint | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    let live = true
    void publicClient.getBalance({ address: from.address }).then((b) => live && setMine(b), () => {})
    return () => {
      live = false
    }
  }, [open, from.address])

  let wei = 0n
  try {
    wei = /^\d*\.?\d*$/.test(amount) && amount !== '' && amount !== '.' ? parseEther(amount) : 0n
  } catch {
    // Not a number yet.
  }
  const short = mine !== null && wei > mine

  const send = async () => {
    setError(null)
    setBusy(true)
    try {
      await topUpRelayer(from.client, from.address, relayer, wei)
      toast.success(`${fmtEth(wei)} sent to the relayer.`)
      close()
      await done()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && close()}>
      <DialogContent className="gap-0 p-7">
        <DialogTitle className="t-display text-[24px] leading-[28px]">Top up the relayer.</DialogTitle>
        <DialogDescription className="mt-2 text-[15px] leading-[22px] text-body">Send ETH from your wallet. The relayer spends it on network fees.</DialogDescription>
        <div className="panel mt-5 p-4">
          <Rows
            rows={[
              ['To', <span className="t-code text-[13px]" title={relayer}>{truncAddress(relayer)}</span>],
              ['It has', fmtEth(balance)],
              ['From', <span className="t-code text-[13px]" title={from.address}>{truncAddress(from.address)}</span>],
              ['Your wallet has', mine === null ? '…' : fmtEth(mine)],
            ]}
          />
        </div>
        <label htmlFor="top-up-amount" className="mt-5 text-[14px] font-medium text-heading">
          Amount
        </label>
        <div className="mt-1.5 flex items-center gap-2">
          <div className="relative flex-1">
            <Input id="top-up-amount" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value.replace(',', '.').trim())} aria-invalid={short} className="h-10 bg-background pr-12 text-[15px] md:text-[15px]" />
            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[13px] text-caption">ETH</span>
          </div>
          {TOP_UPS.map((v) => (
            <Button key={v} variant="soft" size="md" className="px-3" onClick={() => setAmount(v)}>
              {v}
            </Button>
          ))}
        </div>
        {(short || error) && <p className="mt-2 text-[13px] text-red">{short ? 'Your wallet doesn’t have that much.' : error}</p>}
        <div className="mt-5 grid grid-cols-2 gap-2">
          <Button variant="soft" size="md" disabled={busy} onClick={close}>
            Not now
          </Button>
          <Button size="md" disabled={busy || wei === 0n || short} onClick={() => void send()}>
            {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
            {wei > 0n ? `Send ${amount} ETH` : 'Send'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
