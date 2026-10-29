const sourceName=id=>configSourceNames[id]||id;
let configSourceNames={};
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function initInstrumentPicker(config,onSelect){
 configSourceNames=Object.fromEntries(config.sources.map(s=>[s.id,s.name]));
 let symbols=[],instruments=[],comparisons=[],items=new Map(),comparisonSymbols=new Set(),aliases=new Map();
 function applyConfig(data){
  instruments=data.instruments??[];comparisons=data.comparisons??[];
  items=new Map([...instruments,...comparisons].map(i=>[i.id,i]));
  comparisonSymbols=new Set(comparisons.map(i=>i.id));
  aliases=new Map(comparisons.flatMap(c=>c.members.map(m=>[m.id,c.id])));
  symbols=[...new Set(data.symbols.map(id=>aliases.get(id)??id))];
 }
 applyConfig(config);
 const selection=()=>({instrument:items.get(selected),comparison:comparisonSymbols.has(selected)});
 let selected=localStorage.getItem('symbol')||config.defaults?.symbol||symbols[0];
 selected=aliases.get(selected)??selected;
 if(!symbols.includes(selected))selected=config.defaults?.symbol||symbols[0];
 function renderOptions(){
  const query=$('symbol-search').value.trim().toLowerCase(),category=$('symbol-category').value;
  const matches=symbols.filter(id=>{const i=items.get(id);return (!category||(i?.categoryLabel??'其他来源')===category)&&[id,i?.code,i?.nativeSymbol,i?.name,...(i?.members??[]).flatMap(m=>[m.nativeSymbol,m.name,sourceName(m.source)])].join(' ').toLowerCase().includes(query);});
  const groups=new Map();
  for(const id of matches){const i=items.get(id),group=i?.categoryLabel??'其他来源';if(!groups.has(group))groups.set(group,[]);groups.get(group).push(id);}
  const option=id=>{const i=items.get(id);return `<option value="${esc(id)}">${esc(i?(comparisonSymbols.has(id)?`跨源比价 · ${i.code} · ${i.members.map(m=>sourceName(m.source)).join(' / ')}`:`${sourceName(i.source)} · ${i.nativeSymbol} · ${i.name} · ${i.tradeModeLabel}`):id)}</option>`;};
  $('symbol').innerHTML=(!matches.includes(selected)?`<optgroup label="当前品种">${option(selected)}</optgroup>`:'')+[...groups].map(([group,ids])=>`<optgroup label="${esc(group)}">${ids.map(option).join('')}</optgroup>`).join('');
  $('symbol').value=selected;
  $('symbol-summary').textContent=`MT5 ${instruments.length} 个合约 · 跨源比价 ${comparisons.length} 组 · 当前筛选 ${matches.length} 个`;
 }
 function renderCategories(){
  const current=$('symbol-category').value;
  const counts=new Map();for(const i of symbols.map(id=>items.get(id)).filter(Boolean))counts.set(i.categoryLabel,(counts.get(i.categoryLabel)??0)+1);
  $('symbol-category').innerHTML='<option value="">全部分类</option>'+[...counts].sort(([a],[b])=>a.localeCompare(b)).map(([label,count])=>`<option value="${esc(label)}">${esc(label)} (${count})</option>`).join('')+'<option value="其他来源">其他来源</option>';
  if([...counts.keys(),'其他来源'].includes(current))$('symbol-category').value=current;
 }
 function detail(message){
  const i=items.get(selected);
  if(i?.comparison){
   const contracts=i.members.map(m=>`${sourceName(m.source)} / ${m.nativeSymbol}（每手 ${m.contractSize??'—'}）`).join('；');
   $('symbol-detail').textContent=`跨源比价 · ${i.code} · ${i.categoryLabel} · 计价 ${i.quoteCurrency} · ${contracts} · ${message||'等待读取'}`;
  }else $('symbol-detail').textContent=i?[sourceName(i.source),`${i.nativeSymbol} · ${i.name}`,i.categoryLabel,i.quoteCurrency?`盈利币种 ${i.quoteCurrency}`:'盈利币种未提供',i.tradeModeLabel,'单源行情：其他账户暂未发现可匹配合约',message].filter(Boolean).join(' · '):'该品种暂无已接入的 MT5 合约';
 }
 async function status(renew=false){
  const id=selected;if(!items.has(id)){detail();return;}
  try{
   const response=await fetch(renew?'/api/watch':'/api/quote-status?symbol='+encodeURIComponent(id),renew?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol:id})}:{cache:'no-store'});
   if(!response.ok)throw Error('状态读取失败');const data=await response.json();
   if(id===selected)detail(data.message||'等待报价');
  }catch{if(id===selected)detail('报价状态读取失败，稍后重试');}
 }
 $('symbol').onchange=()=>{selected=$('symbol').value;localStorage.setItem('symbol',selected);detail('正在读取报价');status(true);onSelect(selection());};
 $('symbol-search').oninput=renderOptions;$('symbol-category').onchange=renderOptions;
 renderCategories();renderOptions();detail('正在读取报价');status(true);onSelect(selection());
 setInterval(()=>status(true),30000);setInterval(()=>status(false),5000);
 setInterval(async()=>{
  try{const r=await fetch('/api/config');if(!r.ok)return;const data=await r.json(),previousSelection=JSON.stringify(selection());applyConfig(data);
   const previous=selected;selected=aliases.get(selected)??selected;if(!symbols.includes(selected))selected=data.defaults?.symbol||symbols[0];const changed=previous!==selected||previousSelection!==JSON.stringify(selection());
   renderCategories();renderOptions();if(changed){status(true);onSelect(selection());}
  }catch{}
 },60000);
}
