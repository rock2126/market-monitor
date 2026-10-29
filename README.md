# Market Monitor · 多源比价与合约属性总览

当前为初版，未完成真实行情源与业务主表联调，不能作为两张原型的完整验收结果。逐项状态见 [AUDIT.md](AUDIT.md)。

独立工程，不依赖父目录的 Java 服务或前端。按两张原型实现：

- `/`：多源报价表、选择品种和主源、Bid / 中间价偏离（bps）、点差（points）、采集耗时、最后报价、停价秒数、最近 100 条多源叠加图、悬浮报价、tick 列表、暂停列表和 CSV 导出。
- `/contracts.html`：各源全部合约属性聚合、来源 / 代码 / 名称筛选、分页、导出、同步任务、详情与完整原始字段。
- 无模拟行情。未连接来源显示 `—`。主源无报价时不计算偏离。偏离只展示，不告警。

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

首次部署自动创建两个 SQLite Durable Object 命名空间，无外部数据库依赖。静态资源、API、WebSocket 同域。
部署后将采集配置的 `workerUrl` 改为部署返回的 HTTPS 地址，采集环境变量 `INGEST_TOKEN` 与 Worker secret 一致。MT5 密码只在采集主机环境变量中设置，不上传到 Cloudflare。

目前未执行线上部署，未预置真实 MT5 登录信息。`.dev.vars` 如存在，仅为本地集成测试令牌，生产环境需重新设置。只读页面默认可访问；内部使用可在域名前配置 Cloudflare Access。若采集端经过 Access，需自行补充服务认证头，不能只使用本项目 Bearer token。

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

## 2026-10-28 更新（以下定义替代前文旧说明）

- 两页入口已经放入固定左侧菜单；Mullet CBCX FIX / Mullet App WS 已移除，MCP 改为 LEX，采集 source ID 使用 `lex`。
- 延迟现在为 Worker 接收时间减源端生成时间；停价从 Bid / Ask 最后一次变化起算，同价新 tick 不重置。超过 10 秒的源或时钟超前超过 2 秒的源不参与偏离计算。规则显示在页面“计算与时效规则”。
- 图表支持末端标签、缩放、平移、图例隐藏和窗口切换；不是 TradingView 原库。
- 同步接口已增加 `POST /api/contracts/claim`、`POST /api/contracts/progress`、`GET /api/contracts/status`。claim 返回 lease；progress / ack 必须携带 `{source,id,lease}`，成功后保留 completed 状态，不再删除任务。后台失败会保留 failed / error。页面每 3 秒读取执行状态。
- `symbols` 示例改为显式对象。旧字符串仅允许原生品种与统一品种完全相同；跨币种 / 别名不再静默接受。

```json
{
  "BTCUSDT":{
    "native":"BTCUSD",
    "nativeQuote":"USD",
    "canonicalQuote":"USDT",
    "priceMultiplier":1,
    "conversion":{"type":"http","url":"https://你的汇率接口/usd-usdt","maxAgeMs":10000}
  }
}
```

汇率接口返回 `{ "rate": 1.0001, "time": UTC毫秒 }`，报价和 point 均乘汇率 / priceMultiplier；原值和汇率元数据保留于 tick.original。没有汇率则不要把 BTCUSD 映射为 BTCUSDT，使用独立 BTCUSD 品种。

### 币安实时报价

```bash
python3 -m venv .venv
.venv/bin/pip install -r collector/requirements.txt
# config.example.json 中只保留 type=binance 的来源，或使用本地 config.binance.json
INGEST_TOKEN=你的令牌 .venv/bin/python collector/bridge.py collector/config.binance.json
```

默认官方市场数据端点：`https://data-api.binance.vision` 与 `wss://data-stream.binance.vision/stream`。使用 depth 的真实交易所事件时间，不把本机时间冒充报价时间。序列缺口会重连并重建深度快照。

已完成真实本地链路对账：[evidence/binance-live-reconciliation.json](evidence/binance-live-reconciliation.json)。

### Pyth Lazer

```bash
cp collector/config.pyth.example.json collector/config.pyth.json
# 配置实际 feed ID、计价币种；只在当前主机环境变量中设置凭据
PYTH_API_KEY=你的PythKey INGEST_TOKEN=你的令牌 node collector/pyth.mjs collector/config.pyth.json
```

