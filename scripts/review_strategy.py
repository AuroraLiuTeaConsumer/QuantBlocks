"""Inspect submitted Python syntax without importing or executing the module."""
import ast
import json
import sys


def inspect(source):
    findings = []
    def report(node, rule):
        findings.append({"rule": rule, "line": node.lineno})
    try:
        tree = ast.parse(source)
    except SyntaxError as err:
        return [{"line": err.lineno or 1, "rule": "syntax"}]
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            method = getattr(node.func, "attr", "")
            args = node.args
            if method == "shift":
                period = next((k.value for k in node.keywords if k.arg == "periods"), args[0] if args else None)
                if isinstance(period, ast.UnaryOp) and isinstance(period.op, ast.USub) and isinstance(period.operand, ast.Constant) and isinstance(period.operand.value, (int, float)) and period.operand.value > 0:
                    report(node, "negative_shift")
            if method == "rolling" and any(k.arg == "center" and isinstance(k.value, ast.Constant) and k.value.value is True for k in node.keywords):
                report(node, "centered_window")
            if method in ("backfill", "bfill") or (method == "fillna" and any(k.arg == "method" and isinstance(k.value, ast.Constant) and k.value.value in ("bfill", "backfill") for k in node.keywords)):
                report(node, "backfill")
            if method in ("now", "utcnow", "today"):
                report(node, "wall_clock")
        if isinstance(node, (ast.If, ast.IfExp, ast.comprehension)):
            tests = node.ifs if isinstance(node, ast.comprehension) else [node.test]
            for test in tests:
                fields = {getattr(item, "attr", None) or getattr(item, "id", None)
                          or (item.value if isinstance(item, ast.Constant) and isinstance(item.value, str) else None)
                          for item in ast.walk(test)}
                if fields & {"is_active", "delisted", "is_listed", "current_members", "active_symbols"}:
                    report(test, "current_membership")
                    break
        if isinstance(node, ast.Subscript):
            idx = node.slice.value if isinstance(node.slice, ast.Index) else node.slice
            if isinstance(idx, ast.BinOp) and isinstance(idx.op, ast.Add) and isinstance(idx.left, ast.Name) and isinstance(idx.right, ast.Constant) and isinstance(idx.right.value, int) and idx.right.value > 0:
                report(node, "forward_index")
    return findings[:40]


payload = json.load(sys.stdin)
print(json.dumps({name: inspect(code) for name, code in payload.items()}))
