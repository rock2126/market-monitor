export const DEFAULT_RULES = Object.freeze({staleAfterMs:10000, futureToleranceMs:2000, deviationDirection:'reference-minus-primary', latency:'worker-received-minus-source-time', stagnation:'last-bid-or-ask-change', conversion:'explicit-mapping-only'});
export function priceDigits(point) {
  if (!Number.isFinite(point) || point <= 0) return 2;
  const [base, exponent = '0'] = point.toString().toLowerCase().split('e');
  return Math.min(12, Math.max(0, (base.split('.')[1]?.length ?? 0) - Number(exponent)));
}
export function formatPrice(value, point) {
  const digits = priceDigits(point);
  return Number.isFinite(value) ? value.toLocaleString('en-US', {minimumFractionDigits:digits,maximumFractionDigits:digits,useGrouping:false}) : '—';
}
export function asOfTick(ticks, time) {
  let found;
  for (const tick of ticks) if (tick.time <= time && (!found || tick.time >= found.time)) found = tick;
  return found;
}
export function quoteState(tick, now, rules=DEFAULT_RULES) {
  if (!tick) return 'missing';
  if (tick.time > now + rules.futureToleranceMs) return 'clock-skew';
  if (tick.original?.stale===true || tick.original?.marketStatus==='STALE' || now-tick.time > rules.staleAfterMs || now-tick.received > rules.staleAfterMs) return 'stale';
  return 'live';
}
export function compareQuotes(reference, primary, now, rules=DEFAULT_RULES) {
  if(quoteState(reference,now,rules)!=='live'||quoteState(primary,now,rules)!=='live')return {bid:null,mid:null};
  return {bid:(reference.bid/primary.bid-1)*10000,mid:((reference.bid+reference.ask)/(primary.bid+primary.ask)-1)*10000};
}
export function quoteMetrics(tick, now) {
  if(!tick)return {latency:null,stagnation:null};
  return {latency:tick.received>=tick.time?tick.received-tick.time:null,stagnation:Math.max(0,now-(tick.changedAt??tick.time))/1000};
}
