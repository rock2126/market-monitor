import {exnessInstrumentCatalog,type ExnessInstrument,type MetaApiSpecification} from './metaapi-model.ts';

export interface ComparisonMember extends ExnessInstrument {contractSize:number|null;baseCurrency:string|null}
export interface ComparisonInstrument extends ExnessInstrument {
 code:string;comparison:true;members:ComparisonMember[];
}
const fiat=new Set(['USD','EUR','GBP','JPY','CHF','CAD','AUD','NZD','NOK','SEK','DKK','SGD','HKD','CNH','CNY','CZK','PLN','HUF','ZAR','TRY','MXN','THB','ILS','RUB']);
const aliases:Record<string,string>={US100:'USTEC',ESX50:'STOXX50',NATGAS:'XNGUSD'};
// Exact aliases checked against these accounts' native descriptions and currencies.
// Cash and expiring contracts deliberately use different names.
const brokerAliases:Record<string,Record<string,string>>={
 vantage:{NAS100:'USTEC',DJ30:'US30',SP500:'US500',GER40:'DE40',FRA40:'FR40',EU50:'STOXX50',ES35:'ESP35',SPI200:'AUS200',UKOUSD:'UKOIL',USOUSD:'USOIL',AMAZON:'AMZN'},
 lexapp:{FRA40:'FR40'}
};
const legacy=new Set(['BTCUSD','ETHUSD','XAUUSD','EURUSD']);

const comparisonCategoryLabels:Record<string,string>={
 forex:'外汇',metal:'贵金属',crypto:'加密货币',index:'指数',energy:'能源',stock:'股票'
};

export interface ComparisonDisplay {
 family:string;
 code:string;
 quote:string|null;
 expiry:string|null;
 strike:string|number|null;
}

function parseComparisonTuple(encoded:string):ComparisonDisplay|undefined{
 let current=encoded;
 for(let attempt=0;attempt<4;attempt++){
  try{
   const tuple=JSON.parse(current);
   if(Array.isArray(tuple)&&tuple.length===5&&typeof tuple[0]==='string'&&typeof tuple[1]==='string'&&tuple[1].trim()){
    const quote=tuple[2]===null?null:typeof tuple[2]==='string'?tuple[2]:undefined;
    const expiry=tuple[3]===null?null:typeof tuple[3]==='string'?tuple[3]:undefined;
    const strike=tuple[4]===null?null:typeof tuple[4]==='string'||typeof tuple[4]==='number'?tuple[4]:undefined;
    if(quote===undefined||expiry===undefined||strike===undefined)return undefined;
    return {family:tuple[0],code:tuple[1],quote,expiry,strike};
   }
  }catch{/* Try one more URL-decoding layer below. */}
  try{
   const decoded=decodeURIComponent(current);
   if(decoded===current)return undefined;
   current=decoded;
  }catch{return undefined;}
 }
 return undefined;
}

export function parseComparisonId(value:string):ComparisonDisplay|undefined{
 if(!value.startsWith('compare:'))return undefined;
 return parseComparisonTuple(value.slice('compare:'.length));
}

export function displayComparisonId(value:string):string{
 const parsed=parseComparisonId(value);
 if(!parsed)return '未知品种';
 const family=parsed.family.split(':',1)[0];
 return [parsed.code,comparisonCategoryLabels[family]??family,parsed.quote??undefined,
  parsed.expiry?'到期 '+parsed.expiry:undefined,parsed.strike!==null&&parsed.strike!==undefined?'行权价 '+parsed.strike:undefined]
  .filter(Boolean).join(' · ');
}

export function displayComparisonCode(value:string):string{
 return parseComparisonId(value)?.code??'未知品种';
}

export function displayComparisonAlertId(value:string):string{
 const parsed=parseComparisonId(value);
 if(!parsed)return '未知品种';
 return [parsed.code,parsed.expiry?'到期 '+parsed.expiry:undefined,
  parsed.strike!==null&&parsed.strike!==undefined?'行权价 '+parsed.strike:undefined].filter(Boolean).join(' · ');
}

