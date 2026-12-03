// Evaluate the user's rules and current implementation, excluding system instructions
// and the indicator catalog, which describe capabilities regardless of the task.
const advancedMethods = /协整|卡尔曼|风险平价|协方差|均值方差|状态机|状态切换|动态对冲|路径依赖|优化权重|权重优化|风险预算|多阶段|cointegrat|kalman|risk[ -]parity|covariance|mean[ -]variance|state machine|regime[ -]switch|dynamic hedg|path[ -]depend|portfolio optimi|risk budget|multi[ -]stage/i;
const interactions = [
  /排序|排名|前\s*\d+|rank|top[ -]?\d+/i,
  /对冲|多空|hedg|long[ /-]short/i,
  /波动率|volatility/i,
  /回撤|熔断|drawdown|circuit breaker/i,
  /再平衡|调仓|rebalanc/i,
];

export function builderModel(request: string, context = "") {
  const rules = request + "\n" + context;
  const nestedConditions = /\band\b|并且|且/i.test(rules) && /\bor\b|或者|或/i.test(rules)
    && (rules.match(/[<>]|高于|低于|大于|小于|\babove\b|\bbelow\b/gi) ?? []).length >= 3;
  return advancedMethods.test(rules) || nestedConditions || interactions.filter(rule => rule.test(rules)).length >= 3
    ? "claude-opus-5-5"
    : "claude-sonnet-5-5";
}
