'use client';

import { usePathname, useRouter } from 'next/navigation';
import React, { useTransition } from 'react';
import { FiGrid, FiLoader, FiLogOut, FiRefreshCw, FiSearch } from 'react-icons/fi';

export interface DashboardChromeNavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
  badge?: string;
  active?: boolean;
  compact?: boolean;
  onClick?: () => void;
  disabled?: boolean;
}

export interface DashboardChromeMetric {
  label: string;
  value: string;
  icon: React.ReactNode;
}

interface DashboardChromeProps {
  children: React.ReactNode;
  sidebarHeader: {
    title: string;
    subtitle: string;
  };
  navItems: DashboardChromeNavItem[];
  quickAction?: DashboardChromeNavItem;
  sectionHeader?: {
    label: string;
    title: string;
    subtitle: string;
  };
  metrics?: DashboardChromeMetric[];
  error?: string | null;
  topbarTitle?: string;
  topbarBrandLabel?: string;
  searchPlaceholder?: string;
  refreshing?: boolean;
  onRefresh?: () => void;
  onSignOut?: () => void;
}

export function DashboardChrome({
  children,
  sidebarHeader,
  navItems,
  quickAction,
  sectionHeader,
  metrics,
  error,
  topbarTitle = 'Dashboard',
  topbarBrandLabel = 'Landgen',
  searchPlaceholder = 'Search sites and assets',
  refreshing = false,
  onRefresh,
  onSignOut,
}: DashboardChromeProps) {
  return (
    <main className="-mx-4 -my-8 flex min-h-[calc(100vh+4rem)] w-[calc(100%+2rem)] flex-col self-stretch bg-slate-100">
      <section className="flex h-screen flex-col overflow-hidden bg-slate-100">
        <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="inline-flex h-10 w-10 items-center justify-center bg-slate-900 text-white">
              <FiGrid className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">{topbarBrandLabel}</p>
              <h1 className="text-base font-semibold text-slate-950">{topbarTitle}</h1>
            </div>
          </div>

          <div className="flex min-w-[16rem] flex-1 items-center justify-end gap-3 lg:max-w-xl">
            <div className="hidden flex-1 items-center gap-2 border border-slate-200 bg-slate-50 px-3 py-2 md:flex">
              <FiSearch className="h-4 w-4 text-slate-400" />
              <span className="text-sm text-slate-400">{searchPlaceholder}</span>
            </div>
            {onRefresh ? (
              <button
                type="button"
                onClick={onRefresh}
                className="inline-flex items-center gap-2 border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:border-slate-400 disabled:opacity-60"
                disabled={refreshing}
              >
                {refreshing ? <FiLoader className="h-4 w-4 animate-spin" /> : <FiRefreshCw className="h-4 w-4" />}
                {refreshing ? 'Refreshing...' : 'Refresh'}
              </button>
            ) : null}
            {onSignOut ? (
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex items-center gap-2 border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:border-slate-400"
              >
                <FiLogOut className="h-4 w-4" />
                Sign out
              </button>
            ) : null}
          </div>
        </div>

        <div className="grid min-h-0 flex-1 overflow-hidden lg:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="hidden border-r border-slate-200 bg-white lg:block lg:h-full lg:overflow-y-auto">
            <div className="sticky top-0 p-5">
              <div>
                <p className="text-sm font-semibold text-slate-950">{sidebarHeader.title}</p>
                <p className="mt-1 text-xs text-slate-500">{sidebarHeader.subtitle}</p>
              </div>

              <nav className="mt-6 space-y-2">
                {navItems.map((item) => (
                  <SidebarLink key={`${item.href}:${item.label}`} {...item} />
                ))}
              </nav>

              {quickAction ? (
                <div className="mt-8 border border-slate-200 bg-slate-50 p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">Quick action</p>
                  <SidebarLink {...quickAction} compact />
                </div>
              ) : null}
            </div>
          </aside>

          <div className="min-h-0 overflow-y-auto p-6">
            <div className="space-y-4">
              {sectionHeader ? (
                <section className="border border-slate-200 bg-white p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">{sectionHeader.label}</p>
                      <h2 className="mt-2 text-2xl font-semibold tracking-tight text-slate-950">{sectionHeader.title}</h2>
                      <p className="mt-1 text-sm text-slate-500">{sectionHeader.subtitle}</p>
                    </div>
                    {metrics?.length ? (
                      <div className="flex gap-3">
                        {metrics.map((metric) => (
                          <MetricTile key={metric.label} label={metric.label} value={metric.value} icon={metric.icon} />
                        ))}
                      </div>
                    ) : null}
                  </div>
                  {error ? <p className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p> : null}
                </section>
              ) : error ? (
                <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>
              ) : null}

              {children}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}

function SidebarLink({ href, label, icon, badge, active = false, compact = false, onClick, disabled = false }: DashboardChromeNavItem) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();

  const navigating = !disabled && isPending && pathname !== href;
  const className = compact
    ? 'mt-3 flex w-full items-center justify-between bg-slate-900 px-4 py-2.5 text-sm font-medium text-white'
    : active
      ? 'flex w-full items-center justify-between border-l-2 border-slate-900 bg-slate-100 px-3 py-2.5 text-sm font-medium text-slate-950'
      : 'flex w-full items-center justify-between px-3 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50';

  return (
    <button
      type="button"
      onClick={() => {
        if (disabled) {
          return;
        }

        if (onClick) {
          onClick();
          return;
        }

        if (pathname === href) {
          return;
        }

        startTransition(() => router.push(href));
      }}
      className={className}
      disabled={disabled || navigating}
    >
      <span className="flex items-center gap-3">
        {navigating ? <FiLoader className="h-4 w-4 animate-spin" /> : icon}
        {label}
      </span>
      {badge ? (
        <span className={active ? 'border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700' : compact ? 'border border-white/20 bg-white/10 px-2 py-0.5 text-[11px] text-white' : 'border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-500'}>
          {badge}
        </span>
      ) : null}
    </button>
  );
}

function MetricTile({ label, value, icon }: DashboardChromeMetric) {
  return (
    <article className="flex min-w-[7rem] items-center justify-between border border-slate-200 bg-slate-50 px-4 py-3">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">{label}</p>
        <p className="mt-1 text-2xl font-semibold text-slate-950">{value}</p>
      </div>
      <div className="inline-flex h-9 w-9 items-center justify-center border border-slate-200 bg-white text-slate-700">{icon}</div>
    </article>
  );
}