使用官方 SDK v7 的默认 API 服务协议，连接三个冗余端点，读取实际 bestBidPrice / bestAskPrice；按 exponent 缩放，以 feedUpdateTimestamp 计算时效。没有真实 Bid / Ask 时跳过，不从置信区间构造。USD 示例进入 BTCUSD 而非 BTCUSDT。目前缺 Key，只有协议样本单测，不能称为真实联调通过。

协议参考：
- https://github.com/binance/binance-spot-api-docs/blob/master/web-socket-streams.md
- https://docs.pyth.network/pro/subscribe-to-prices
- https://docs.pyth.network/pro/payload-reference
- https://www.npmjs.com/package/@pythnetwork/pyth-lazer-sdk

### 对账及上线验收

```bash
python3 scripts/reconcile.py 真实合约样本.json --output evidence/contract-reconciliation.json
node scripts/verify-deployment.mjs https://你的部署域名
```

合约样本输入为 `{source,mode:"terminal"|"http",realSample:true,contracts:[{symbol,raw,normalized}]}`。脚本不替你证明样本来源；需保留上游采样依据。任意字段缺失或不一致都会导致完整验收失败。

已完成 Wrangler OAuth 登录并部署到 https://market-monitor.yzbingchuan.workers.dev 。当前最新完成 / 未完成清单见 [AUDIT.md](AUDIT.md)。

### Exness：MetaApi 托管 Web API（首选）

本机不需要 Windows、Wine 或 MT5 Terminal。MetaApi 托管终端连接 Exness，Cloudflare Durable Object 使用源端 WebSocket 接收报价，REST 读取合约属性和核验身份。Exness 密码仅由一次性配置脚本提交给 MetaApi，不放入浏览器或 Worker 配置。

1. 在 `.private/metaapi.json` 填写 `{"token":"你的 MetaApi Token"}`，或为执行脚本的进程设置 `METAAPI_TOKEN`。已提供的 Exness 信息位于忽略提交、权限 0600 的 `.private/exness.json`。
2. 执行 `npm run setup:metaapi`。脚本会保存连接配置并检查托管终端的实际部署状态；余额不足会输出明确错误并以非零状态退出。脚本查找匹配 login / server 的 MT5 账户；没有时创建并部署 cloud-g2、high reliability、1 resource slot 的托管账户，发现实际 region / API domain，写入 `.dev.vars` 和 `.private/metaapi-secrets.json`。MetaApi 托管和订阅按其账户套餐计费。不会开通交易复制、风险或统计服务。
3. 启动或重启 `npm run dev`，访问监控页面。读取 `/api/config` 会启动后台采集；关闭页面后，已启动的 Durable Object alarm 仍会运行。两页顶部显示账户连接状态。
4. 合约页选择 Exness，使用管理令牌执行同步。首次连接与之后每小时会自动全量同步目录；目录分批读取，每批最多 8 个规格，完成后原子发布；失败保留上一份完整快照。

`GET /api/providers/metaapi/status` 返回脱敏连接状态。`POST /api/providers/metaapi/start`、`/stop` 需要 `Authorization: Bearer <INGEST_TOKEN>`；stop 会阻止页面自动重新开启，需显式 start 恢复。停止读取不会 undeploy MetaApi 托管账户。

生产启用 `METAAPI_STREAMING=true`：通过 MetaApi 源端 WebSocket 接收 quotes / ticks，收到后立即写入 QuoteRoom 并向浏览器推送，不请求 REST current-price。当前两个 MetaApi 账户为 1 个资源槽、源端推送间隔 2.5 秒。每 tick 模式需要每账户至少 4 槽、quoteStreamingIntervalInSeconds 为 0，会增加 MetaApi 费用，需明确批准后调整。浏览器连接成功不代表每 tick 完整送达。延迟包括源端聚合、托管和传输时间，不能解释为纯网络 RTT。只使用源端 UTC `time`。精度用 `digits` 推导 point，原始 tickSize 等属性保留在 raw。MetaApi 手数已是 lot。仅在实际基础货币 / 盈利货币匹配时解析后缀，BTCUSD 与 BTCUSDT 分离。

上线时先完成 Wrangler 登录 / 配置部署凭证，再在项目根目录执行：

```bash
npm run deploy
npx wrangler secret bulk .private/metaapi-secrets.json
npx wrangler secret put INGEST_TOKEN
node scripts/verify-deployment.mjs https://实际部署域名
```

`.private/metaapi-secrets.json` 由配置脚本生成，包含 MetaApi Token 和账户连接变量，不能提交到仓库。部署后的首次访问会启动采集。目前 Exness 托管终端已部署且连接，Cloudflare 地址为 https://market-monitor.yzbingchuan.workers.dev 。本地及线上均已完成 355 个合约同步。5325 项字段核对没有转换差异，其中 81 个合约未返回多空 swap（162 项），保留为空，不能声明所有属性齐全。

