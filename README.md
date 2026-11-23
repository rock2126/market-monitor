# Market Monitor · 多源比价与合约属性总览

当前 `wrangler.jsonc` 的来源目录为 HonorPro、Lex App ws、Vantage、Bybit；目录配置不等于各来源已在线并持续推送。LEX MT5、Exness 和 easyMarkets 已从当前来源目录移除。历史验收记录见 AUDIT.md，不代表当前来源或线上运行状态。来源未提供的合约字段保持空值，不补造数据。

独立工程，不依赖父目录的 Java 服务或前端。当前页面包括：

- `/`：多源报价表、选择品种和主源、Bid / 中间价偏离（bps）、点差（points）、采集耗时、最后报价、停价秒数、最近 100 条多源叠加图、悬浮报价、tick 列表、暂停列表和 CSV 导出。
- `/contracts.html`：各源全部合约属性聚合、来源 / 代码 / 名称筛选、分页、导出、同步任务、详情与完整原始字段。
- `/portal.html#history`：按来源和原生品种查询历史 K 线与 Tick；`#alerts` 查看告警状态、事件和回放。
- 无模拟行情。未连接来源显示 `—`。主源无报价时不计算偏离。主表的交互偏离只展示；服务端另有下面的 Lex App 专项告警。

## 当前告警规则

`wrangler.jsonc` 启用 Lex App ws 专项 Lark 告警，默认监控其活跃品种，每 5 秒检查一次。Lex App 与新鲜的同品种参考源报价时间差不超过 1 秒、其中间价偏离严格超过 10 BPS，或 Lex App Bid/Ask 已超过 10 秒不变且新鲜参考源在最近 10 秒变价，持续异常 30 秒后触发。缺少有效对照、休市、禁用品种和中断的观测不会作为异常确认；每项恢复需连续正常 120 秒，同品种事件还有 15 分钟静默确认窗口。发送须另行配置 `LARK_WEBHOOK_URL` secret；配置启用不证明生产通知已送达。

## 本地运行

需要 Node.js 22+、npm；Terminal 采集需 Windows、Python 3.10+ 和安装好的 MT5。

```bash
cd /Users/a1/trade/market-monitor
npm ci
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars，设置 INGEST_TOKEN
npm run dev
```

打开 http://localhost:8787 和 http://localhost:8787/contracts.html 。

`wrangler.jsonc` 的 `SOURCES` 是来源目录，`SYMBOLS` 是行情对比的统一品种目录。
合约总览不受 `SYMBOLS` 限制，读取全部品种。合约按 `source + 原生 symbol` 唯一，不把不同来源的同名品种合并成一条。

## Cloudflare 部署

```bash
npx wrangler login
npx wrangler secret put INGEST_TOKEN
npm run deploy
```

部署按 `wrangler.jsonc` 的迁移建立 SQLite Durable Object 类（报价、合约、来源及告警等），无外部数据库依赖。已有迁移不可删除。静态资源、API、WebSocket 同域。
部署后将采集配置的 `workerUrl` 改为部署返回的 HTTPS 地址，采集环境变量 `INGEST_TOKEN` 与 Worker secret 一致。MT5 密码只在采集主机环境变量中设置，不上传到 Cloudflare。

`.dev.vars` 如存在，仅为本地集成测试令牌，生产环境需独立设置。只读页面默认可访问；内部使用可在域名前配置 Cloudflare Access。若采集端经过 Access，需自行补充服务认证头，不能只使用本项目 Bearer token。

## 接入结构

```text
Windows MT5 Terminal → MetaTrader5 Python ─┐
                                         ├→ HTTPS ingest → Worker → SQLite Durable Object → WebSocket → 网页
MT5 HTTP 网关 → Python HTTP 采集端 ────────┘
```

Workers 无法加载 Windows DLL / 运行 MT5 Terminal，Terminal API 必须通过 Windows 采集端桥接。HTTP 模式可在能访问网关的 Python 主机运行。私网网关无须暴露到公网，采集端主动推送。

### Terminal API

```powershell
cd collector
py -m pip install -r requirements-terminal.txt
Copy-Item config.example.json config.json
$env:INGEST_TOKEN = "与 Worker 相同的令牌"
py bridge.py config.json
```

编辑 `config.json`，只保留实际使用的来源。每来源对应独立 MT5 安装路径和进程，避免 Python MT5 全局连接切换串源。已登录终端可只配置 `terminalPath`；自动登录时额外配置：

```json
{"login":123456,"server":"Broker-Demo","passwordEnv":"BYBIT_MT5_PASSWORD"}
```

