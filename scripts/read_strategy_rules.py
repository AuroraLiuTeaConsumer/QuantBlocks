"""Read literal rule-builder calls from Python syntax without importing the uploaded module."""
import ast
import json
import sys


def read(source, portfolio=False):
    body = ast.parse(source).body
    if len(body) != 1 or not isinstance(body[0], ast.FunctionDef):
        return None
    fn = body[0]
    args = fn.args
    if (fn.name != ("build_portfolio" if portfolio else "build_strategy") or fn.decorator_list or fn.returns or args.vararg
            or args.kwarg or args.kwonlyargs or args.posonlyargs or args.defaults or len(args.args) != 1
            or args.args[0].annotation):
        return None
    name = args.args[0].arg
    values, nodes, edges = {}, [], []

    def literal(value):
        if isinstance(value, ast.Name):
            return values[value.id]
        if isinstance(value, ast.Dict):
            return {literal(k): literal(v) for k, v in zip(value.keys, value.values)}
        if isinstance(value, (ast.List, ast.Tuple)):
            return [literal(item) for item in value.elts]
        return ast.literal_eval(value)

    for statement in fn.body:
        if isinstance(statement, ast.Pass):
            continue
        if isinstance(statement, ast.Assign) and len(statement.targets) == 1:
            target = statement.targets[0]
            if not isinstance(target, ast.Name) or target.id == name:
                return None
            values[target.id] = literal(statement.value)
            continue
        if not isinstance(statement, ast.Expr) or not isinstance(statement.value, ast.Call):
            return None
        call = statement.value
        if (call.keywords or not isinstance(call.func, ast.Attribute)
                or not isinstance(call.func.value, ast.Name) or call.func.value.id != name):
            return None
        params = [literal(arg) for arg in call.args]
        if call.func.attr == "connect" and len(params) == 1:
            edges.append(params[0])
        elif portfolio and len(params) == 3:
            node_id, data, pos = params
            if set(pos) != {"x", "y"} or set(data) & {"id", "kind", "x", "y"}:
                return None
            nodes.append(dict(data, id=node_id, kind=call.func.attr, **pos))
        elif not portfolio and len(params) == 3:
            nodes.append(dict(type=call.func.attr, id=params[0], data=params[1], position=params[2]))
        else:
            return None
    return dict(nodes=nodes, edges=edges)


try:
    source = sys.stdin.read()
    if sys.argv[1:2] == ["entrypoint"]:
        valid = any(isinstance(node, ast.FunctionDef) and node.name == sys.argv[2] for node in ast.parse(source).body)
        print(json.dumps(valid))
    else:
        print(json.dumps(read(source, sys.argv[1:] == ["portfolio"]), allow_nan=False))
except (ValueError, TypeError, KeyError, SyntaxError, RecursionError):
    print("null")
