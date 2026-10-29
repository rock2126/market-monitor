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
 xm:{GOLD_:'XAUUSD','GOLD24-7_':'XAUUSD247',SILVER_:'XAGUSD',XAUCNH_:'XAUCNH',XAUEUR_:'XAUEUR',XAUJPY_:'XAUJPY',XPDUSD_:'XPDUSD',XPTUSD_:'XPTUSD',AUS200CASH:'AUS200',CA60CASH:'CA60',CHN50CASH:'CHINA50',CHINAHCASH:'CHINAH',EU50CASH:'STOXX50',FRA40CASH:'FR40',GER40CASH:'DE40',HK50CASH:'HK50',IT40CASH:'IT40',JP225CASH:'JP225',NETH25CASH:'NETH25',NGASCASH:'XNGUSD',OILCASH:'USOIL',BRENTCASH:'UKOIL',SA40CASH:'SA40',SWI20CASH:'SWI20',SPAINCASH:'ESP35',UK100CASH:'UK100',US100CASH:'USTEC',US2000CASH:'US2000',US30CASH:'US30',US400CASH:'US400',US500CASH:'US500',USFANGCASH:'USFANG'},
 vantage:{NAS100:'USTEC',DJ30:'US30',SP500:'US500',GER40:'DE40',FRA40:'FR40',EU50:'STOXX50',ES35:'ESP35',SPI200:'AUS200',UKOUSD:'UKOIL',USOUSD:'USOIL',AMAZON:'AMZN'},
 lex:{FRA40:'FR40'},
 lexapp:{FRA40:'FR40'},
 easymarkets:{ASXAUDC:'AUS200',CNXUSDC:'CHINA50',CACEUR:'FR40',DAXEURC:'DE40',DOWUSDC:'US30',ESCEURC:'ESP35',ESXEURC:'STOXX50',FTSGBPC:'UK100',HSXHKDC:'HK50',MIBEUR:'IT40',NDQUSDC:'USTEC',NKIJPYC:'JP225',RUSUSDC:'US2000',SPIUSDC:'US500',SWICHFC:'SWI20',AMZUSD:'AMZN',APLUSD:'AAPL',ATTUSD:'T',BABUSD:'BABA',BNGUSD:'BA',CCAUSD:'KO',CSCUSD:'CSCO',CVXUSD:'CVX',DISUSD:'DIS',EXOUSD:'XOM',FBKUSD:'META',FRDUSD:'F',INTUSD:'INTC',JNJUSD:'JNJ',JPMUSD:'JPM',MACUSD:'MA',MCDUSD:'MCD',MSFUSD:'MSFT',NFXUSD:'NFLX',NIOUSD:'NIO',NKEUSD:'NKE',NVDUSD:'NVDA',PFEUSD:'PFE',PNGUSD:'PG',TSLUSD:'TSLA',UBEUSD:'UBER',VSAUSD:'V'}
};
const legacy=new Set(['BTCUSD','ETHUSD','XAUUSD','EURUSD']);

// Strip only the suffix used by each configured broker. Session variants, expiry
// and quote currencies are part of identity; lot size is not a price multiplier.
export function comparisonIdentity(spec:MetaApiSpecification,source:string){
 let root=source==='honorpro'?spec.symbol.replace(/\.s$/,''):source==='exness'?spec.symbol.replace(/m$/,''):spec.symbol;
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
