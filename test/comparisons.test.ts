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
