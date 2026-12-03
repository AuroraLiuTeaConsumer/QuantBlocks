"""Evaluate compiled QuantBlocks rules. stdin contains data only; no user code is executed."""
import json
import operator
import sys

OPS = {">": operator.gt, "<": operator.lt, ">=": operator.ge, "<=": operator.le, "==": operator.eq}


def evaluate(program, bars, indicators, previous):
    orders = []
    for bar, values in zip(bars, indicators):
        actions = []
        for key in program["order"]:
            node = program["nodes"][key]
            kind, data, inputs = node["type"], node["data"], node["inputs"]

            def input_key(handle, index):
                edge = next((e for e in inputs if e.get("targetHandle") == handle), None)
                if edge is None:
                    edge = inputs[index] if index < len(inputs) else {}
                source, field = edge.get("sourceId", ""), edge.get("sourceHandle")
                return source if not field or field == "out" else source + ":" + field

            if kind in ("indicator", "rsi"):
                continue
            if kind == "price":
                value = bar.get(data.get("field", "close"), bar["close"])
            elif kind == "volume":
                value = bar.get("volume", 0)
            elif kind == "constant":
                value = data.get("value", 0)
            elif kind == "compare":
                a = values.get(input_key("left", 0))
                b = values.get(input_key("right", 1))
                if data.get("rightType") != "series":
                    b = data.get("rightValue", b)
                value = a is not None and b is not None and OPS[data["op"]](a, b)
            elif kind == "cross":
                a, b = input_key("a", 0), input_key("b", 1)
                value = False
                if all(v is not None for v in (previous.get(a), previous.get(b), values.get(a), values.get(b))):
                    if data.get("direction") == "crossUp":
                        value = previous[a] <= previous[b] and values[a] > values[b]
                    else:
                        value = previous[a] >= previous[b] and values[a] < values[b]
            else:
                flags = [values[e["sourceId"]] for e in inputs if isinstance(values.get(e["sourceId"]), bool)]
                if kind == "and":
                    value = bool(flags) and all(flags)
                elif kind == "or":
                    value = any(flags)
                elif kind == "not":
                    value = bool(flags) and not flags[0]
                else:
                    value = bool(flags) and flags[0]
            values[key] = value
        for key in program["actionNodeIds"]:
            if not values[key] or previous.get(key):
                continue
            node = program["nodes"][key]
            data = node["data"]
            if node["type"] == "open_position":
                action = dict(type="OPEN", side=data.get("side", "long"))
                if data.get("qtyType") == "fullEquity":
                    action["qtyType"] = "fullEquity"
                    if "allocationUnit" in data:
                        edge = next(e for e in node["inputs"] if e.get("targetHandle") == "allocation")
                        field = edge.get("sourceHandle")
                        ref = edge["sourceId"] if not field or field == "out" else edge["sourceId"] + ":" + field
                        value = values.get(ref)
                        if value is None or value <= 0:
                            continue
                        action["equityFraction"] = min(1, value / (100 if data["allocationUnit"] == "percent" else 1))
                    elif "equityFraction" in data:
                        action["equityFraction"] = data["equityFraction"]
                elif data.get("qtyType") == "stopRisk":
                    action.update(qtyType="stopRisk", riskBudgetPct=data["riskBudgetPct"])
                elif "qty" in data:
                    action["qty"] = data["qty"]
                plan = data.get("stagedExit")
                if plan:
                    levels = {}
                    for edge in node["inputs"]:
                        port = edge.get("targetHandle")
                        if port in ("stop", "first", "final"):
                            field = edge.get("sourceHandle")
                            ref = edge["sourceId"] if not field or field == "out" else edge["sourceId"] + ":" + field
                            levels[port] = values.get(ref)
                    if len(levels) != 3 or any(v is None for v in levels.values()):
                        continue
                    action["stagedExit"] = dict(plan, **levels)
            elif node["type"] == "close_position":
                action = dict(type="CLOSE", reason="signal", exitPrice=0)
            else:
                action = {k: data[k] for k in ("slPct", "tpPct") if k in data}
                action["type"] = "SET_RISK"
            actions.append(dict(action, sourceNodeId=key))
        orders.append(sorted(actions, key=lambda a: ("SET_RISK", "CLOSE", "OPEN").index(a["type"])))
        previous = values
    return {"actions": orders, "last": previous}


if __name__ == "__main__":
    json.dump(evaluate(**json.load(sys.stdin)), sys.stdout, allow_nan=False)
