"""Explicit unit/quote conversion, never infer USD == USDT."""
import math

def instrument(config, canonical):
    mapping=config['symbols'][canonical]
    if isinstance(mapping,str):
        # Legacy identity mapping only. Aliases require explicit economic metadata.
        if mapping!=canonical:
            raise ValueError(f'{canonical}: alias {mapping} needs an explicit mapping object')
        return {'native':mapping,'priceMultiplier':1,'nativeQuote':'same','canonicalQuote':'same'}
    native=mapping['native']
    native_quote=mapping['nativeQuote']
    canonical_quote=mapping['canonicalQuote']
    factor=float(mapping.get('priceMultiplier',1))
    if not math.isfinite(factor) or factor<=0:
        raise ValueError('priceMultiplier must be positive')
    if native_quote!=canonical_quote and 'conversion' not in mapping:
        raise ValueError(f'{canonical}: different quote currencies require conversion configuration')
    return dict(mapping,native=native,priceMultiplier=factor)


def convert_tick(tick, mapping, get_json, now):
    factor=mapping['priceMultiplier']
    conversion=mapping.get('conversion')
    rate=1
    rate_time=None
    if conversion:
        if conversion.get('type')!='http':
            raise ValueError('conversion must be a timestamped HTTP rate')
        data=get_json(conversion['url'])
        rate=float(data['rate'])
        rate_time=int(data['time'])
        if not math.isfinite(rate) or rate<=0 or now-rate_time>conversion.get('maxAgeMs',10000) or rate_time>now+2000:
            raise ValueError('invalid or stale conversion rate')
    original={k:tick[k] for k in ('bid','ask','point','time')}
    original.update(nativeSymbol=mapping['native'],nativeQuote=mapping['nativeQuote'],canonicalQuote=mapping['canonicalQuote'],priceMultiplier=factor,conversionRate=rate,conversionTime=rate_time)
    return dict(tick,bid=tick['bid']*factor*rate,ask=tick['ask']*factor*rate,point=tick['point']*factor*rate,original=original)
