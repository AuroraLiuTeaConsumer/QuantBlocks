"use client";

import Link from "next/link";
import { useT, useLang } from "@/lib/i18n/I18nProvider";

type Props = {
  active: "home" | "strategies" | "cross-market" | "markets";
};

export function GlobalNav({ active }: Props) {
  const t = useT();
  const { lang, setLang } = useLang();

  const navItems = [
    { id: "home" as const, label: t("nav.portfolio"), href: "/" },
    { id: "strategies" as const, label: t("nav.strategies"), href: "/strategies" },
    { id: "cross-market" as const, label: t("nav.crossMarket"), href: "/cross-market" },
    { id: "markets" as const, label: t("nav.markets"), href: "/markets" },
  ];

  const langOpts: { k: "en" | "fr" | "zh"; l: string }[] = [
    { k: "en", l: "EN" },
    { k: "fr", l: "FR" },
    { k: "zh", l: "中" },
  ];

  return (
    <header className="sticky top-0 z-50 h-[52px] bg-surface border-b border-line flex items-center px-[22px] gap-5">
      {/* Brand */}
      <div className="flex items-center gap-2.5">
        <div className="w-7 h-7 rounded-lg bg-accent shadow-[0_2px_8px_rgba(124,58,237,0.30)] flex items-center justify-center shrink-0">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
            <rect x="1" y="6" width="3.5" height="10" rx="1" fill="white" opacity="0.55" />
            <rect x="6.25" y="2" width="3.5" height="14" rx="1" fill="white" opacity="0.78" />
            <rect x="11.5" y="8" width="3.5" height="8" rx="1" fill="white" />
          </svg>
        </div>
        <span className="text-[15px] font-extrabold tracking-tight text-ink-1">QuantBlocks</span>
      </div>

      {/* Nav pills */}
      <nav className="flex items-center gap-0.5 ml-2">
        {navItems.map((item) => (
          <Link
            key={item.id}
            href={item.href}
            className={
              active === item.id
                ? "px-3 py-1.5 rounded-md text-[12.5px] font-semibold bg-accent-bg text-accent"
                : "px-3 py-1.5 rounded-md text-[12.5px] font-semibold text-ink-2 hover:bg-surface-alt"
            }
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {/* Spacer */}
      <div className="flex-1" />

      {/* Language switch */}
      <div className="flex gap-px bg-surface-alt border border-line-strong rounded-md p-0.5">
        {langOpts.map((o) => (
          <button
            key={o.k}
            type="button"
            onClick={() => setLang(o.k)}
            className={
              lang === o.k
                ? "px-2 py-[3px] rounded text-[11px] font-bold bg-surface text-accent shadow-[0_1px_2px_rgba(0,0,0,.08)]"
                : "px-2 py-[3px] rounded text-[11px] font-bold text-ink-3"
            }
          >
            {o.l}
          </button>
        ))}
      </div>

      {/* New Strategy button */}
      <Link
        href="/strategies?create=1"
        className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-white shadow-[0_1px_4px_rgba(124,58,237,0.25)] hover:brightness-95 transition-all"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M6 1v10M1 6h10" />
        </svg>
        {t("nav.newStrategy")}
      </Link>

      {/* Avatar */}
      <div className="w-[30px] h-[30px] rounded-full bg-surface-alt border border-line-strong flex items-center justify-center text-[11px] font-bold text-ink-2 font-mono shrink-0">
        QB
      </div>
    </header>
  );
}