密码设在 Windows 环境变量 `BYBIT_MT5_PASSWORD` 中。
`symbols` 是 `统一品种 → 源端原生品种` 映射。对比 BTCUSD 与 BTCUSDT 前需确认经济含义可比，系统不自动转换 USD/USDT 汇率。

Terminal 使用 `copy_ticks_from` 增量读取，每品种每轮最多 2000 条，失败时回退游标重试，服务端去重。高吞吐来源需缩短轮询或拆分采集主机。

### HTTP API

示例 `type: "http"` 适配工作区《MT5 Internal API 接口文档》的真实协议：

- `POST /api/v1/manager/queries`，`operation: TICK`，传 `login`、原生 `symbol`。
- 读取 `Bid`、`Ask`、UTC `SourceTimeMsc`。
- `GET /api/v1/symbols` 获取目录；逐品种以 `operation: SYMBOL` 和配置的 `group` 获取生效规格。
- SDK `VolumeMin / VolumeMax / VolumeStep` 除以 10000 转为手数；Terminal 返回的手数不缩放。
- 可配置 `apiTokenEnv` 指向上游 Bearer token 的环境变量名。

这不是通用的券商 Web API SDK，其他券商或 MetaQuotes 授权 Web API 需要新增适配器，或直接使用下方 ingest 协议。HTTP `TICK` 轮询只能获取查询时最新报价，不保证捕获查询间的每条市场 tick。

工作区 HTTP `SYMBOL` 输出不含盈利 / 保证金币种与 swap，缺失字段显示 `—`，不会推断。取得完整属性需使用 Terminal 模式或扩展上游网关。所有上游返回字段均保留在 `raw` 中。

### 主表覆盖与合约同步

各来源配置支持 `overrides`，按原生代码覆盖主表信息：

```json
{"overrides":{"BTCUSD":{"name":"比特币","category":"加密","stopsLevel":200}}}
```

可覆盖 `name, category, stopsLevel, volumeMin, volumeMax, volumeStep, swapLong, swapShort`。表格展示覆盖值，原始值保留在 `raw`，覆盖记录在 `masterOverride`。当前使用独立配置主表，未假设已有 Mullet 数据库权限；Mullet 可通过标准合约接口接入，或通过自有适配器生成 overrides。

页面同步需输入采集管理令牌，仅留在当前页面内存。服务端持久化按来源任务；采集端轮询、执行并成功上传后按任务 ID 确认。同一来源的新任务替换旧待执行任务，离线来源任务保留。

启动时及默认每小时同步全部合约，全量快照会移除已下架品种。筛选同步只更新筛选合约，保留其他缓存；采集端仍会读取完整目录后再合并。合约同步在后台线程执行，避免大型 HTTP 目录逐项查询阻塞报价采集；Terminal API 调用通过锁串行访问，独立来源仍使用独立进程。

## 标准接入 API

FIX / WS / Mullet 等可转换为以下协议。原型中的来源名称只是目录，未配置的来源不代表已经连接。
所有写入、任务读取 / 确认需要 `Authorization: Bearer <INGEST_TOKEN>`。

`POST /api/ingest`，每批 1–200 条，最多 128 KiB：

```json
[{"source":"bybit","symbol":"BTCUSDT","bid":80000.01,"ask":80001.01,"point":0.01,"time":1793145600000,"latencyMs":12}]
```

`time` 为最近 24 小时以内 UTC Unix 毫秒，不能传 MT5 服务器本地墙钟。`latencyMs` 可选，表示采集 API 耗时，不保证等于跨源网络延迟。停价时间按报价时间计算，重推旧报价不会刷新计时。图表按各源时间戳对齐。

`POST /api/contracts/ingest`，单源完整快照，最多 20000 条 / 8 MB：

```json
{"source":"bybit","contracts":[{"symbol":"BTCUSD","name":"比特币","category":"加密","contractSize":1,"currencyBase":"BTC","currencyProfit":"USD","currencyMargin":"USD","digits":2,"point":0.01,"volumeMin":0.01,"volumeMax":5,"volumeStep":0.01,"stopsLevel":200,"swapLong":-1.2,"swapShort":0.5,"raw":{}}]}
```

只读：`GET /api/config`、`GET /api/snapshot?symbol=BTCUSDT`、WebSocket `/api/stream?symbol=BTCUSDT`、`GET /api/contracts?source=bybit&q=BTC&limit=100&offset=0`。

同步：`POST /api/contracts/sync`（`{sources:["bybit"],symbols:[]}`，空品种为全量）、`GET /api/contracts/jobs`、`POST /api/contracts/ack`（`{source:"bybit",id:"任务ID"}`）。

