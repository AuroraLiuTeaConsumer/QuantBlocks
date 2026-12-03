"use client";
import { useState } from "react";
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
export function AccountRulesPanel({
  initial,
  disabled,
  allowPerOrder,
  save,
}: {
  initial: unknown;
  disabled: boolean;
  allowPerOrder: boolean;
  save: (r: AccountRules) => Promise<void>;
}) {
  const zh = useLang().lang === "zh";
  const [rules, set] = useState<AccountRules>(() => accountRulesSchema.parse(initial ?? {}));
  const [busy, setBusy] = useState(false),
    [message, status] = useState("");
  const change = (v: AccountRules) => {
    set(v);
    status("");
  };
  const conditions = rules.conditions ?? [];
  return (
    <details className="hl-panel shrink-0 px-3 py-2 text-xs">
      <summary className="cursor-pointer">{zh ? "账户风控" : "Account risk controls"}</summary>
      <form
        className="mt-2 flex max-h-60 flex-col gap-2 overflow-auto"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await save(accountRulesSchema.parse(rules));
            status(zh ? "已保存" : "Saved");
          } catch (e) {
            status(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={disabled || busy} className="flex flex-col gap-2">
          {allowPerOrder && <label>
            <input type="checkbox" checked={rules.leverageMode === "auto"}
              onChange={e => change({...rules, leverageMode: e.target.checked ? "auto" : "fixed", leverage: 1})} />
            {zh ? "固定数量订单逐单自动配杠杆" : "Select leverage per fixed-quantity order"}
          </label>}
          <label>{rules.leverageMode === "auto"
            ? (zh ? "最高杠杆（倍）" : "Maximum leverage (×)")
            : (zh ? "策略杠杆（倍）" : "Strategy leverage (×)")}{" "}
            <input type="number" className="hl-input w-20" min={1} max={20} step={1} value={rules.leverage ?? ""}
              placeholder="1" onChange={e => change({...rules, leverage:e.target.value === "" ? undefined : e.target.valueAsNumber})} />
          </label>
          {(["entryRiskPct", "maxDrawdownPct"] as const).map((key, i) => (
            <label key={key}>
              {i === 0
                ? zh
                  ? "单笔止损预算（入场净值 %）"
                  : "Per-trade stop budget (% of entry equity)"
                : zh
                  ? "账户停交易回撤（峰值 %）"
                  : "Halt at drawdown (% from peak equity)"}{" "}
              <input
                type="number"
                min="0.000001"
                max="100"
                step="any"
                className="hl-input w-20"
                placeholder="—"
                value={rules[key] ?? ""}
                onChange={(e) =>
                  change({
                    ...rules,
                    [key]: e.target.value === "" ? undefined : e.target.valueAsNumber,
                  })
                }
              />
            </label>
          ))}
          {conditions.map((c, i) => {
            const update = (v: Partial<typeof c>) =>
              change({
                ...rules,
                conditions: conditions.map((r, j) => (j === i ? { ...r, ...v } : r)),
              });
            return (
              <div key={i} className="flex flex-wrap gap-2">
                <select
                  aria-label={zh ? "账户字段" : "Account field"}
                  value={c.field}
                  onChange={(e) => update({ field: e.target.value as typeof c.field })}
                >
                  {accountFields.map((f) => (
                    <option key={f} value={f}>
                      {labels[f][zh ? 1 : 0]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={zh ? "比较" : "Comparison"}
                  value={c.op}
                  onChange={(e) => update({ op: e.target.value as typeof c.op })}
                >
                  {["<", "<=", ">", ">="].map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
                <input
                  aria-label={zh ? "阈值" : "Threshold"}
                  type="number"
                  step="any"
                  required
                  className="hl-input w-24"
                  value={Number.isFinite(c.value) ? c.value : ""}
                  onChange={(e) => update({ value: e.target.valueAsNumber })}
                />
                <select
                  aria-label={zh ? "操作" : "Rule effect"}
                  value={c.effect}
                  onChange={(e) => update({ effect: e.target.value as typeof c.effect })}
                >
                  <option value="allowEntry">
                    {zh ? "满足时允许入场" : "Allow entry while true"}
                  </option>
                  <option value="flatten">{zh ? "满足时平仓" : "Flatten while true"}</option>
                  <option value="halt">{zh ? "平仓并停止交易" : "Flatten and halt"}</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    change({ ...rules, conditions: conditions.filter((_, j) => i !== j) })
                  }
                >
                  {zh ? "移除" : "Remove"}
                </button>
              </div>
            );
          })}
          <div className="flex gap-3">
            <button
              type="button"
              disabled={conditions.length >= 16}
              onClick={() =>
                change({
                  ...rules,
                  conditions: [
                    ...conditions,
                    { field: "equity", op: ">", value: 0, effect: "allowEntry" },
                  ],
                })
              }
            >
              {zh ? "添加账户条件" : "Add account condition"}
            </button>
            <button className="hl-btn-primary px-2" type="submit">
              {zh ? "保存风控" : "Save controls"}
            </button>
          </div>
        </fieldset>
        <span role="status">{message}</span>
      </form>
    </details>
  );
}
