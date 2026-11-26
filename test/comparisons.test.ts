import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildComparisons,comparisonIdentity,displayComparisonAlertText,displayComparisonCode,displayComparisonId,displayComparisonText} from '../src/providers/comparison-model.ts';
const fx={symbol:'USDJPYm',digits:3,baseCurrency:'USD',profitCurrency:'JPY',contractSize:100000,path:'Standard\\Forex\\USDJPYm'};
const honor={...fx,symbol:'USDJPY.s',path:'Standard\\Forex\\Major\\USDJPY.s'};
test('all matching FX contracts share an identity without confusing currencies, units, sessions or expiries',()=>{
 const group=buildComparisons({exness:[fx],honorpro:[honor]})[0];
 assert.equal(group.code,'USDJPY');assert.equal(group.quoteCurrency,'JPY');assert.equal(group.members.length,2);
 assert.deepEqual(group.members.map(m=>m.nativeSymbol),['USDJPYm','USDJPY.s']);
 assert.equal(buildComparisons({exness:[fx],honorpro:[{...honor,profitCurrency:'USD'}]}).length,0);
 assert.equal(buildComparisons({exness:[fx],honorpro:[{...honor,expirationTime:'2027-01-01T00:00:00Z'}]}).length,0);
 assert.equal(buildComparisons({exness:[fx],honorpro:[{...honor,optionStrike:150}]}).length,0);
 assert.equal(buildComparisons({exness:[fx],honorpro:[{...honor,path:'Forex_Indicator'}]}).length,0);
 assert.equal(buildComparisons({exness:[fx],honorpro:[honor,{...honor,symbol:'USDJPY'}]}).length,0);
});
test('active brokers match verified cash aliases while futures, grams and 24-hour stocks stay separate',()=>{
 const gold={...fx,symbol:'XAUUSDm',baseCurrency:'XAU',profitCurrency:'USD',path:'Forex'};
 const groups=buildComparisons({exness:[gold],vantage:[{...gold,symbol:'XAUUSD',path:'Gold'}],lexapp:[{...gold,symbol:'XAUUSD',path:'Commodity\\Metals'}]});
 assert.equal(groups.find(g=>g.id==='XAUUSD')?.members.length,3);
 assert.ok(!groups.some(g=>g.members.some(m=>m.nativeSymbol==='GAUUSD_')));
 const cash={...fx,symbol:'USTECm',baseCurrency:'USD',profitCurrency:'USD',path:'Indices'};
 const indices=buildComparisons({exness:[cash],vantage:[{...cash,symbol:'NAS100'},{...cash,symbol:'NAS100ft'}]});
 assert.equal(indices.length,1);assert.equal(indices[0].members.length,2);
 const stock={...cash,symbol:'AAPLm',path:'Stocks'};
 const stocks=buildComparisons({exness:[stock],vantage:[{...stock,symbol:'AAPL'},{...stock,symbol:'AAPL.24H'}]});
 assert.equal(stocks.length,1);assert.equal(stocks[0].members.length,2);
 for(const source of ['vantage','lexapp'])assert.equal(comparisonIdentity({...fx,symbol:'EURUSD',baseCurrency:'EUR',profitCurrency:'USD'},source)?.code,'EURUSD');
});
test('known CFD aliases compare unit prices and preserve differing accounting bases and lot sizes',()=>{
 for(const [ex,hon,path,base,quote] of [
  ['USTEC','US100','Indices','USD','USD'],['STOXX50','ESX50','Indices','EUR','EUR'],
  ['XNGUSD','NATGAS','Energies','USD','USD'],['XPDUSD','XPDUSD','Metals','XPD','USD'],
  ['XRPUSD','XRPUSD','Cryptos','XRP','USD'],['USOIL','USOIL','Energies','USD','USD']
 ]){
  const groups=buildComparisons({exness:[{...fx,symbol:ex+'m',baseCurrency:base,profitCurrency:quote,contractSize:100,path}],honorpro:[{...honor,symbol:hon+'.s',baseCurrency:'USD',profitCurrency:quote,contractSize:1,path}]});
  assert.equal(groups.length,1,ex);assert.deepEqual(groups[0].members.map(m=>m.contractSize),[100,1]);
 }
 const metal={...fx,symbol:'XAUUSDm',baseCurrency:'XAU',profitCurrency:'USD',path:'Forex'};
 const regular={...metal,symbol:'XAUUSD.s',baseCurrency:'USD',path:'Metals'};
 const groups=buildComparisons({exness:[metal,{...metal,symbol:'XAUUSD247m'}],honorpro:[regular,{...regular,symbol:'XAUUSD24_7.s'}]});
 assert.equal(groups.length,2);assert.ok(groups.some(g=>g.id==='XAUUSD'));assert.ok(groups.some(g=>g.code==='XAUUSD247'));
 assert.notEqual(comparisonIdentity(regular,'honorpro')?.id,comparisonIdentity({...regular,symbol:'XAUEUR.s',profitCurrency:'EUR'},'honorpro')?.id);
 assert.equal(comparisonIdentity({...regular,baseCurrency:'WRONG'},'honorpro'),null);
});
test('HonorPro -f symbols participate in cross-source comparisons',()=>{
 const vantage={symbol:'XAUUSD',digits:2,baseCurrency:'USD',profitCurrency:'USD',contractSize:100,path:'Gold'};
 const honor={...vantage,symbol:'XAUUSD-f',path:'Fixed\\Metals'};
 const groups=buildComparisons({vantage:[vantage],honorpro:[honor]});
 assert.equal(groups.length,1);assert.equal(groups[0].id,'XAUUSD');
 assert.deepEqual(groups[0].members.map(m=>m.nativeSymbol).sort(),['XAUUSD','XAUUSD-f']);
});

test('comparison IDs are safe and readable in status text, including repeated encoding',()=>{
 const id='compare:%5B%22metal%22%2C%22XPDUSD%22%2C%22USD%22%2Cnull%2Cnull%5D';
 assert.equal(displayComparisonId(id),'XPDUSD · 贵金属 · USD');
 assert.equal(displayComparisonCode(id),'XPDUSD');
 assert.equal(displayComparisonText(`仅有历史报价：${id}`),'仅有历史报价：XPDUSD');
 const twice='compare:'+encodeURIComponent(id.slice('compare:'.length));
 assert.equal(displayComparisonId(twice),'XPDUSD · 贵金属 · USD');
 assert.equal(displayComparisonText(`等待：${twice}`,true),'等待：XPDUSD · 贵金属 · USD');
 const option='compare:'+encodeURIComponent(JSON.stringify(['index','SPXUSD','USD','2027-01-01',5000]));
 assert.equal(displayComparisonAlertText(option),'SPXUSD · 到期 2027-01-01 · 行权价 5000');
 assert.equal(displayComparisonText('compare:%E0%A4%A'), '未知品种');
 assert.equal(displayComparisonText('compare:%5Bnot-json%5D'), '未知品种');
 assert.equal(displayComparisonText('普通状态文本'),'普通状态文本');
});