每品种每源持久化最近 500 条 tick，图表展示最近 100 条，不是无限历史归档。合约每页 100 条，CSV 导出当前筛选最多 20000 条。

## 验证

```bash
npm run check
npm test
python3 -m unittest discover -s collector -p 'test_*.py'
# 先启动 npm run dev 并配置本地测试令牌：
TEST_TOKEN=你的本地令牌 node test/integration.mjs
npx wrangler deploy --dry-run
```

集成测试会写入 tick / 合约 / 同步任务，只能针对独立本地测试实例，不要指向生产。

### 当前来源与账户替换

2026-11-18 已移除 LEX MT5 的运行入口、专用别名、账户创建及目录脚本支持，并清理本地登录配置。独立的 Lex App ws 保留。`METAAPI_ACCOUNT_OVERRIDES_JSON` 用于替换单个活动账户；替换后采集和目录实例按账户隔离。当前源码允许 HonorPro、Vantage、Bybit 作为 MT5 来源解析账户配置，但目录中有来源不保证对应账户已连接；旧注册表中的已移除来源不能恢复。当前来源名单会随快照和 WebSocket 请求传入行情存储，避免已有实例返回移除来源的旧报价。历史验收文档与证据保留当时结果。

### 仅添加 MetaApi 交易账户

将已授权的登录配置放入 `.private/<来源>.json`（login / server / password），执行：

```bash
node scripts/setup-metaapi.mjs --source vantage --provision-only
node scripts/setup-metaapi.mjs --source top1 --provision-only
```

此模式复用相同登录及服务器的现有 MT5 账户，保存独立私密连接文件，不改监控站点的账户注册表。新账户沿用 cloud-g2 / high reliability / 1 槽 / 2.5 秒默认配置；不自动升级实时行情资源。服务器认证、服务器不存在、资源不足分别报告固定错误，不打印上游私密响应。异步检测返回 pending 时，保留原事务 ID，用相同命令继续。

账户文件可以使用 MT5 投资者只读密码；实际只读权限以终端返回的 investorMode / tradeAllowed 核验，不通过交易请求试验。


## 历史验收记录：新来源加入监控（2026-10-29）

以下 2026-10-29 的来源、账户数量、菜单与通用告警描述仅为当时验收记录；当前行为以本文开头的源码和 `wrangler.jsonc` 配置说明为准，不应据此判断线上状态。

生产 https://market-monitor.chenwei1996.com 的多源比价与合约属性均启用六个账户：Exness 355、HonorPro 63、Vantage 1415、XM 207、LEX 10254、easyMarkets 145，共 12439 个原生合约及 315 个比价组。TOP1 因 E_AUTH 尚未创建成功。所有目录条目可单独查看；跨源匹配需满足代码或核验别名、币种、到期和变体规则，同一账户出现歧义时保留原生条目。

新增账户连接信息已纳入私密 METAAPI_ACCOUNTS_JSON，SOURCES 中 metaApi=true 的来源在两页自动生成状态面板。行情使用源端 WebSocket；LEX 已观察到外部配置为 4 槽 / interval=0，Vantage / XM / easyMarkets 仍为 1 槽 / 2.5 秒。没有自动增加收费资源。

首次大目录可用只读流式快照导入，无需等待逐品种 REST 请求：

```bash
node --experimental-strip-types scripts/capture-metaapi-catalog.mjs vantage
node scripts/import-metaapi-catalog.mjs vantage
node --experimental-strip-types scripts/verify-metaapi-source.mjs vantage
```

当前目录快照脚本仅支持 Vantage。采集器先核验终端身份，只保存合约规格，不保存资金、持仓或历史交易。导入使用管理令牌，分批暂存、完整后统一发布；失败时保留已有可用目录。SQLite 目录分页保存，大批属性响应分段输出；后续后台同步仍支持完整 / 筛选任务与进度。生产存储类通过 v8 rename 迁移保留旧数据，不能删除已有 migration。

验收 evidence/expanded-sources-live.json：四家全部 12021 个新增合约的标准化字段及 raw 规格与真实快照一致；黄金、USDJPY、USDCAD 六源新推送通过。315 组并未逐组全量核验当前报价时效。截图 evidence/expanded-sources-comparison.png、expanded-sources-lex-contract.png。


## Lex App ws 与菜单加载优化（2026-10-29）

新增独立来源 `lexapp` / **Lex App ws**，当前作为独立行情源保留。最初接入的是 App 测试环境；当前 Worker 配置按 `trade-app/apps/web/.env.prod` 使用生产 API `https://trader-app.lexmarkets.com` 和行情 WSS `wss://trader-market-wss.lexmarkets.com/ws/v1/market`。仅调用品种目录、公开详情、一次性 ws-ticket 和 TICKER 订阅，不调用账户或交易接口。生产匿名访问仍需线上验证。

