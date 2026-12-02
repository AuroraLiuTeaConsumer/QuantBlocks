"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { NewStrategyDialog } from "./NewStrategyDialog";

type OpenOptions = {
  /** Pre-filled market, as an INSTRUMENT_MAP key ("BTC-PERP") or a ccxt symbol. */
  market?: string;
};

type Ctx = {
  openNewStrategy: (options?: OpenOptions) => void;
};

const NewStrategyContext = createContext<Ctx>({ openNewStrategy: () => {} });

export const useNewStrategy = () => useContext(NewStrategyContext);

/** Owns the global "New strategy" dialog so any page can open it. */
export function NewStrategyProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<OpenOptions | null>(null);
  const openNewStrategy = useCallback((options?: OpenOptions) => setOpen(options ?? {}), []);
  const value = useMemo(() => ({ openNewStrategy }), [openNewStrategy]);
  return (
    <NewStrategyContext.Provider value={value}>
      {children}
      {open && <NewStrategyDialog initialMarket={open.market} onClose={() => setOpen(null)} />}
    </NewStrategyContext.Provider>
  );
}

/** Session-storage handoff: the first AI prompt for a freshly created strategy. */
export const AI_SEED_KEY = (strategyId: string) => `qb:aiSeed:${strategyId}`;
