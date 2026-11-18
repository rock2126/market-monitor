// Explicit test-only fixture; never run against production or the normal preview instance.
const base=process.env.TEST_URL||'http://localhost:8788';
if(!/^http:\/\/(localhost|127\.0\.0\.1):8788$/.test(base))throw Error('Fixtures are restricted to local test port 8788');
const headers={'Authorization':`Bearer ${process.env.TEST_TOKEN||'local-integration-test'}`,'Content-Type':'application/json'};
const now=Date.now(), sources=['binance','bybit','chuangfu','vantage','pyth'];
const ticks=sources.flatMap((source,j)=>Array.from({length:100},(_,i)=>{const bid=80000+j*12+Math.sin(i/11)*15+i*.15;return {source,symbol:'BTCUSDT',bid,ask:bid+(j+1)*.01,point:.01,time:now-(99-i)*100,eventId:`fixture-${now}-${i}`};}));
for(let i=0;i<ticks.length;i+=200){const r=await fetch(base+'/api/ingest',{method:'POST',headers,body:JSON.stringify(ticks.slice(i,i+200))});if(!r.ok)throw Error(await r.text());}
await fetch(base+'/api/contracts/ingest',{method:'POST',headers,body:JSON.stringify({source:'bybit',contracts:[{symbol:'BTCUSDT',name:'[验收测试数据] BTC',category:'加密',contractSize:1,currencyBase:'BTC',currencyProfit:'USDT',currencyMargin:'USDT',digits:2,volumeMin:.01,volumeMax:5,volumeStep:.01,stopsLevel:200,swapLong:-1.2,swapShort:.5,raw:{fixture:true,description:'explicitly synthetic test fixture'}}]})});
console.log('Seeded explicit synthetic UI fixtures on isolated local test instance');
