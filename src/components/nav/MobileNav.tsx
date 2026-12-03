"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useNewStrategy } from "@/components/new-strategy/NewStrategyProvider";
import { OPEN_AI_EVENT } from "@/lib/useIsMobile";
import { BrandMark } from "./GlobalNav";

/** /strategies/<id>: the workspace draws its own header on phones. */
export const isWorkspacePath = (p: string) => /^\/strategies\/[^/]+/.test(p);

function active(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(href + "/");
}

const TITLES: Array<[string, string]> = [
  ["/strategies", "Strategies"],
  ["/markets", "Markets"],
  ["/more", "More"],
  ["/", "Portfolio"],
];

/** Phone top bar: brand, the section's name, and New strategy. */
export function MobileHeader() {
  const pathname = usePathname();
  const tr = useUITranslation();
  const { openNewStrategy } = useNewStrategy();
  if (isWorkspacePath(pathname)) return null;
  const title = TITLES.find(([href]) => active(pathname, href))?.[1] ?? "QuantBlocks";
  return (
    <header className="sticky top-0 z-30 flex h-[52px] shrink-0 items-center gap-2.5 bg-surface px-4 pt-[env(safe-area-inset-top)] md:hidden">
      <Link href="/" aria-label="QuantBlocks" className="flex">
        <BrandMark />
      </Link>
      <h1 className="flex-1 text-[19px] font-medium tracking-[-0.01em]">{tr(title)}</h1>
      <button
        type="button"
        onClick={() => openNewStrategy()}
        aria-label={tr("New strategy")}
        className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-line text-ink-1"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
      </button>
    </header>
  );
}

const TABS = [
  { href: "/", label: "Portfolio", icon: <path d="M3 16V9M8 16V4M13 16v-5M17 16V7" /> },
  {
    href: "/strategies",
    label: "Strategies",
    icon: (
      <>
        <rect x="3" y="3" width="6" height="6" rx="1.5" />
        <rect x="11" y="3" width="6" height="6" rx="1.5" />
        <rect x="3" y="11" width="6" height="6" rx="1.5" />
        <rect x="11" y="11" width="6" height="6" rx="1.5" />
      </>
    ),
  },
  null,
  { href: "/markets", label: "Markets", icon: <path d="M3 14l4-5 3 3 6-7" /> },
  {
    href: "/more",
    label: "More",
    icon: (
      <>
        <circle cx="4.5" cy="10" r="1" />
        <circle cx="10" cy="10" r="1" />
        <circle cx="15.5" cy="10" r="1" />
      </>
    ),
  },
] as const;

/**
 * Phone tab bar. The raised ✦ in the middle is the AI builder: on a strategy
 * it opens that strategy's AI chat, anywhere else it starts a new strategy
 * from a prompt.
 */
export function MobileTabBar() {
  const pathname = usePathname();
  const tr = useUITranslation();
  const { openNewStrategy } = useNewStrategy();
  const onAi = () => {
    if (isWorkspacePath(pathname)) window.dispatchEvent(new Event(OPEN_AI_EVENT));
    else openNewStrategy();
  };
  return (
    <nav aria-label={tr("Main")} className="qb-tabbar md:hidden">
      {TABS.map((t) =>
        t === null ? (
          <button key="ai" type="button" onClick={onAi} aria-label={tr(isWorkspacePath(pathname) ? "Ask AI about this strategy" : "Create a strategy with AI")}>
            <span className="qb-ai-fab" aria-hidden="true">✦</span>
          </button>
        ) : (
          <Link key={t.href} href={t.href} aria-current={active(pathname, t.href) ? "page" : undefined}>
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">{t.icon}</svg>
            {tr(t.label)}
          </Link>
        ),
      )}
    </nav>
  );
}