159 个 App 合约全部发布，158 个纳入跨源组，另 1 个保留单源。合计 12598 原生合约、428 比价组。按真实 instrumentId 订阅，连接复用、PING、租约续订、断线重取 Ticket；报价直接推送到现有浏览器流，不用 REST 定时取价。源端 TICKER 是约 250ms 合并的显示行情，不能称为每个原生 tick 无损流；源端 `stale` / `marketStatus=STALE` 如实保留并排除偏离计算，不能改时间戳伪装为新鲜报价。当前实际消息没有 epoch/sequence，存在时才校验。

属性保留原始十进制值和全部公开详情；展示真实交易时段（Etc/UTC）、库存费每日倍率、买卖方向初始/维持保证金比例。上游未提供的 MT5 执行/报价时段、账户每手金额等保持未提供。`wrangler.jsonc` 的 v9 增加独立 App SQLite Durable Objects；不删旧迁移。

菜单性能：合约页用 `/api/config?view=summary` 并行读取首屏属性，不再下载完整品种搜索索引。页面导航/筛选显示加载转圈；过期请求取消，后台刷新不打断手动筛选。品种菜单最多创建 200 项，预先建立全目录搜索索引，搜索/分类仍覆盖全部合约，保存的当前品种不会因分页消失。Tick 默认显示最近 300 行，可切换 100 / 全部；内存每源保留 500 条，CSV 仍导出当前来源筛选下全部保留记录。页面绘制最多每秒 10 次合并处理，上游订阅和 Tick 存储仍由消息即时驱动。

验证：`npm run check`、28 个 Node 测试、`npm run test:metaapi`、`npm run test:lexapp` 通过。真实对账脚本 `node --experimental-strip-types scripts/verify-lexapp.mjs` 对 App 目录、字段和四品种浏览器新推送逐字段核验。结果 `evidence/lex-app-live-verification.json`；菜单数据量/耗时 `evidence/menu-performance.json`。最终版本与界面验收见 AUDIT.md。


## 账户工作台与 Lark 报警（2026-10-29）

当前侧栏保留多源比价、合约属性、账户概览、历史行情、费用账单、报警中心。按用户最终要求仅移除交易统计入口，其旧 hash 回到账户概览。MetaStats 未开通，没有调用 enable-account-features 或修改资源槽。账户与账单查询接口已接入并核验，费用账单菜单保留。

按用户明确要求，生产 `PORTAL_PUBLIC_READ=true`，工作台直接打开、不要求口令；服务端 MetaApi Token 和账户注册表仍在 Cloudflare secrets。此模式允许站点访客读取账户信息。`PORTAL_PUBLIC_READ` 关闭时可使用独立 `PORTAL_ACCESS_TOKEN` 与 8 小时 HttpOnly / Secure / SameSite cookie。所有上游工作台接口使用固定 GET 白名单，身份先核验，账单只返回必要字段，不输出支付方式或凭据。历史 K 线向前翻页，Tick 从起始时间向后读，UTC 时间与原生代码保留。Exness 历史 Tick 本次源端为空，不伪造数据。

报警使用每分钟 Cloudflare Cron 与 v10 SQLite Durable Object。连接异常持续 120 秒、心跳超过 90 秒且持续异常、合约同步错误持续 300 秒后通知。报价异常需要当前活跃订阅，源端过期或 60 秒未更新，至少两个同品种对照源在 10 秒内有报价，并持续 120 秒；确认休市、人工停止与闲置不计该项。连续正常 60 秒发送恢复，同一事件不重复新建，Lark 失败自动退避重试。超时重试仍可能重复送达，消息附事件编号；不能宣称跨网络恰好一次送达。Cloudflare 自身完全停机需独立外部监控，本应用 Cron 不能覆盖自身停机。

机器人地址保存在 `LARK_WEBHOOK_URL` secret，可选签名密钥为 `LARK_SIGNING_SECRET`，不进入前端。发送测试需要现有 INGEST_TOKEN；公开访客不能触发测试。Lark 测试已获 code=0 确认，证据 `evidence/lark-live-verification.json`。`npm run test:portal`、`npm run test:alerts`、30 个 Node 测试和 TypeScript 检查通过。账户/账单真实样本仅存 .private，公开证据 `evidence/portal-live-verification.json` 不含资金数额或凭据。

2026-10-29 菜单调整：按用户最新要求移除账户概览入口，保留多源比价、合约属性、历史行情、费用账单、报警中心。旧账户概览链接回到历史行情；只移除菜单与对应前端路由。
