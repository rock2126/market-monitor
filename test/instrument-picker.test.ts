import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
test('a saved native selection and either broker suffix open the same comparison; unmatched contracts remain single source',async()=>{
 const elements=Object.fromEntries(['symbol','symbol-search','symbol-category','symbol-summary','symbol-detail','symbol-loading'].map(id=>[id,{value:'',innerHTML:'',textContent:''}])) as Record<string,any>;
 const storage=new Map([['symbol','honorpro:USDJPY.s']]),selected:any[]=[],intervals:Function[]=[];let refreshed:any;
 const context=vm.createContext({setTimeout,clearTimeout,requestAnimationFrame:(callback:Function)=>setTimeout(callback,0),cancelAnimationFrame:clearTimeout,document:{getElementById:(id:string)=>elements[id]},localStorage:{getItem:(key:string)=>storage.get(key),setItem:(key:string,value:string)=>storage.set(key,value)},setInterval:(callback:Function)=>{intervals.push(callback);return 0;},fetch:async(route:string)=>({ok:true,json:async()=>route==='/api/config'?refreshed:{message:'已连接'}}),Map,Set});
 const source=await readFile(new URL('../public/instrument-picker.js',import.meta.url),'utf8');
 vm.runInContext(source.replace('export function initInstrumentPicker','function initInstrumentPicker')+';globalThis.initPicker=initInstrumentPicker;',context);
 const ex={id:'USDJPYm',nativeSymbol:'USDJPYm',source:'exness',name:'US Dollar vs Japanese Yen',quoteCurrency:'JPY',categoryLabel:'外汇'},hon={...ex,id:'honorpro:USDJPY.s',nativeSymbol:'USDJPY.s',source:'honorpro'},single={...hon,id:'honorpro:UNIQUE.s',nativeSymbol:'UNIQUE.s',name:'Unique'};
 const group={...ex,id:'compare:yen',code:'USDJPY',comparison:true,members:[ex,hon]};
 const initial={sources:[{id:'exness',name:'Exness'},{id:'honorpro',name:'HonorPro'}],symbols:[ex.id,hon.id,single.id,group.id],instruments:[ex,hon,single],comparisons:[group]};context.initPicker(initial,(s:any)=>selected.push(s));
 assert.equal(elements.symbol.value,group.id);assert.equal(selected[0].comparison,true);assert.match(elements['symbol-detail'].textContent,/USDJPYm.*USDJPY.s/);
 for(const query of ['USDJPY.s','USDJPYm']){elements['symbol-search'].value=query;elements['symbol-search'].oninput();assert.equal(elements['symbol-loading'].hidden,false);await new Promise(resolve=>setTimeout(resolve,150));assert.match(elements.symbol.innerHTML,/跨源比价.*USDJPY/);assert.ok(!elements.symbol.innerHTML.includes('UNIQUE.s'));}
 elements.symbol.value=single.id;elements.symbol.onchange();assert.equal(selected.at(-1).comparison,false);assert.equal(selected.at(-1).instrument.source,'honorpro');
 elements.symbol.value=group.id;elements.symbol.onchange();
 refreshed={...initial,comparisons:[{...group,members:[ex,hon,{...ex,id:'vantage:USDJPY',nativeSymbol:'USDJPY',source:'vantage'}]}]};
 await intervals.at(-1)!();
 assert.equal(selected.at(-1).instrument.members.length,3,'New comparison members must refresh source availability even when the selected id stays the same');
 const large=Array.from({length:12598},(_,i)=>({...ex,id:'vantage:CODE'+i,nativeSymbol:'CODE'+i,name:'Contract '+i,source:'vantage'}));
 storage.set('symbol',large.at(-1)!.id);elements['symbol-search'].value='';
 context.initPicker({sources:[{id:'vantage',name:'Vantage'}],symbols:large.map(i=>i.id),instruments:large,comparisons:[]},()=>{});
 assert.equal(elements.symbol.value,large.at(-1)!.id,'Saved contracts beyond the initial menu remain selected');
 assert.ok((elements.symbol.innerHTML.match(/<option /g)??[]).length<=202,'Large catalog must not create thousands of native options');
 elements['symbol-search'].value='CODE12597';elements['symbol-search'].oninput();await new Promise(resolve=>setTimeout(resolve,150));
 assert.match(elements.symbol.innerHTML,/CODE12597/);assert.ok(!elements.symbol.innerHTML.includes('CODE12596'),'Search must cover the entire catalog beyond the first menu page');
 assert.equal(elements['symbol-loading'].hidden,true);assert.equal(elements.symbol.disabled,false);
});
