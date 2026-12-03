"""Local opt-in Python: indicators or causal multi-market target portfolios."""
import contextlib
import io
import json
import math
import os
import runpy
import sys
import traceback

calculator = runpy.run_path(os.path.join(os.path.dirname(__file__), 'indicator_runtime.py'))['calculator']

class BoundedOutput(io.StringIO):
    def write(self, value):
        # Keep debug output bounded even when a user loops over print().
        remaining = max(0, 4000 - self.tell())
        super().write(value[:remaining])
        return len(value)

def main():
    captured = BoundedOutput()
    try:
        payload = json.load(sys.stdin)
        with contextlib.redirect_stdout(captured):
            indicator = calculator(payload.get('indicators', []))
            if payload['mode'] == 'graph':
                result = {d['id']: indicator(d['id'], payload['bars'], initial_state=payload.get('states', {}).get(d['id'], {}), with_states=not payload.get('finalStateOnly'), final_state_only=payload.get('finalStateOnly', False)) for d in payload['indicators']}
            elif payload['mode'] == 'indicators':
                result = {d['id']: indicator(d['id'], payload['bars']) for d in payload['indicators']}
            else:
                namespace = {'__name__': 'user_portfolio', 'indicator': indicator}
                exec(compile(payload['code'], '<portfolio>', 'exec'), namespace)
                decide = namespace.get('decide')
                if not callable(decide):
                    raise ValueError('Define decide(history) returning symbol -> target weight, {} for cash, or None to hold')
                panel = payload['panel']
                history = {symbol: [] for symbol in panel}
                result = []
                for i in range(payload['length']):
                    for symbol in history:
                        history[symbol].append(panel[symbol][i])
                    if i < payload['warmupBars'] or (i-payload['warmupBars']) % payload['rebalanceEvery']:
                        result.append(None)
                        continue
                    # Deep-copy only history, never expose future bars to user code.
                    weights = decide(json.loads(json.dumps(history)))
                    if weights is not None:
                        if not isinstance(weights, dict):
                            raise ValueError('decide must return a dict or None')
                        for symbol, value in weights.items():
                            if symbol not in history:
                                raise ValueError('Unknown portfolio symbol: ' + str(symbol))
                            if isinstance(value, bool) or not isinstance(value, (int,float)) or not math.isfinite(value):
                                raise ValueError('Weights must be finite numbers')
                            if abs(value) > payload['maxWeightPerAsset'] + 1e-9:
                                raise ValueError('Per-market weight exceeds configured cap')
                        if sum(abs(v) for v in weights.values()) > payload['maxGrossLeverage'] + 1e-9:
                            raise ValueError('Portfolio exceeds configured gross leverage')
                    result.append(weights)
        json.dump({'ok':True,'result':result,'stdout':captured.getvalue()[-4000:]},sys.stdout,allow_nan=False)
    except Exception as exc:
        json.dump({'ok':False,'error':str(exc),'traceback':traceback.format_exc(),'stdout':captured.getvalue()[-4000:]},sys.stdout)

if __name__ == '__main__':
    main()
