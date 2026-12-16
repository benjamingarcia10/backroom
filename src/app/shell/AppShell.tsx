import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import { Link, NavLink, Outlet, useLocation, useMatches } from 'react-router'
import { ROLE_LABELS } from '../../shared/domain.ts'
import { cx } from '../lib/cx.ts'
import { AccountSheet } from './AccountSheet.tsx'
import { DeviceBar } from './DeviceBar.tsx'
import { isCurrent, MORE_PATH, type NavEntry } from './nav.ts'
import { useShell, useShellBadges, type Shell } from './useShell.ts'
import styles from './AppShell.module.css'

export function AppShell() {
  const shell = useShell()
  const badges = useShellBadges(shell.entries)
  const { pathname } = useLocation()
  const [accountOpen, setAccountOpen] = useState(false)
  usePageTitle(shell)
  useFocusOnPageChange(pathname)
  const initial = Array.from(shell.viewer.displayName.trim())[0]?.toUpperCase() ?? '?'

  return (
    <div className={styles.shell}>
      <a className={styles.skip} href="#main">
        Skip to content
      </a>

      <aside className={styles.sidebar}>
        <BusinessName shell={shell} className={styles.brand} />
        <nav aria-label="Sections">
          <ul className={styles.sideList}>
            {shell.entries.map((entry) => (
              <li key={entry.id}>
                <NavLink to={entry.path} end={entry.path === '/'} viewTransition className={styles.sideLink}>
                  <entry.icon aria-hidden="true" />
                  <span className={styles.sideLabel}>{entry.label}</span>
                  <Count entry={entry} count={badges.get(entry.id)} className={styles.sideCount} />
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <button type="button" className={styles.account} data-testid="account-button" onClick={() => setAccountOpen(true)} aria-haspopup="dialog">
          <span className={styles.avatar} aria-hidden="true">
            {initial}
          </span>
          <span className={styles.accountText}>
            <span className={styles.accountName}>{shell.viewer.displayName}</span>
            <span className={styles.accountRole}>{shell.device ? shell.device.locationName : ROLE_LABELS[shell.viewer.role]}</span>
          </span>
        </button>
      </aside>

      <header className={styles.topbar}>
        <BusinessName shell={shell} className={styles.topbarBrand} />
        <button
          type="button"
          className={styles.avatarButton}
          data-testid="account-button"
          onClick={() => setAccountOpen(true)}
          aria-haspopup="dialog"
          aria-label={`Account: ${shell.viewer.displayName}`}
        >
          <span className={styles.avatar} aria-hidden="true">
            {initial}
          </span>
        </button>
      </header>

      <main id="main" className={styles.main} tabIndex={-1}>
        <div className={styles.content}>
          {shell.device && <DeviceBar device={shell.device} />}
          <Outlet />
        </div>
      </main>

      <nav className={styles.tabbar} aria-label="Sections">
        <ul className={styles.tabList}>
          {shell.phone.tabs.map((entry) => (
            <li key={entry.id}>
              <Tab
                to={entry.path}
                label={entry.label}
                icon={entry.icon}
                current={isCurrent(entry, pathname)}
                badge={<Count entry={entry} count={badges.get(entry.id)} className={styles.tabCount} />}
              />
            </li>
          ))}
          {shell.phone.overflow.length > 0 && (
            <li>
              <Tab
                to={MORE_PATH}
                label="More"
                icon={Ellipsis}
                current={pathname === MORE_PATH || shell.phone.overflow.some((entry) => isCurrent(entry, pathname))}
                badge={<OverflowDot entries={shell.phone.overflow} badges={badges} />}
              />
            </li>
          )}
        </ul>
      </nav>

      <AccountSheet open={accountOpen} onClose={() => setAccountOpen(false)} viewer={shell.viewer} device={shell.device} />
    </div>
  )
}

interface TabProps {
  to: string
  label: string
  icon: NavEntry['icon']
  current: boolean
  badge?: ReactNode
}

function Tab({ to, label, icon: Icon, current, badge }: TabProps) {
  return (
    <Link
      to={to}
      viewTransition
      className={cx(styles.tab, current && styles.tabCurrent)}
      aria-current={current ? 'page' : undefined}
    >
      <Icon aria-hidden="true" />
      <span className={styles.tabLabel}>{label}</span>
      {badge}
    </Link>
  )
}

/** The count beside a navigation entry. The number is for the eye; a screen reader hears the entry's own words. */
export function Count({ entry, count, className }: { entry: NavEntry; count: number | undefined; className?: string }) {
  if (!count || !entry.badge) return null
  return (
    <>
      <span className={className} aria-hidden="true" data-testid={`nav-count-${entry.id}`}>
        {count > 99 ? '99+' : count}
      </span>
      <span className="visually-hidden">, {entry.badge.describe(count)}</span>
    </>
  )
}

/** More hides its sections, so it shows a dot when any of them has something new. */
function OverflowDot({ entries, badges }: { entries: NavEntry[]; badges: Map<string, number> }) {
  const waiting = entries.filter((entry) => badges.has(entry.id))
  if (waiting.length === 0) return null
  return (
    <>
      <span className={styles.tabDot} aria-hidden="true" data-testid="nav-count-more" />
      <span className="visually-hidden">, new in {waiting.map((entry) => entry.label).join(' and ')}</span>
    </>
  )
}

function BusinessName({ shell, className }: { shell: Shell; className?: string }) {
  const name = shell.business.name
  return (
    <div className={className}>
      <span className={styles.monogram} aria-hidden="true">
        {Array.from(name.trim())[0]?.toUpperCase()}
      </span>
      <span className={styles.businessName} data-testid="business-name">
        {name}
      </span>
    </div>
  )
}

interface TitleHandle {
  title: string
}

function hasTitle(handle: unknown): handle is TitleHandle {
  return typeof handle === 'object' && handle !== null && 'title' in handle && typeof handle.title === 'string'
}

function usePageTitle(shell: Shell) {
  const matches = useMatches()
  const page = matches.map((match) => match.handle).findLast(hasTitle)?.title
  const owner = shell.business.name
  useEffect(() => {
    document.title = page ? `${page} · ${owner}` : owner
  }, [page, owner])
}

/**
 * A page change in a single-page app moves nothing for a screen reader, so
 * focus goes to the new page's heading. The first load keeps the browser's
 * own starting point.
 */
function useFocusOnPageChange(pathname: string) {
  const previous = useRef(pathname)
  useEffect(() => {
    if (previous.current === pathname) return
    previous.current = pathname
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>('[data-page-title]') ?? document.getElementById('main')
      target?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    })
    return () => cancelAnimationFrame(frame)
  }, [pathname])
}
