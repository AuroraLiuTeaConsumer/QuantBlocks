"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  type ReactNode,
} from "react";
import { dictionaries, type Lang } from "./dictionaries";
import { formatUIText, translateChinese } from "./translate";

// ─── Context ──────────────────────────────────────────────────────────────────

type I18nCtx = {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: string) => string;
};

const I18nContext = createContext<I18nCtx>({
  lang: "en",
  setLang: () => {},
  t: (k) => k,
});

// ─── Provider ─────────────────────────────────────────────────────────────────

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>("en");

  // Hydrate from localStorage on the client.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = localStorage.getItem("qb_lang");
    if (stored === "en" || stored === "fr" || stored === "zh") {
      setLangState(stored);
      document.documentElement.lang = stored;
    } else if (navigator.language.toLowerCase().startsWith("zh")) {
      setLangState("zh");
      document.documentElement.lang = "zh";
    }
  }, []);

  const setLang = (l: Lang) => {
    setLangState(l);
    if (typeof window !== "undefined") {
      localStorage.setItem("qb_lang", l);
      document.documentElement.lang = l;
    }
  };

  /** Look up a key, falling back to English, then the key itself. */
  const t = (key: string): string =>
    dictionaries[lang][key] ?? dictionaries.en[key] ?? key;

  return (
    <I18nContext.Provider value={{ lang, setLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

/** Returns the translation function for the current language. */
export const useT = () => useContext(I18nContext).t;

/** Returns the current language and a setter (for the language switcher). */
export const useLang = () => {
  const { lang, setLang } = useContext(I18nContext);
  return { lang, setLang };
};

/** Translate interface copy at the display boundary, keeping stored values intact. */
export function useUITranslation() {
  const { lang } = useContext(I18nContext);
  return lang === "zh" ? translateChinese : formatUIText;
}

export function UiText({ text, values }: { text: string; values?: Record<string, string | number> }) {
  const tr = useUITranslation();
  return tr(text, values);
}