报价与合约目录使用独立 Durable Object alarm；目录每批最多 8 个规格、最多并发 4 个。504 / 超时会保留进度并退避重试，失败不会发布半份目录。首次访问默认 Exness / XAUUSD，之后保留用户选择。BTCUSD 与 BTCUSDT 分开，未配置来源不会被视为已接入。

真实只读核对：`node scripts/verify-metaapi.mjs https://market-monitor.yzbingchuan.workers.dev`。验证终端身份、目录完整性、归一化字段与最近报价，证据保存在 evidence/exness-*.json。上游缺属性时报告 unavailable 并退出 1，不能冒充完整属性验收通过。

```bash
npm test           # 含 MetaApi REST / 归一化协议夹具单测
npm run test:metaapi # 隔离 workerd：mock 上游，实际 DO alarm / SQLite / 任务与行情链路
```

官方协议：
- https://metaapi.cloud/docs/client/restApi/overview/
- https://metaapi.cloud/docs/client/restApi/api/retrieveMarketData/readSymbolPrice/
- https://metaapi.cloud/docs/client/restApi/api/retrieveMarketData/readSymbolSpecification/
- https://metaapi.cloud/docs/client/restApi/api/readTradingTerminalState/readAccountInformation/

当前主域名：https://market-monitor.chenwei1996.com 。已通过 Cloudflare Custom Domain 绑定 production Worker，HTTPS、API、真实黄金 WebSocket 和 355 个合约查询验证通过；记录见 evidence/cloudflare-custom-domain.json。workers.dev 地址保留为备用。

### 多个 MetaApi MT5 来源与全品种监控（2026-10-28）

Exness 和 HonorPro 使用各自的账户配置、报价 / 目录 Durable Object、同步任务和停止状态。共享的仅是 MetaApi API Token。`METAAPI_ACCOUNTS_JSON` 为 Worker 私密 JSON 注册表，字段是每来源的 `accountId / region / apiDomain / login / server`；缺少 HonorPro 配置时绝不回退到 Exness。旧 Exness 环境变量继续兼容。生产主域名仍为 https://market-monitor.chenwei1996.com 。

来源接口追加 `?source=exness` 或 `?source=honorpro`：`/api/providers/metaapi/status`、`/start`、`/stop`。两页分别显示每个来源的状态。

Exness 355 个与 HonorPro 63 个原生合约全部保留在合约属性表。行情页基于两家真实目录自动匹配出 56 组同标的、同计价币种的跨源比价，包含外汇、贵金属、加密货币、能源与指数。代码后缀按券商处理；US100 / USTEC、ESX50 / STOXX50、NATGAS / XNGUSD 使用明确别名。普通与 24/7、到期与执行价分别保留；不同每手合约大小不乘除报价。单一来源存在多个匹配候选时保留原生条目，不擅自选择。

行情选择器将已匹配的原生条目合并为比价项。搜索任一原生代码，或已有浏览器保存的 USDJPYm / honorpro:USDJPY.s 等代码，都会进入对应跨源组。界面显示参与来源、实际合约、每手大小与计价币种；主源限于该组的参与来源。未找到对手合约的原生品种继续按单源读取。比较组选择后按需同时采集两来源，浏览器每 30 秒续约，90 秒无人查看后停止额外轮询；最初四个标准品种继续后台运行。过期、无报价或上游错误单独显示，不使用替代价格。

`/api/config` 保留全部 `instruments` 并提供 `comparisons`（分组与成员）、`comparisonSymbols`。`/api/watch`、`/api/quote-status`、`/api/snapshot`、`/api/stream` 支持组 ID；每个成员独立校验账户和原生品种、订阅及存储错误。读取单个原生 ID 的既有 API 保留单源行为。比较组的 tick 保留原始 nativeSymbol、报价币种与原始价格。

添加第二账户：在 `.private/honorpro.json` 放入授权登录信息，运行 `npm run setup:metaapi -- --source honorpro`。脚本复用匹配账户或创建新账户，保存独立的 `.private/metaapi-account-honorpro.json`，合并注册表并保留 Exness。生产发布前将生成的 MetaApi secrets 与现有 INGEST_TOKEN 合并后使用 `wrangler secret bulk`，不要覆盖现有采集令牌。

