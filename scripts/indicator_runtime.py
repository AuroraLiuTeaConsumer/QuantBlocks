"""Causal custom indicator execution, shared by charts and Python strategies."""
import copy
import math


def calculator(definitions):
    by_id = {d['id']: d for d in definitions}
    def indicator(identifier, bars, params=None, initial_state=None, with_states=False, final_state_only=False):
        if identifier not in by_id:
            raise ValueError('Unknown attached indicator: ' + identifier)
        definition = by_id[identifier]
        namespace = {'__name__': 'user_indicator'}
        exec(compile(definition['code'], '<indicator:' + identifier + '>', 'exec'), namespace)
        fn = namespace.get('update')
        if not callable(fn):
            raise ValueError('Indicator must define update(bar, state, params)')
        state, result = copy.deepcopy(initial_state or {}), []
        states = []
        merged = dict(definition.get('params', {}))
        merged.update(params or {})
        for bar in bars:
            if bar is None:
                state = {}
                result.append({field: None for field in definition['outputs']})
                if with_states:
                    states.append({})
                continue
            output = fn(copy.deepcopy(bar), state, dict(merged))
            if not isinstance(output, (list, tuple)) or len(output) != 2:
                raise ValueError('update must return (outputs, next_state)')
            values, state = output
            if not isinstance(values, dict) or set(values) != set(definition['outputs']):
                raise ValueError('Indicator output keys must match declared outputs')
            for key, value in values.items():
                if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)):
                    raise ValueError('Indicator output ' + key + ' must be a finite number or None')
            if not isinstance(state, dict):
                raise ValueError('Indicator next_state must be a JSON object')
            if with_states:
                import json
                states.append(json.loads(json.dumps(state, allow_nan=False)))
            result.append(dict(values))
        if final_state_only:
            return {"values": result, "states": [state]}
        return {"values": result, "states": states} if with_states else result
    return indicator
