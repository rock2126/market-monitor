// These are specification values, not account/price-dependent margin estimates.
export const specificationFields={
 calculationMode:'priceCalculationMode',swapCalculationType:'swapMode',swapRates:'swapRates',
 quoteSessions:'quoteSessions',tradeSessions:'tradeSessions',executionMode:'executionMode',fillingModes:'fillingModes',
 initialMargin:'initialMargin',maintenanceMargin:'maintenanceMargin',swapRollover3Days:'swapRollover3Days',pipSize:'pipSize'
} as const;
export function specificationAttributes(raw:Record<string,unknown>){
 return Object.fromEntries(Object.entries(specificationFields).map(([field,native])=>[field,raw[native]??null]));
}
export function enrichContract<T extends Record<string,unknown>>(row:T){
 const raw=row.raw&&typeof row.raw==='object'?row.raw as Record<string,unknown>:{};
 const attrs=specificationAttributes(raw);
 // Existing snapshots already contain the complete raw specification. Hydrate
 // new fields on read as well, without waiting for every source to resynchronize.
 return {...row,...Object.fromEntries(Object.entries(attrs).map(([k,v])=>[k,row[k]??v]))};
}
