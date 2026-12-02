"""Evaluate validated cross-market rules over aligned, causal indicator columns."""
import json
import sys

def evaluate(job):
    program = job["program"]
    sources = job["sources"]
    weights = {}
    for node in program:
        key = node["id"]
        kind = node["kind"]
        if key in sources:
            continue
        if kind == "constant":
            sources[key] = [node["value"]] * job["length"]
            continue
        a = sources[node["a"]]
        if kind == "target":
            weights[node["symbol"]] = [node["value"] if v == 1 else 0 for v in a]
            continue
        def binary(l, r):
            if kind == "or":
                return int(l == 1 or r == 1)
            if l is None or r is None:
                return None
            if kind == "and":
                return int(l == 1 and r == 1)
            op = node.get("op", ">")
            if op == "<":
                return int(l < r)
            if op == "<=":
                return int(l <= r)
            if op == ">=":
                return int(l >= r)
            return int(l > r)
        sources[key] = [binary(l, r) for l, r in zip(a, sources[node["b"]])]
    return weights

print(json.dumps(evaluate(json.load(sys.stdin)), allow_nan=False))
