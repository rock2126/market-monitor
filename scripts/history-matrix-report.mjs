import {readFile,writeFile} from 'node:fs/promises';
const report=JSON.parse(await readFile('evidence/history-matrix.json','utf8'));
if(!report.finishedAt||report.results.length!==132)throw Error('Matrix verification is not complete');
const ticks=JSON.parse(await readFile('evidence/history-tick-recheck.json','utf8'));
const direct=JSON.parse(await readFile('evidence/history-upstream-diagnostics.json','utf8'));
const names={exness:'Exness',honorpro:'HonorPro',lex:'LEX',vantage:'Vantage',xm:'XM',easymarkets:'easyMarkets'};
const seconds=ms=>(ms/1000).toFixed(2)+'s';
const cell=r=>r.outcome==='error'?`失败 ${seconds(r.ms)} (${r.code})`:r.outcome==='invalid'?`数据异常 ${seconds(r.ms)}`:`${seconds(r.ms)} / ${r.count}条`;
const lines=[
 '# 历史行情全周期生产复测',
 '',
 `站点：${report.base}`,
 '',
 `开始（UTC）：${report.startedAt}；完成（UTC）：${report.finishedAt}。`,
 '',
 '范围：6 个 MT5 来源各选择黄金原生合约，21 个页面 K 线周期 × 6 = 126 项，加上 6 项历史 Tick，共 132 项。每次最多 100 条；K 线读取最新窗口，Tick 从查询前 5 分钟开始。此报告覆盖全部周期，未遍历全部合约。',
 '',
 '通过生产网站 API 测量完整往返耗时，包含网络、合约目录查找、账户身份校验及上游历史读取；最多同时测试三个来源，同一来源的矩阵查询串行执行。耗时不等于纯 MetaApi 耗时，也不代表从未查询过的首次下载。',
 '',
 '校验：原生代码、UTC 时间、行数上限、OHLC 数值及高低范围、重复 K 线、上游返回的周期字段（如存在）；Tick 校验 Bid/Ask。少于 100 条或空数组单独记录，不据此认定全部历史可用。',
 '',
 '| 来源 | 原生合约 | 有数据的 K 线周期 | K 线耗时中位数 | 首轮最长 |',
 '| --- | --- | --- | --- | --- |',
 ...report.summary.map(s=>`| ${names[s.source]} | ${s.symbol} | ${s.candlesWithData}/21 | ${seconds(s.medianMs)} | ${seconds(s.maxMs)} |`),
 '',
 '## 全部周期（耗时 / 条数）',
 '',
 '| 周期 | '+report.sources.map(s=>names[s.id]).join(' | ')+' |',
 '| --- | '+report.sources.map(()=>'---').join(' | ')+' |',
 ...report.timeframes.map(frame=>'| '+frame+' | '+report.sources.map(source=>cell(report.results.find(r=>r.source===source.id&&r.timeframe===frame&&r.kind==='candles'))).join(' | ')+' |'),
 '',
 '## 异常和慢项再次查询',
 '',
 '重查超过 10 秒的慢项；同一来源、同一错误码先重查一个代表项，确认持续失败后不重复施压其他相同错误项。LEX 的 9 个长周期均已完成首轮查询，重查代表为 2 小时线。',
 '',
 '| 来源 | 周期 | 首轮 | 再次查询 |',
 '| --- | --- | --- | --- |',
 ...report.retries.map(r=>`| ${names[r.source]} | ${r.timeframe??'Tick'} | ${cell(report.results.find(p=>p.source===r.source&&p.kind===r.kind&&p.timeframe===r.timeframe))} | ${cell(r)} |`),
 '',
 '## 历史 Tick',
 '',
 '| 来源 | 最近 5 分钟起始窗口 | 不指定时间、取最新 |',
 '| --- | --- | --- |',
 ...report.sources.map(s=>{const r=report.results.find(r=>r.source===s.id&&r.kind==='ticks'),latest=ticks.results.find(r=>r.source===s.id);return `| ${names[s.id]} | HTTP ${r.status}，${r.count}条，${seconds(r.ms)} | HTTP ${latest.status}，${latest.count}条，${seconds(latest.ms)} |`;}),
 '',
 '空数组只表示上游本次未返回历史 Tick，不证明历史 Tick 已接通，也不等于实时推送 Tick 没有数据。',
 '',
 '## 绕过网站的上游耗时诊断',
 '',
 '在校验真实账户身份后，直接只读请求 MetaApi，历史读取超时上限设为 240 秒。与矩阵测试部分重叠，不作为独立速度基准。未修改账户设置、未交易、未启用付费功能。',
 '',
 '| 来源 | 周期 | 身份校验 | 上游历史请求 | 状态 | 返回条数 |',
 '| --- | --- | --- | --- | --- | --- |',
 ...direct.results.map(r=>`| ${names[r.source]} | ${r.timeframe} | ${seconds(r.identityMs)} | ${seconds(r.historyMs)} | HTTP ${r.status}${r.code?' / '+r.code:''} | ${r.count??'—'} |`),
 '',
 '网站后端当前历史读取超时为 60 秒。直接上游耗时超过 60 秒但最终成功的样本，证明该超时上限会截断部分可成功的请求；上游自身最终返回 504 的样本则不能归结为网站超时上限一个原因。',
 '',
 '官方也说明历史请求可能触发终端下载和处理大量数据，并可能超过默认 4 分钟超时：https://metaapi.cloud/docs/client/restApi/api/retrieveMarketData/readHistoricalTicks/ 。本次没有终端内部下载进度，不能把每项慢请求都确认为首次下载。',
 '',
 '原始数据：history-matrix.json、history-tick-recheck.json、history-upstream-diagnostics.json。可复跑命令：node scripts/verify-history-matrix.mjs；生成报告：node scripts/history-matrix-report.mjs。',
 ''
];
await writeFile('evidence/history-matrix.md',lines.join('\n'));
console.log('Wrote evidence/history-matrix.md');