export function displayComparisonAlertText(text:string):string{
 return text.replace(/compare:[A-Za-z0-9%_.!~*'()\-]+/g,id=>displayComparisonAlertId(id));
}

export function displayComparisonText(text:string,rich=false):string{
 return text.replace(/compare:[A-Za-z0-9%_.!~*'()\-]+/g,id=>rich?displayComparisonId(id):displayComparisonCode(id));
}

// Strip only the suffix used by each configured broker. Session variants, expiry
// and quote currencies are part of identity; lot size is not a price multiplier.
export function comparisonIdentity(spec:MetaApiSpecification,source:string){
 // HonorPro uses both the legacy `.s` suffix and the newer `-f` suffix.
 // Strip only those broker suffixes; expiry/session markers remain part of
 // the instrument identity.
 let root=source==='honorpro'?spec.symbol.replace(/(?:\.s|-f)$/i,''):source==='bybit'?spec.symbol.replace(/\.s$/i,''):source==='exness'?spec.symbol.replace(/m$/,''):spec.symbol;
 root=root.toUpperCase();
 root=brokerAliases[source]?.[root]??root;
 const extended=/24_?7$/.test(root);if(extended)root=root.replace(/24_?7$/,'');
 root=aliases[root]??root;
 const quote=spec.profitCurrency?.toUpperCase(),base=spec.baseCurrency?.toUpperCase(),path=(spec.path??'').toLowerCase();
 if(!quote||!base||/indicator|reference/.test(path))return null;
 let family:string;
 if(/^(XAU|XAG|XPD|XPT)[A-Z]{3}$/.test(root)){
  family='metal';if(root.slice(3)!==quote||![root.slice(0,3),'USD',quote].includes(base))return null;
 }else if(/crypt/.test(path)){
  family='crypto';if(!root.endsWith(quote)||root===quote)return null;
  if(![root.slice(0,-quote.length),'USD'].includes(base))return null;
 }else if(/indices|index/.test(path))family='index';
 else if(/energies|energy/.test(path)||['USOIL','UKOIL','XNGUSD'].includes(root))family='energy';
 else if(/stocks?|shares|equities/.test(path))family='stock';
 else if(root.length===6&&fiat.has(root.slice(0,3))&&fiat.has(root.slice(3))){
  family='forex';if(root.slice(0,3)!==base||root.slice(3)!==quote)return null;
 }else {
  // Unknown instruments can match exact identifiers and accounting currencies,
  // but cannot inherit a known FX/CFD identity merely by sharing a short code.
  family='other:'+base;
 }
 const code=root+(extended?'247':'');
 const expiry=spec.expirationTime||null,strike=spec.optionStrike||null;
 const key=JSON.stringify([family,code,quote,expiry,strike]);
 const id=legacy.has(code)&&quote==='USD'&&!expiry&&!strike?code:'compare:'+encodeURIComponent(key);
 if(id.length>128)return null;
 return {key,id,code,family,quote,extended};
}

export function buildComparisons(catalogs:Record<string,MetaApiSpecification[]>):ComparisonInstrument[]{
 const buckets=new Map<string,{identity:NonNullable<ReturnType<typeof comparisonIdentity>>;members:ComparisonMember[]}>();
 for(const [source,specs] of Object.entries(catalogs))for(const spec of specs){
  const identity=comparisonIdentity(spec,source);if(!identity)continue;
  const member={...exnessInstrumentCatalog([spec],source)[0],contractSize:spec.contractSize??null,baseCurrency:spec.baseCurrency??null};
  if(!buckets.has(identity.key))buckets.set(identity.key,{identity,members:[]});
  buckets.get(identity.key)!.members.push(member);
 }
 const groups:ComparisonInstrument[]=[];
 for(const {identity,members} of buckets.values()){
  // Ambiguous alternatives within an account stay available as native contracts.
  const unique=members.filter(m=>members.filter(other=>other.source===m.source).length===1);
  if(unique.length<2)continue;
  const first=unique[0];
  groups.push({...first,id:identity.id,code:identity.code,comparison:true,members:unique,
   categoryLabel:({forex:'外汇',metal:'贵金属',crypto:'加密货币',index:'指数',energy:'能源',stock:'股票'} as Record<string,string>)[identity.family]??first.categoryLabel});
 }
 return groups.sort((a,b)=>a.code.localeCompare(b.code));
}
