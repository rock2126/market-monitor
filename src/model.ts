export interface Tick { source: string; symbol: string; bid: number; ask: number; time: number; received: number; point: number; latencyMs: number | null; changedAt?: number; observedPriceSince?: number; observedMove?: boolean; eventId?: string; original?: Record<string, unknown> }
export function usablePrice(t:{original?:Record<string,unknown>}){
  return t.original?.stale!==true && t.original?.marketStatus!=='STALE' && t.original?.marketStatus!=='CLOSED';
}
// Use Worker reception times for comparisons across feeds with different clocks.
// The first quote (including after a closed/stale quote) only establishes a baseline.
export function recordPriceChange(tick:Tick,last?:Tick){
  const unchanged=last && last.bid===tick.bid && last.ask===tick.ask;
  tick.changedAt=unchanged?(last.changedAt??last.time):tick.time;
  if(!usablePrice(tick))return;
  const baseline=last && usablePrice(last) && last.observedPriceSince!==undefined;
  tick.observedPriceSince=baseline && unchanged?last.observedPriceSince:tick.received;
  tick.observedMove=Boolean(baseline && (!unchanged || last.observedMove));
}
export function parseTick(value: unknown, sources: string[], symbols: string[], now = Date.now()): Tick {
  if (!value || typeof value !== 'object') throw new Error('tick must be an object');
  const t = value as Record<string, unknown>;
  if (typeof t.source !== 'string' || !sources.includes(t.source)) throw new Error('unknown source');
  if (typeof t.symbol !== 'string' || !symbols.includes(t.symbol)) throw new Error('unknown symbol');
  for (const k of ['bid','ask','time','point']) if (typeof t[k] !== 'number' || !Number.isFinite(t[k]) || (t[k] as number) <= 0) throw new Error(`invalid ${k}`);
  if ((t.ask as number) < (t.bid as number)) throw new Error('ask < bid');
  if ((t.time as number) > now + 60_000 || (t.time as number) < now - 86_400_000) throw new Error('timestamp must be UTC Unix milliseconds within the last day');
  const latency = t.latencyMs;
  if (latency !== undefined && (typeof latency !== 'number' || !Number.isFinite(latency) || latency < 0)) throw new Error('invalid latencyMs');
  if(t.eventId!==undefined&&(typeof t.eventId!=='string'||t.eventId.length>200))throw new Error('invalid eventId');
  if(t.original!==undefined&&(!t.original||typeof t.original!=='object'||JSON.stringify(t.original).length>4096))throw new Error('invalid original metadata');
  return {...(t.eventId?{eventId:t.eventId as string}:{}),...(t.original?{original:t.original as Record<string,unknown>}:{}),source:t.source, symbol:t.symbol, bid:t.bid as number, ask:t.ask as number, time:t.time as number, point:t.point as number, received:now, latencyMs:typeof latency === 'number' ? latency : null};
}
export function deviation(value: number, base: number): number { return (value / base - 1) * 10_000; }
