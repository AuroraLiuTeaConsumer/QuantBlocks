"use client";
import { useState, type ReactNode } from "react";
import { useLang } from "@/lib/i18n/I18nProvider";
import { accountFields, accountRulesSchema, type AccountRules } from "@/lib/strategy/account-rules";

const labels = {
  equity: ["Account equity", "账户净值"],
  balance: ["Settled balance", "已结算余额"],
  initialEquity: ["Starting equity", "初始净值"],
  peakEquity: ["Peak equity", "净值峰值"],
  drawdownPct: ["Drawdown (%)", "回撤 (%)"],
  realizedPnl: ["Net realized P&L", "已实现净损益"],
  unrealizedPnl: ["Unrealized P&L", "未实现损益"],
  grossExposure: ["Gross exposure (notional)", "总名义敞口"],
};

const row = "flex h-9 items-center justify-between gap-2.5 rounded-lg border border-line-strong px-2.5 text-[12.5px] text-ink-3";
const numInput = "w-[90px] bg-transparent text-right text-ink-1 outline-none";
const select = "rounded border border-line-hair bg-transparent px-1 py-0.5 text-[12px] text-ink-1";

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <label className={row}><span className="min-w-0 truncate">{label}</span>{children}</label>;
}

/**
 * Account risk controls: leverage, per-trade loss budget, drawdown halt and
 * account-state conditions. `embedded` renders it inline (inside Setup);
 * otherwise it is a collapsible banner (cross-market workspace).
 */
export function AccountRulesPanel({
  initial,
  disabled,
  allowPerOrder,
  save,
  embedded = false,
}: {
  initial: unknown;
  disabled: boolean;
  allowPerOrder: boolean;
  save: (r: AccountRules) => Promise<void>;
  embedded?: boolean;
}) {
  const zh = useLang().lang === "zh";
  const [rules, set] = useState<AccountRules>(() => accountRulesSchema.parse(initial ?? {}));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false),
    [message, status] = useState("");
  const change = (v: AccountRules) => {
    set(v);
    setDirty(true);
    status("");
  };
  const conditions = rules.conditions ?? [];
  const form = (
    <form
      className={embedded ? "flex flex-col gap-1.5" : "mt-2 flex max-h-60 flex-col gap-1.5 overflow-auto"}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await save(accountRulesSchema.parse(rules));
          setDirty(false);
          status(zh ? "已保存" : "Saved");
        } catch (e) {
          status(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={disabled || busy} className="flex flex-col gap-1.5">
        {allowPerOrder && (
          <Row label={zh ? "固定数量订单逐单自动配杠杆" : "Auto leverage per fixed-size order"}>
            <input type="checkbox" className="accent-[var(--sage-ink)]" checked={rules.leverageMode === "auto"}
              onChange={e => change({ ...rules, leverageMode: e.target.checked ? "auto" : "fixed", leverage: 1 })} />
          </Row>
        )}
        <Row label={rules.leverageMode === "auto" ? (zh ? "最高杠杆" : "Maximum leverage") : (zh ? "策略杠杆" : "Strategy leverage")}>
          <span className="flex items-center gap-1">
            <input type="number" className={numInput} min={1} max={20} step={1} value={rules.leverage ?? ""} placeholder="1"
              onChange={e => change({ ...rules, leverage: e.target.value === "" ? undefined : e.target.valueAsNumber })} />
            <span className="text-ink-3">×</span>
          </span>
        </Row>
        {(["entryRiskPct", "maxDrawdownPct"] as const).map((key, i) => (
          <Row key={key} label={i === 0
            ? (zh ? "单笔止损预算（入场净值）" : "Per-trade loss budget (of equity)")
            : (zh ? "回撤停止交易（距峰值）" : "Halt at drawdown (from peak)")}>
            <span className="flex items-center gap-1">
              <input type="number" min="0.000001" max="100" step="any" className={numInput} placeholder="—" value={rules[key] ?? ""}
                onChange={(e) => change({ ...rules, [key]: e.target.value === "" ? undefined : e.target.valueAsNumber })} />
              <span className="text-ink-3">%</span>
            </span>
          </Row>
        ))}
        {conditions.map((c, i) => {
          const update = (v: Partial<typeof c>) =>
            change({ ...rules, conditions: conditions.map((r, j) => (j === i ? { ...r, ...v } : r)) });
          return (
            <div key={i} className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line-strong px-2.5 py-1.5 text-[12px]">
              <select aria-label={zh ? "账户字段" : "Account field"} className={select} value={c.field} onChange={(e) => update({ field: e.target.value as typeof c.field })}>
                {accountFields.map((f) => <option key={f} value={f}>{labels[f][zh ? 1 : 0]}</option>)}
              </select>
              <select aria-label={zh ? "比较" : "Comparison"} className={select} value={c.op} onChange={(e) => update({ op: e.target.value as typeof c.op })}>
                {["<", "<=", ">", ">="].map((o) => <option key={o}>{o}</option>)}
              </select>
              <input aria-label={zh ? "阈值" : "Threshold"} type="number" step="any" required className={`${select} w-20 text-right`}
                value={Number.isFinite(c.value) ? c.value : ""} onChange={(e) => update({ value: e.target.valueAsNumber })} />
              <select aria-label={zh ? "操作" : "Rule effect"} className={select} value={c.effect} onChange={(e) => update({ effect: e.target.value as typeof c.effect })}>
                <option value="allowEntry">{zh ? "满足时允许入场" : "Allow entry while true"}</option>
                <option value="flatten">{zh ? "满足时平仓" : "Flatten while true"}</option>
                <option value="halt">{zh ? "平仓并停止交易" : "Flatten and halt"}</option>
              </select>
              <button type="button" className="ml-auto text-ink-3 hover:text-loss" aria-label={zh ? "移除" : "Remove"}
                onClick={() => change({ ...rules, conditions: conditions.filter((_, j) => i !== j) })}>×</button>
            </div>
          );
        })}
        <div className="flex items-center justify-between gap-3 pt-0.5 text-[12px]">
          <button type="button" className="text-sage-ink disabled:opacity-50" disabled={conditions.length >= 16}
            onClick={() => change({ ...rules, conditions: [...conditions, { field: "equity", op: ">", value: 0, effect: "allowEntry" }] })}>
            + {zh ? "添加账户条件" : "Add account condition"}
          </button>
          <span className="flex items-center gap-2">
            <span role="status" className="text-ink-3">{message}</span>
            <button className="hl-btn-primary h-7 px-3 text-[12px] disabled:opacity-50" type="submit" disabled={!dirty}>
              {zh ? "保存风控" : "Save risk rules"}
            </button>
          </span>
        </div>
      </fieldset>
    </form>
  );
  if (embedded) return form;
  return (
    <details className="hl-panel shrink-0 px-3 py-2 text-xs">
      <summary className="cursor-pointer">{zh ? "账户风控" : "Account risk controls"}</summary>
      {form}
    </details>
  );
}
