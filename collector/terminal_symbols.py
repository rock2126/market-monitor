"""Resolve broker suffixes against the real terminal catalog, with currency checks."""
def resolve_symbols(config, catalog):
    available={row.name:row for row in catalog}
    resolved={}
    unavailable=[]
    for canonical,raw in config['symbols'].items():
        if isinstance(raw,str):
            if raw not in available:
                unavailable.append(canonical);continue
            resolved[canonical]=raw;continue
        mapping=dict(raw)
        candidates=mapping.get('nativeCandidates',[mapping.get('native')])
        found=None
        for name in candidates:
            spec=available.get(name)
            if spec is None:continue
            if getattr(spec,'currency_profit',None)!=mapping['nativeQuote']:continue
            if mapping.get('baseCurrency') and getattr(spec,'currency_base',None)!=mapping['baseCurrency']:continue
            found=name;break
        if found is None:
            unavailable.append(canonical);continue
        mapping['native']=found
        resolved[canonical]=mapping
    if not resolved:raise RuntimeError('No configured symbols match the terminal catalog and quote currencies')
    return resolved,unavailable
