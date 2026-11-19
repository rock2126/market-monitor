export const days=['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'];
export const dayLabels=['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];
const calculations={FOREX:'外汇',FOREX_NO_LEVERAGE:'外汇（无杠杆）',FUTURES:'期货',CFD:'差价合约',CFDINDEX:'指数差价合约',CFDLEVERAGE:'差价合约（杠杆）',CFD_LEVERAGED:'差价合约（杠杆）',CFD_INDEX:'指数差价合约',EXCH_STOCKS:'交易所股票',EXCH_STOCKS_MOEX:'莫斯科交易所股票',EXCH_FUTURES:'交易所期货',EXCH_FUTURES_FORTS:'FORTS 期货',EXCH_BONDS:'交易所债券',EXCH_BONDS_MOEX:'莫斯科交易所债券',SERV_COLLATERAL:'抵押品',UNKNOWN:'未知'};
const swaps={DISABLED:'不收库存费',POINTS:'点模式',CURRENCY_SYMBOL:'基础货币',CURRENCY_MARGIN:'保证金货币',CURRENCY_DEPOSIT:'账户货币',INTEREST_CURRENT:'按当前价格计算年息',INTEREST_OPEN:'按开仓价格计算年息',REOPEN_CURRENT:'按收盘价重开',REOPEN_BID:'按买价重开'};
const executions={REQUEST:'请求执行',INSTANT:'即时执行',MARKET:'市价执行',EXCHANGE:'交易所执行'};
const fillings={FOK:'全部成交或取消（FOK）',IOC:'立即成交或取消（IOC）',BOC:'被动挂单（BOC）',RETURN:'剩余量继续挂单（RETURN）'};
export function attribute(row,key){
 const aliases={calculationMode:'priceCalculationMode',swapCalculationType:'swapMode'};
 return row[key]??row.raw?.[aliases[key]??key]??null;
}
export function calculationLabel(value){if(value==null)return '—';return calculations[String(value).replace(/^SYMBOL_CALC_MODE_/,'')]??String(value);}
export function swapLabel(value){if(value==null)return '—';return swaps[String(value).replace(/^SYMBOL_SWAP_MODE_/,'')]??String(value);}
export function dayLabel(value){if(value==null)return '—';if(value==='NONE')return '无';const index=days.indexOf(value==='THURDAY'?'THURSDAY':value);return dayLabels[index]??String(value);}
export function executionLabel(value){if(value==null)return '—';return executions[String(value).replace(/^SYMBOL_TRADE_EXECUTION_/,'')]??String(value);}
export function fillingLabel(value){if(value==null)return '—';return (Array.isArray(value)?value:[value]).map(v=>fillings[String(v).replace(/^(SYMBOL_FILLING_|ORDER_FILLING_)/,'')]??String(v)).join('、');}
export function swapRate(value,index){
 const day=days[index],rate=Array.isArray(value)?value[index]:value?.[day?.[0]+day?.slice(1).toLowerCase()];
 return Number.isFinite(rate)?String(rate):'—';}
export function sessionDay(value,index){
 const sessions=value?.[days[index]];
 if(!Array.isArray(sessions))return '—';
 if(!sessions.length)return '休市';
 return sessions.map(s=>`${s.from??'—'}–${s.to??'—'}`).join(' / ');
}
export function weeklyText(value,type){
 if(value==null)return '—';
 return days.map((_,index)=>`${dayLabels[index]} ${type==='swap'?swapRate(value,index):sessionDay(value,index)}`).join('\n');
}
export function formatAttribute(row,key){
 const value=attribute(row,key);
 if(key==='calculationMode')return calculationLabel(value);
 if(key==='swapCalculationType')return swapLabel(value);
 if(key==='swapRollover3Days')return dayLabel(value);
 if(key==='executionMode')return executionLabel(value);
 if(key==='fillingModes')return fillingLabel(value);
 if(key==='swapRates')return weeklyText(value,'swap');
 if(key==='quoteSessions'||key==='tradeSessions')return weeklyText(value,'session');
 return value;
}
const esc=value=>String(value??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function specificationTables(row){
 const rates=attribute(row,'swapRates'),quotes=attribute(row,'quoteSessions'),trades=attribute(row,'tradeSessions');
 const marginRows=[['市价买入','initialMarginBuyRate','maintenanceMarginBuyRate'],['市价卖出','initialMarginSellRate','maintenanceMarginSellRate']];
 const hasRates=marginRows.some(([,initial,maintenance])=>row[initial]!=null||row[maintenance]!=null);
 return `<h3>按星期库存费率</h3><p>以下为每日库存费倍率，0 表示该日倍率为零；— 表示来源未提供。</p><table><thead><tr><th>星期</th><th>库存费倍率</th></tr></thead><tbody>${days.map((_,i)=>`<tr><td>${dayLabels[i]}</td><td>${esc(swapRate(rates,i))}</td></tr>`).join('')}</tbody></table>
 <h3>报价与交易时段</h3><p>${row.sessionTimezone?`时区 ${esc(row.sessionTimezone)}；`:'按券商合约规格原样展示；'}一天内多个时段分别保留。</p><table><thead><tr><th>星期</th><th>报价时段</th><th>交易时段</th></tr></thead><tbody>${days.map((_,i)=>`<tr><td>${dayLabels[i]}</td><td>${esc(sessionDay(quotes,i))}</td><td>${esc(sessionDay(trades,i))}</td></tr>`).join('')}</tbody></table>
 <h3>保证金：各方向比例与每手金额</h3><p>${hasRates?'方向比例来自来源基础合约配置；按账户计算的每手金额未提供。':'当前来源未提供买入／卖出初始及维持保证金比例与按账户计算的每手金额。'}</p><table><thead><tr><th>方向</th><th>初始保证金比例</th><th>初始金额／手</th><th>维持保证金比例</th><th>维持金额／手</th></tr></thead><tbody>${marginRows.map(([label,initial,maintenance])=>`<tr><td>${label}</td><td>${esc(row[initial]??'未提供')}</td><td>未提供</td><td>${esc(row[maintenance]??'未提供')}</td><td>未提供</td></tr>`).join('')}</tbody></table><p>上方“初始／维持保证金”是合约的固定金额字段，不能替代方向比例。0 不表示实际保证金为零。</p>`;
}
