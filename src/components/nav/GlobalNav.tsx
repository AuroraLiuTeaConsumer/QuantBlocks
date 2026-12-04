"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { Lang } from "@/lib/i18n/dictionaries";
import { useNewStrategy } from "@/components/new-strategy/NewStrategyProvider";
import { AccountsMenu } from "./AccountsMenu";

const DESTINATIONS = [
  { href: "/", label: "Portfolio" },
  { href: "/strategies", label: "Strategies" },
  { href: "/markets", label: "Markets" },
] as const;

const LANGS: Array<{ id: Lang; label: string }> = [
  { id: "en", label: "English" },
  { id: "fr", label: "Français" },
  { id: "zh", label: "中文" },
];

type SearchHit = { id: string; name: string; kind: "strategy" | "market"; meta: string };

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(href + "/");
}

export function BrandMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="12" width="5" height="10" rx="1.5" fill="#04060c" />
      <rect x="9.5" y="4" width="5" height="18" rx="1.5" fill="#04060c" />
      <rect x="17" y="8" width="5" height="14" rx="1.5" fill="#50d2c1" />
    </svg>
  );
}

function GlobalSearch() {
  const tr = useUITranslation();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [strategies, setStrategies] = useState<SearchHit[] | null>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open || strategies) return;
    fetch("/api/strategies")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: Array<{ id: string; name: string; instrument: string; timeframe: string }>) =>
        setStrategies(
          (Array.isArray(rows) ? rows : []).map((s) => ({
            id: s.id,
            name: s.name,
            kind: "strategy" as const,
            meta: `${s.instrument} · ${s.timeframe}`,
          })),
        ),
      )
      .catch(() => setStrategies([]));
  }, [open, strategies]);

  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return (strategies ?? []).slice(0, 6);
    const found = (strategies ?? []).filter((s) => s.name.toLowerCase().includes(q)).slice(0, 6);
    return [
      ...found,
      { id: q.toUpperCase(), name: query.trim().toUpperCase(), kind: "market" as const, meta: tr("Search markets") },
    ];
  }, [query, strategies, tr]);

  const go = (hit: SearchHit) => {
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
    if (hit.kind === "strategy") router.push(`/strategies/${hit.id}`);
    else router.push(`/markets?q=${encodeURIComponent(hit.id)}`);
  };

  return (
    <div className="relative">
      <label className="flex h-[34px] w-[260px] items-center gap-2 rounded-lg border border-line-strong px-2.5 text-ink-3">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="7" cy="7" r="5" />
          <path d="M11 11l3.5 3.5" />
        </svg>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter" && hits[active]) {
              go(hits[active]);
            } else if (e.key === "Escape") {
              inputRef.current?.blur();
            }
          }}
          aria-label={tr("Search symbols and strategies")}
          placeholder={tr("Search")}
          className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink-1 outline-none placeholder:text-ink-3"
        />
        <span className="text-[11px] text-ink-3">⌘K</span>
      </label>
      {open && hits.length > 0 && (
        <div className="absolute right-0 top-[40px] z-50 w-[320px] overflow-hidden rounded-lg border border-line bg-surface py-1 shadow-[0_8px_24px_rgba(4,6,12,0.12)]">
          {hits.map((hit, i) => (
            <button
              key={`${hit.kind}:${hit.id}`}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => go(hit)}
              className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[12.5px] ${i === active ? "bg-surface-alt" : ""}`}
            >
              <span className="truncate text-ink-1">{hit.name}</span>
              <span className="shrink-0 text-[12px] text-ink-3">{hit.kind === "strategy" ? hit.meta : tr("Search markets")}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function LanguageMenu() {
  const tr = useUITranslation();
  const { lang, setLang } = useLang();
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        aria-label={tr("Language")}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        className="flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-line-strong bg-surface text-ink-1"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <circle cx="8" cy="8" r="6.3" />
          <path d="M1.7 8h12.6M8 1.7c2 2 2 10.6 0 12.6M8 1.7c-2 2-2 10.6 0 12.6" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 top-[40px] z-50 w-[140px] overflow-hidden rounded-lg border border-line bg-surface py-1 shadow-[0_8px_24px_rgba(4,6,12,0.12)]">
          {LANGS.map((l) => (
            <button
              key={l.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setLang(l.id);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between px-3 py-2 text-left text-[12.5px] hover:bg-surface-alt ${lang === l.id ? "text-accent-ink" : "text-ink-1"}`}
            >
              {l.label}
              {lang === l.id && <span aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function GlobalNav() {
  const pathname = usePathname();
  const tr = useUITranslation();
  const { openNewStrategy } = useNewStrategy();
  return (
    <header className="hidden h-[52px] shrink-0 flex-wrap md:flex items-center gap-7 bg-surface px-4">
      <Link href="/" className="flex items-center gap-2 text-ink-1" aria-label="QuantBlocks">
        <BrandMark />
        <span className="text-[18px] font-medium tracking-[-0.02em]">QuantBlocks</span>
      </Link>
      <nav aria-label={tr("Main")} className="flex gap-[26px] text-[13px]">
        {DESTINATIONS.map(({ href, label }) => (
          <Link
            key={href}
            href={href}
            className="qb-nav-link"
            aria-current={isActive(pathname, href) ? "page" : undefined}
          >
            {tr(label)}
          </Link>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-2">
        <GlobalSearch />
        <button type="button" onClick={() => openNewStrategy()} className="hl-btn-primary h-[34px] px-4">
          {tr("New strategy")}
        </button>
        <AccountsMenu />
        <LanguageMenu />
      </div>
    </header>
  );
}