HonorPro 已通过 MetaApi 托管 Web API 接通，真实终端身份与授权账户一致，63/63 个原生合约已同步并进入选择器。XAUUSD / EURUSD / BTCUSD / ETHUSD 均已核验真实 Bid/Ask；额外品种 USDJPY.s 已验证按需读取并保留 JPY 计价。官方终端仅用于一次性生成服务器配置，生产运行无需本机 Windows / Wine。

手动 profile 流程已在 setup 脚本中准备：私密来源配置可提供 `serversDatPath`（相对项目根目录或绝对路径）、`brokerTimezone` 和 `brokerDSTSwitchTimezone`，脚本创建 profile、上传文件后创建账户；也可填写已有有效 `provisioningProfileId`。自动检测失败默认不重复提交；显式 `--retry-detection` 只用于已修正配置后的重试。HTTP 202 保留事务标识供后续继续。

当前生产版本：`58f071b5-8e62-45e8-ac11-3041c284f0a0`。证据：`evidence/honorpro-hosted-verification.json`、`evidence/exness-hosted-verification.json`、`evidence/honorpro-native-selection.json`、`evidence/dual-source-live-websocket.json`。HonorPro 945 项和 Exness 5325 项归一化字段与上游真实原始字段一致；分别有 8 / 162 项上游未提供，保持为空。355 / 63 个品种全部可选不等于所有品种当前都持续报价，休市与上游临时失败仍会显示过期或错误。

此前 Cloudflare 免费额度中断后已恢复采集。报价历史改为每来源一条有界存储、保留各 500 条，并缓存目录和常用规格以减少 SQL 扫描。显式 start 立即重排 alarm，普通 ensure 不改变重试间隔或用户停止状态。TypeScript、19 个 Node 测试和实际 workerd/SQLite 集成测试通过，包含历史迁移、逐源保留、实例重载、双账户隔离及重启恢复。


### 全品种比价验收（2026-10-28）

生产版本 `6760327b-e9bc-4335-a2a2-bcf4f1ed05f1`。56 组目录映射已全部逐组请求真实报价，52 组收到两来源 tick，转换字段差异 0；首轮其中 46 组在采样时两来源均新鲜，其余仍遵守 10 秒过期规则。4 组重试后缺少 HonorPro 有效数据：EURZAR / GBPJPY 返回无报价或超时，STOXX50 对应 ESX50.s、XPDUSD.s 返回超过一天的历史报价，拒绝作为当前行情。入口已支持，不宣称这些上游数据已恢复。

完整清单和限制见 `evidence/comparison-mapping.md`，样本见 `evidence/all-comparisons-live-verification.json`。USDJPY WebSocket 在 snapshot 后实际收到两来源新增 tick；Chrome 验证原始后缀搜索、组切换、两来源报价 / 偏离 / tick，以及 GBPNZD 等新增品种显示。22 个 Node 测试、TypeScript / JS 语法、真实 workerd/SQLite 夹具通过；测试覆盖非四个基准的双源订阅、单来源停止后其他来源继续、旧目录缓存迁移、过期 / 币种 / 时段隔离和已保存选择迁移。

### 源端推送与新增合约属性（2026-10-29）

每个来源有独立的源端 WebSocket、心跳、断线重连和只读订阅白名单。页面续订延长品种租约，不重建正在认证的连接；重复、倒序报价在写入前过滤。行情保留源端 UTC 和 Worker 实际接收时间。`METAAPI_STREAMING=false` 可主动选择旧 REST 模式。流式控制实例使用 `stream-v2:` 名称隔离旧轮询实例，原合约目录与 QuoteRoom 历史保留。

`node scripts/verify-streaming.mjs https://market-monitor.chenwei1996.com` 持续接收黄金和 USDJPY 的新 ticks，核对传输方式和原始 bid / ask / time，写入 `evidence/metaapi-live-streaming.json`。`verified` 检查两来源实际推送；`perTickVerified` 单独标识每 tick 配置，两者不能混同。

属性页新增计算模式、隔夜费计算方式、星期日到星期六的费率倍数、每日报价与交易时段（支持多段）、三倍费日期、执行和成交方式、固定初始与维持保证金。旧记录从 raw 补齐，CSV 一并导出。生产 418 个合约的 11 项映射与 raw 逐字段核对无差异，证据为 `evidence/contract-specification-fields.json`。

MetaApi 规格模型没有提供买卖分别的初始与维持保证金比例，详情表明确显示“未提供”；不能将 initialMargin / maintenanceMargin 金额作为比例。固定金额为 0 常表示按公式计算，不代表无需保证金。
