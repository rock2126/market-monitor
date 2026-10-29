import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildComparisons,comparisonIdentity} from '../src/providers/comparison-model.ts';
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
test('new brokers match verified cash aliases while futures, grams, 24-hour stocks and currencies stay separate',()=>{
 const gold={...fx,symbol:'XAUUSDm',baseCurrency:'XAU',profitCurrency:'USD',path:'Forex'};
 const groups=buildComparisons({exness:[gold],xm:[{...gold,symbol:'GOLD_',baseCurrency:'USD',path:'Derivatives\\SpotMetals_'},{...gold,symbol:'GAUUSD_',baseCurrency:'USD',path:'Derivatives\\SpotMetals_'}],vantage:[{...gold,symbol:'XAUUSD',path:'Gold'}],lex:[{...gold,symbol:'XAUUSD',path:'Commodity\\Metals'}],easymarkets:[{...gold,symbol:'XAUUSD',path:'Metals'}]});
 assert.equal(groups.find(g=>g.id==='XAUUSD')?.members.length,5);
 assert.ok(!groups.some(g=>g.members.some(m=>m.nativeSymbol==='GAUUSD_')));
 const cash={...fx,symbol:'USTECm',baseCurrency:'USD',profitCurrency:'USD',path:'Indices'};
 const indices=buildComparisons({exness:[cash],xm:[{...cash,symbol:'US100Cash'},{...cash,symbol:'US100-DEC26',expirationTime:'2026-12-01T00:00:00Z'}],vantage:[{...cash,symbol:'NAS100'},{...cash,symbol:'NAS100ft'}],easymarkets:[{...cash,symbol:'NDQUSDc'},{...cash,symbol:'NDQUSD'}]});
 assert.equal(indices.length,1);assert.equal(indices[0].members.length,4);
 const stock={...cash,symbol:'AAPLm',path:'Stocks'};
 const stocks=buildComparisons({exness:[stock],vantage:[{...stock,symbol:'AAPL'},{...stock,symbol:'AAPL.24H'}],easymarkets:[{...stock,symbol:'APLUSD',path:'Shares'}]});
 assert.equal(stocks.length,1);assert.equal(stocks[0].members.length,3);
 for(const source of ['vantage','xm','lex','easymarkets'])assert.equal(comparisonIdentity({...fx,symbol:'EURUSD',baseCurrency:'EUR',profitCurrency:'USD'},source)?.code,'EURUSD');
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
