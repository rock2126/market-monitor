# 交付与验收状态（2026-10-28）

当前状态：Exness 与 HonorPro 均已通过 MetaApi 接通生产真实行情，分别支持 355 / 63 个账户合约。最新结果见末节；其余来源、缺失属性与未逐项完成的图表交互仍保留验收限制。

## 已完成

- 左侧菜单：多源比价 / 合约属性。按用户要求移除 Mullet CBCX FIX、Mullet App WS，将 MCP 改为 LEX；源标识由 mcp 改为 lex。已移除源的旧缓存不再通过查询 API 展示。
- 偏离 = (参考价 / 主源价 − 1) × 10000 bps；正值表示参考源更高。Bid 与中间价分别计算。
- 延迟 = Worker 接收 UTC 毫秒 − 源端生成 UTC 毫秒；源端时钟超前时不显示负延迟。采集 API 耗时独立保留。
- 停价 = 当前时间 − Bid / Ask 最后变化时间；同价新 tick 不重置。字段 changedAt 持久化，服务重启后保留。
- 报价超过 10 秒、接收超过 10 秒、源端时间超前超过 2 秒时不参与偏离；显示缺失 / 过期 / 时钟偏差。
- 显式品种映射：native / nativeQuote / canonicalQuote / priceMultiplier。不同币种必须配置带 UTC 时间戳的 HTTP 汇率，过期 / 无效汇率拒绝推送。BTCUSD 与 BTCUSDT 分别保留，不假定 USD = USDT。
- 图表末端来源 / 价格标签、标签避让、Bid / 中间价切换、100 / 250 / 500 条窗口、悬浮 as-of 报价和原时间、滚轮缩放、拖动平移、图例隐藏、重置 / 双击恢复。
- 同步任务：queued / running / completed / failed、完成数量 / 总量、逐源失败原因、更新时间；运行 60 秒无进度标记采集端离线。任务 ID + lease 保证过期执行者不能确认新任务。
- 后台合约同步与报价采集分离；Terminal 调用串行锁，逐来源独立进程。
- 合约数据校验、重复品种拒绝、按来源完整快照原子替换、筛选、分页、详情、CSV。
- 原始字段与归一化对账脚本 scripts/reconcile.py；缺失字段 / 非真实样本不会标记完整通过。
- 线上只读验证脚本 scripts/verify-deployment.mjs：页面、静态资源、配置、合约查询和 WebSocket snapshot，不向线上注入测试行情。

## 来源接入

| 来源 | 实现 | 实测状态 / 缺项 |
| --- | --- | --- |
| 币安现货 | 官方 depth WebSocket + REST snapshot + 序列连续性校验，断线重建，保留 E 时间 / u 事件标识 | 已收到真实数据，并经 Python 采集端 → 本地 Worker 写入 10 条以上，逐字段一致；证据见 evidence/binance-live-reconciliation.json |
| Exness MT5 | MetaApi 托管 REST，独立报价 / 合约 Durable Objects，UTC 时间 / 严格币种映射，全量和筛选规格同步，任务归属与发布原子校验 | 充值后 DEPLOYED / CONNECTED，终端身份核验通过；线上 355 / 355 合约，4 个真实报价品种，5325 项字段核对无差异，162 项上游 swap 缺失。无需本机 Windows / Wine |
| Bybit MT5 | Terminal / HTTP 适配 | 用户将提供客户信息；仍需 Windows MT5 主机 / 终端路径与账户服务器 |
| ChuangFu / Equiti / WeTrade MT5 | Terminal / HTTP 可按来源配置多进程 | 无对应账户 / 终端配置，未真实联调 |
| LEX | 工作区现有 MT5 Internal API 协议适配 | 10.18.214.26:8080 的健康检查返回 UP；目录读取超时，仍缺可用 login / group，未实际读取行情 |
| Pyth Lazer | 使用官方 @pythnetwork/pyth-lazer-sdk v7，三端点冗余、重连、实际 bestBidPrice / bestAskPrice、exponent、feedUpdateTimestamp | 缺 PYTH_API_KEY，未真实联调；不从 price / confidence 伪造 Bid / Ask |

币安实测地址为官方市场数据域名 data-api.binance.vision / data-stream.binance.vision；api.binance.com 在当前网络超时。

Pyth 的 BTC/USD 示例是独立 BTCUSD，不映射到 BTCUSDT。priceFeedId 示例需按实际订阅权限通过官方 metadata 核准。

已移除两种 Mullet 来源，不再继续实现对应 FIX / App WS 专用适配。通用 JSON WebSocket 适配器保留供后续新增来源使用，其示例报文不是任何私有源的真实协议声明。

## 验证证据

- TypeScript 检查与 JS / Python 语法检查通过。
- 16 个 Node 测试（含 8 个 MetaApi 协议测试：托管部署状态 / 余额拒绝、区域 URL / auth-token、UTC、lot、point、swap、币种映射、错误脱敏 / 退避）；原有测试覆盖：校验、bps、FX 精度、as-of 时间、过期 / 时钟偏差、停价 / 延迟规则，以及 Pyth mantissa / freshness / 缺失 Bid。
- 6 个 Python 测试：Terminal / Manager 手数归一化、异币种拒绝、汇率有效期、JSON WebSocket 字段解析。
- 隔离 workerd MetaApi 集成通过：使用 mock 上游与实际 Durable Object alarm / SQLite，验证未配置拒绝启动、未部署状态阻止行情调用、账户身份不匹配拒绝报价、10 个合约分批完整发布、报价归一化、旧 ID / lease 不能提交、同步失败保留快照且继续报价、停止后 ensure 不重启、状态不泄露凭据；协议夹具不能代替真实 Exness 联调。
- Wrangler 本地集成：鉴权、去重、WebSocket、同毫秒不同事件 ID、同价 changedAt、来源筛选、快照替换、任务租约 / 进度 / 完成 / 失败 / 被替换、拒绝非 MT5 同步。
- Chrome 原生 UI：实际截图查看两页布局和左侧菜单，验证合约导航、行详情 / 原始字段、搜索 AAPL 后只剩一条、同步按钮和五个来源的排队状态。
- 两页 Exness 状态在 Chrome 正常 8787 预览核验，显示等待配置而非虚假已连接；保存 evidence/metaapi-quotes-unconfigured.png 与 evidence/metaapi-contracts-unconfigured.png。
- 图表交互已编写，Canvas 标签与全部缩放 / 拖动 / 隐藏操作尚未逐一做真实浏览器验收；移动端布局也未完成独立截图验收。
- UI 验收使用独立 8788 端口人工夹具，已明确标注为测试数据；正常 8787 预览使用真实币安流。不能把夹具计为真实源联调。

## 仍待外部条件

- Exness 已连通并读取真实数据；81 个合约未返回多空 swap，保留为空。MetaApi 偶发 504，目录同步保留进度退避重试，过期报价不参与偏离。
- 其他 MT5 来源的真实账户与实际连接方式；可分别使用托管 Web API 或可用 Terminal / HTTP 网关。
- Pyth API Key 和确认后的 feed ID / 订阅权限。
- LEX 有效 login / group；当前目录接口超时需要上游排查。
- Cloudflare 已完成 Wrangler OAuth 登录，部署在 lex 账户：https://market-monitor.yzbingchuan.workers.dev 。连接变量与管理令牌通过 Worker secrets 保存。
- 完整真实合约样本对账：HTTP 网关仍缺盈利币种、保证金币种与 swap。字段缺失会显示 —。

## 其他界限

监控每源每品种最近 500 条，HTTP 轮询不是逐 tick 无损归档；WebSocket 发送积压有队列上限。Pyth / Terminal 时钟应保持同步。合约全量每源上限 20000 条 / 8 MB，CSV 上限 20000 条。

## MetaApi 真实认证及部署检查（2026-10-28）

已通过真实 MetaApi API 认证，核验托管账户的 login / server / MT5 平台与授权账户匹配，复用现有账户，没有创建第二个账户。读取实际 region / API domain，私密配置已保存。部署请求被 MetaApi 余额条件拒绝（HTTP 403），未启动托管终端；证据见 evidence/metaapi-validation.json。此拒绝来自上游计费要求，并非本地代码测试或密码验证结果。

配置脚本现在先保存连接配置，再发起部署并检查实际状态；遇到余额拒绝输出固定脱敏错误并以非零状态退出，不再把“配置已保存”当成“已连接”。前端区分等待部署与连接中。

## 充值后真实联调与线上部署（2026-10-28，替代前述余额阻塞）

- MetaApi 原生账户信息与预期 login / server 一致，平台 mt5。BTCUSD / ETHUSD / XAUUSD / EURUSD 分别映射对应 m 后缀品种，保留 USD 计价。
- v3 migration 新增 MetaApiCatalogRoom，报价与合约读取使用独立 alarm。运行时回归验证阻塞合约请求时仍能收到新报价；临时 504 保留进度重试。
- 本地及生产均完成 355 / 355 目录同步。5325 项真实字段核对无转换差异；162 项上游未提供（81 个合约的 swapLong / swapShort）。完整属性验收标志仍为 false，不能把缺失字段当作已提供。
- 四个品种另外向上游直接读取规格复核，40 条真实报价核对原值、UTC 时间、point、品种和计价币种。生产证据：evidence/exness-live-reconciliation.json，evidence/exness-contract-reconciliation.json。
- 线上页面、API 和 WebSocket snapshot 验证通过。Chrome 已实际查看 Exness 黄金报价、真实曲线及 tick 列表截图；其他图表交互仍保留前文验收限制。
- 首页默认选择 Exness / XAUUSD，之后保留用户选择。未配置其他来源仍显示未接入。
- 本地重复轮询已停止；生产采集运行在 Cloudflare，不依赖本机 Windows / Wine。停止本地读取不会停止 MetaApi 托管账户或生产采集。
- Worker URL：https://market-monitor.yzbingchuan.workers.dev ，版本 92effac6-37ba-4c2d-8cd7-be1461358a2c。

自定义域名已绑定并验证：https://market-monitor.chenwei1996.com ，证据见 evidence/cloudflare-custom-domain.json。DNS 指向 Cloudflare，HTTPS 有效，API 读取 355 个合约，WebSocket 实际返回 Exness 黄金报价。对应版本 68bf9a93-18e3-463e-ade3-055de4b829ea。

## 多账户隔离、Exness 全品种与 HonorPro 接入状态（2026-10-28，更新）

- 当前生产版本 `42f5ae11-5ba6-47bd-bee0-9d99b80fb176`：支持 Exness / HonorPro 独立账户注册表、身份校验、DO alarm / 目录 / 同步任务 / 启停状态。保留 Exness 原部署及 355 个目录。两页有独立来源状态；选择器显示来源、代码、名称、分类、计价币种和交易状态。
- Exness 355/355 目录可搜索及选择，额外品种按需订阅、90 秒到期停止；身份 / 币种 / 原始时间和错误检查同样应用于额外品种。生产 USDJPYm / USOILm 返回几秒内真实 Bid/Ask；AAPLm 返回约 44 秒前源端报价并显示 stale。旧全品种审计中的上游错误发生于 MetaApi 504 故障期间，不能据此认定这些品种永久不支持。尚未重新完成 355 个品种的全量报价时效审计。
- HonorPro 未创建成功、未完成真实账户身份核验、无真实报价和合约目录。已知服务器搜索确认精确券商名称与服务器，使用精确名称重试仍收到 HTTP 400 E_SERVER_TIMEZONE。用户 GMT+2 偏移已私密记录，夏令时规则尚未明确。官方文档和当前 OpenAPI 均要求失败时走 provisioning profile；等待服务器文件或 MetaApi 修复自动检测。错误证据不含登录信息 / Token。未重复自动重试，不伪造已连接状态。
- TypeScript 检查、18 个 Node 测试，以及实际 workerd/SQLite 的集成测试通过。新增验证双账户同时报价、目录归属、原始合约命名空间、停止 HonorPro 不影响 Exness、第二账户缺配置绝不继承 Exness 凭据。
- 自定义域名 HTTP / 静态资源 / API / WebSocket snapshot 验证通过。Chrome 实际查看两页新增来源状态，合约页看到 Exness 355 条及 HonorPro 等待服务器配置并截图。新的全品种搜索交互受用户同时操作浏览器打断，未声明完整交互验收通过。
- 证据：`evidence/honorpro-multi-account-deployment.json`、`evidence/honorpro-provisioning-status.json`。历史 swap 缺失和未接入其他来源的限制继续有效。

## HonorPro 生产接通与采集恢复（2026-10-28，替代此前接入中状态）

- 版本 `58f071b5-8e62-45e8-ac11-3041c284f0a0` 已发布到 https://market-monitor.chenwei1996.com 。HonorPro / Exness 原生托管状态均 DEPLOYED / CONNECTED，已逐个核验真实终端身份；各来源报价与目录后台持续运行。
- HonorPro 63/63 原生合约目录、发布目录、可选目录一致；945 项归一化字段核对无差异，8 项上游未返回。Exness 355/355，5325 项核对无差异，162 项上游 swap 未返回。未返回值保持 null / —，不声明属性完整率 100%。四个标准品种另直接读取上游规格复核。
- HonorPro 四个标准品种均读取并核对真实 Bid/Ask、源时间、point 和 USD 计价。USDJPY.s 的按需订阅恢复于上游临时 504 后，实际返回新报价且保留 JPY。WebSocket 在初始 snapshot 之后实际收到两来源新的 ticks，而非仅验证连接或空快照。
- 免费 SQL 读取额度中断已恢复；历史按每来源有界单行存储、目录单行缓存、常用规格与计数缓存，显式 start 重新安排 alarm。保留原历史与各 500 条上限，不删除账户数据。
- `npm run check`、19 个 Node 测试、实际 workerd/SQLite 集成通过；新增显式重启绕过原 30 秒退避的恢复验证。此前已有测试同时验证历史迁移、独立逐源保留、实例重载、去重与 changedAt。
- Chrome 实际查看黄金双来源新报价、偏离数值和独立连接状态，保存 `evidence/honorpro-exness-live.png`；合约页查看合计 418 条。浏览器搜索 USDJPY.s 后仅余一项并成功选择 HonorPro / JPY 原生品种，页面显示实时报价与 tick。属性页筛选 HonorPro 显示 63 条；另保存 honorpro-usdjpy-live.png 与 honorpro-contracts-63.png。其余 Canvas 缩放 / 平移等仍沿用前文未逐项验收的限制。
- 最新证据：`honorpro-hosted-verification.json`、`exness-hosted-verification.json`、`honorpro-native-selection.json`、`dual-source-live-websocket.json`、`honorpro-multi-account-deployment.json`、`deployment-latest.json`。均位于 evidence；历史故障记录不代表当前连接状态。
- 当前仍是 REST 定时读取最新报价，不保证逐笔 tick 无损归档。其他未配置来源未宣称已接通；全部 418 个品种的同一时刻报价时效没有全量验收。

## 品种切换导致 Exness 空白的显示修正

- 根因：页面保存了 HonorPro 专属 USDJPY.s，主源却可选择 Exness；该单源命名空间没有 Exness tick，旧页面误写“未接入”。Exness 后台实际仍持续采集黄金等四个标准品种；黄金保留 500 条历史。
- 选择器明确标注四个跨源比价品种；其余原生合约注明单源，未映射来源显示“该品种未映射”。选择单源时主源自动跟随实际券商，避免空主源；切换清除上一品种的 tick 来源过滤、暂停和隐藏图例。
- 所有 418 个目录条目仍可单独查看，跨源对比仍仅覆盖已有核验映射，未虚构 USDJPY 跨券商映射。TypeScript / 前端语法、19 个 Node 测试、workerd 集成通过。

## 所有同品种跨源比价（2026-10-28，替代四组限制）

- 生产版本 `6760327b-e9bc-4335-a2a2-bcf4f1ed05f1`，主域名 https://market-monitor.chenwei1996.com 。比较目录由两个真实账户全量合约自动构建，418 个原生合约聚合为 56 个双源组与剩余单源项，原生属性表仍为 418 条。
- 明确券商后缀、指数 / 天然气别名、相同计价币种、到期 / 执行价、普通 / 24/7 变体，拒绝单账户候选歧义与参考指标。比较每单位价格，各源的每手大小独立保留。分组元数据包括全部参与原生合约，未静默换币或乘合约大小。
- 选择任一已匹配原生品种自动进入对应跨源组。新增分组使用独立来源 / 分组 DO，读取真实合约规格后重新核验映射，报价保留原始字段。逐来源启停、错误、90 秒按需订阅互相隔离；四个原基准后台采集保留。
- 全部 56 组已发起生产验证；52 组收到两来源真实 tick，转换字段差异 0，首轮 46 组采样时两来源均新鲜。4 组存在 HonorPro 数据问题且定向重试未恢复：EURZAR / GBPJPY 无当前报价或 504；ESX50.s 的最新报价为 2026-07-28、XPDUSD.s 为 2026-07-14，超过一天拒绝写作当前行情。界面保留比较入口，失效源不参与偏离。不能把 56 个支持入口描述为 56 组都在当前提供有效报价。
- HonorPro 中 7 个未匹配品种保留单源：ESP35.s、UKOIL24_7.s、USOIL24_7.s、XAGUSD24_7.s、XAUCHF.s、XAUJPY.s、XMRUSD.s；Exness 当前目录没有对应合约，不进行近似替代。
- `npm run check`、22 个 Node 测试和 `npm run test:metaapi` 通过。实际 workerd/SQLite 验证 USDJPY 的双来源、JPY 原币种、原始价格 / nativeSymbol、独立停止和部分可用；目录缓存升级保留 contractSize / expiry / strike。
- Chrome 验证搜索 USDJPY.s 仅匹配双源 USDJPY、成功切换后展示两来源 Bid / Ask、非零偏离和 tick。最终 GBPNZD 也看到两来源新报价、每手 100000 与实时偏离。新增 USDJPY WebSocket 验证在 snapshot 之后收到两个来源的新 tick。
- 证据：`evidence/comparison-mapping.md`、`comparison-mapping-catalog.json`、`all-comparisons-live-verification.json`、`usdjpy-cross-source-websocket.json`、`usdjpy-cross-source-live.png`、`gbpnzd-cross-source-live.png`。仅对 4 组缺失样本定向重试，未重复对所有组发起核验。

## 源端 WebSocket 推送与截图属性补齐（2026-10-29，替代 REST 采样状态）

- 初次推送版本 f4c41c8b-b185-476f-b9b2-2de70560b82f；最终生产版本见下方补充。MetaApi 行情改为每来源独立的 Engine.IO 3 / Socket.IO WebSocket；白名单只允许订阅、续订与取消订阅。账户身份、合约规格仍由 REST 核验。METAAPI_STREAMING=true 时不调用 current-price；旧控制实例已显式停止，新控制和流式实例通过 stream-v5 名称隔离，合约和 QuoteRoom 历史保留。
- 修正正在认证时续订导致的重连、重复报价写入、倒序和接收时间；心跳、断线重连、订阅租约与账户身份校验保留。初次验证时两个账户为 1 resource slot / quoteStreamingIntervalInSeconds 2.5。MetaApi 对 interval=0 返回至少 4 槽的实际校验错误，未擅自增加账户资源或宣称每 tick 已开通。
- 03:14:16 UTC 线上实测：30 秒内黄金 Exness 22 条 / HonorPro 11 条，USDJPY Exness 6 条 / HonorPro 18 条，均为 snapshot 后的新推送；原始 bid / ask / UTC time 核对一致。两个来源连接与身份校验通过。证据 evidence/metaapi-live-streaming.json：verified=true，perTickVerified=false。该短时验证不代表每 tick 无损或全部品种时效验收。
- 属性补充计算模式、swap 类型、每日倍数、quote / trade sessions、三倍费日期、执行 / filling 类型、固定初始 / 维持保证金与 pipSize。418 个真实合约新增 11 项字段核对无差异，Exness 89 个 / HonorPro 4 个缺三倍费日期，保留空值。旧存储从 raw 读取补齐，列表、详情表与 CSV 支持新字段。
- MetaApi 规格模型不提供每个买卖方向的保证金比例；详情明确显示“未提供”，固定 margin=0 不解释为零保证金。没有伪造截图中的比例或金额。
- TypeScript、25 个 Node 测试与 workerd / SQLite 集成通过。集成验证真实 WebSocket 事件驱动链路、无 REST 取价、续订不重建认证连接、重复报价不重复写入、错误账户消息拒绝、独立停止。
- Chrome 看到两来源“源端 WebSocket 推送 / 上游账户间隔 2.5 秒”；属性 API 核验完成；后续已在 Chrome 筛选 USDCAD.s、打开详情，核对计算模式、swap 倍率、每日报价 / 交易时段和保证金“未提供”说明，见最终视觉补充。

## 每 tick 推送最终验证（2026-10-29 11:41 CST）

- 最终生产版本 fc21c83f-c90e-41bf-8f4d-40fee2d1d00e。两个来源均已读取到实际 4 槽、interval=0、DEPLOYED / CONNECTED。资源升级由外部账户配置完成，本次代码没有擅自增加资源槽。配置证据 evidence/metaapi-per-tick-configuration.json。
- 新增官方只读 synchronize 握手，历史起始时间为当前时间，不请求全部交易历史；收到的非行情账户数据不保存、不输出。支持实例 0 / 1 切换、断线和无报价恢复。握手超时成功后取消，不再于 15 秒后关闭已建立连接。
- 源端帧处理不再等待行情存储逐条完成；每个品种独立顺序写入，写入期间新到的 ticks 合并为下一批立即发布，没有固定批量计时器。保留原始接收时间、批内顺序、去重与历史上限。页面用 requestAnimationFrame 合并绘制，tick 行只增量创建和移除，避免每条消息重建上千行。
- 11:41 最终证据 evidence/metaapi-live-streaming.json：verified=true、perTickVerified=true、connectionsStable=true，两个连接均保持 reconnects=1，建立后两分多钟未重连。30 秒黄金 Exness 46 / HonorPro 48 条；USDJPY Exness 15 / HonorPro 43 条。均为新消息，价格和源时间对账一致，未把旧 snapshot 当新推送。短时验收不能代表永久零丢包归档。
- 25 个 Node 测试、TypeScript、实际 workerd / SQLite 集成通过；集成额外验证同步握手、备用连接失败后切换主连接、批内 quote / tick 顺序、续约不重连和重复报价不重复写入。

## 浏览器属性验收补充（2026-10-29 11:44 CST）

Chrome 实际筛选 HonorPro USDCAD.s 并打开详情：外汇 / 点模式、周三 3 倍、周末 0、工作日 01:05:00.000–23:54:59.999、执行 / 填充模式均显示正确，买卖方向保证金比例明确“未提供”。截图 evidence/contract-specification-details.png 和 evidence/contract-specification-sessions-margin.png 已保存并视觉检查。两来源状态显示源端 WebSocket / 每 tick 推送。

## 添加四家 MetaApi 账户（2026-10-29）

用户明确授权将 Vantage、XM、TOP1、LEX 登录信息提交给 MetaApi，逐账号和服务器查重后创建。Vantage 与 XM 已添加成功，匹配账户各 1 个；最终状态为 UNDEPLOYED，不将账户创建描述为已接入监控或已持续报价。TOP1 的 Top1Group-Live 在 MetaApi MT5 已知服务器目录中存在，但创建返回 E_AUTH，未继续尝试密码。LEX 原提供的 mt5-lexmarkets 不存在；已从对应 Lex Markets Ltd. 查得正式服务器 LexMarkets-Trade，使用该名称提交后先进入后台检测，继续同一事务时返回余额不足 403，最终未创建。

证据 evidence/metaapi-new-broker-accounts.json、metaapi-new-broker-server-search.json、metaapi-lex-server-resolution.json。待用户补充 MetaApi 余额和正确 TOP1 登录信息后继续。新增 provision-only 配置模式不改线上监控来源和账户注册表；凭据和事务只保存在 .private，权限 0600。25 个 Node 测试通过，新增错误类型和敏感响应隐藏验证。

## 充值后继续添加及 easyMarkets 只读账户（2026-10-29）

充值后 LEX 已按 LexMarkets-Trade 成功添加并部署；当前仍在等待券商连接。Vantage、XM 复用原账户恢复部署，DEPLOYED / CONNECTED，真实终端登录及服务器身份核验通过，分别返回 1415、207 个品种。TOP1 仍因 E_AUTH 等待更正登录信息，未重复尝试已知失败的密码。

easyMarkets 已按已知服务器目录中的 easyMarkets-Live 添加并部署，真实账户身份核验通过，终端 investorMode=true、tradeAllowed=false，145 个品种。只使用用户提供的只读密码，没有下单或交易权限试验。证据 evidence/metaapi-easymarkets-account.json、metaapi-easymarkets-server-search.json；汇总 evidence/metaapi-new-broker-accounts.json。新账户仍采用 1 槽 / 2.5 秒基础配置，本次仅配置 MetaApi 交易账户，不改变监控 Worker 账户注册表。

## LEX 连接复核（2026-10-29）

LEX 最初 DEPLOYED / DISCONNECTED，真实账户信息读取超时。随后在重启请求发出前，MetaApi 已自行变为 CONNECTED；不能将连接恢复归因于重启。对现有实例执行一次 redeploy（HTTP 204），未修改凭据、资源槽或报价间隔。重启后 DEPLOYED / CONNECTED，真实终端登录与 LexMarkets-Trade 服务器身份一致，券商 Lex Markets Ltd.；目录返回 10254 个代码。EURUSD、XAUUSD、USDJPY 两次读取均返回新时间戳与有效 Bid/Ask，后次样本均在 30 秒内。目录总数不代表全部品种均可交易或都有新鲜报价。证据 evidence/metaapi-lex-connection.json。仅核验 MetaApi 接通，未将 LEX 加入监控 Worker 来源。


## 新增四来源加入生产比价与合约属性（2026-10-29 12:41 CST）

- 最终版本 95bbfacc-2179-49b9-8629-9c3e51e660b0，主域名 https://market-monitor.chenwei1996.com 。Vantage / XM / LEX / easyMarkets 私密账户配置已加入 Worker 注册表，两页来源列表、主源、原生品种、跨源分组和状态面板生效。TOP1 仍因 E_AUTH 未创建，本次没有重试已知失败的密码。
- 完整目录通过只读 MetaApi 同步握手取得，真实终端身份先行核验。四家数量 1415 / 207 / 10254 / 145，源端目录、发布属性和可选品种逐一对应；全部 12021 条标准化字段与 raw 规格核对一致。Exness 355 与 HonorPro 63 保留，总数 12439。MetaApi 未提供的字段仍为空；目录条目数不代表全部当前可交易或有新鲜报价。
- 根据实账号规格补充 XM GOLD_ / SILVER_、已核验的现金指数及股票别名；保留克重黄金、期货到期、24/7、24H、币种差别及账户内歧义，不静默换算计价。当前 315 个跨源组，不宣称全部 315 组当前都存在有效行情。原生未匹配品种仍可查看。
- 分批导入以任务租约校验、暂存、完整性计数和最终原子发布实现，最多每批 500 条。后台 REST 同步也改为分批发布，旧快照保持可用。目录按 500 条分页保存在 SQLite，避免单条值超过 2MiB；大响应按 500 条读取并流式返回，支持全部属性 / CSV 导出。运行中旧任务被新导入取代时，不得覆盖新快照或标记新任务失败。
- 初次生产验收发现旧 ContractRoom 活跃实例仍按旧代码响应未知路径，未真正发布新目录；已使用 v8 rename 迁移到 ContractStoreRoom，保留 SQLite 命名空间及旧合约，再重新导入。暂存与发布响应增加 accepted 计数校验，不能仅凭 HTTP 200 认定导入成功。迁移后逐源真实读取与全字段核验通过。
- LEX 初次订阅到未就绪冗余实例时没有报价，现有故障切换切到主实例后接通，未更改密码或增加资源。LEX 已读到外部配置为 4 槽 / interval=0；Vantage / XM / easyMarkets 为 1 槽 / 2.5 秒。页面如实显示每 tick 或上游 2.5 秒，未将 WebSocket 推送说成无间隔逐笔。
- 最终 45 秒新推送（不含 snapshot）：黄金 Exness 73 / HonorPro 79 / Vantage 48 / XM 23 / LEX 473 / easyMarkets 34；USDJPY 34 / 49 / 13 / 23 / 198 / 53；USDCAD 6 / 12 / 6 / 4 / 83 / 52。六源连接与身份核验、原生代码和 bid / ask / UTC time 一致，最后样本新鲜。短时采样不保证永久零丢包。
- 26 个 Node 测试、TypeScript 和实际 workerd / SQLite 集成通过。覆盖四新账户真实协议隔离、超过 2MiB 的 4000 合约目录、未完成快照不可见、大导出不漏行、导入替换进行中同步、身份拒绝和旧历史保留。修复相同比价 ID 增加来源时页面主源可选项不刷新的问题。前端脚本语法检查通过。
- Chrome 看到六源已连接、12439 合约与 315 组、黄金六源 Bid/Ask/偏离与图例；合约页看到总数、四个新增筛选选项，并筛选 LEX、搜索 XAUUSD、打开详情检查真实每手 100 / digits 3 / swap -87.54 与 21.57 / 周三 3 倍 / 时段及保证金未提供说明。截图 expanded-sources-comparison.png、expanded-sources-lex-contract.png 已视觉检查。
- 证据 evidence/expanded-sources-live.json、各来源 *-catalog-import.json、deployment-latest.json。凭据、全量采集规格与私密连接文件只在 .private，权限 0600；没有交易调用。

## 移除尚未接通来源（2026-10-29）

版本 cbfabf0f-c22c-4517-9b18-e5a6a4063570 已部署。按用户要求，从 SOURCES 移除 Binance / Bybit / ChuangFu / Equiti / Pyth / WeTrade，只保留已接通六家 MT5。两页来源选项、报价行、图例和同步任务入口均由该配置生成。移除 Binance / Pyth 遗留的 BTCUSDT / ETHUSDT 空行情选项。TypeScript 检查通过；线上 config、合约目录与黄金 snapshot 的来源白名单验证通过，移除来源的属性查询均返回 0，现有 12439 合约与 315 比价组保留。证据 evidence/source-menu-cleanup.json。


## Lex App ws 接入与菜单优化（2026-10-29 14:50 CST）

- 最终生产版本 `d3d6ddfe-6416-4686-9a63-4e7565bdbb30`，https://market-monitor.chenwei1996.com 。新增 `lexapp`，独立于原 LEX MT5；来源配置、报价表、主源、图例和属性筛选中紧跟 LEX。没有重新加入已移除来源。
- 按 trader-market-wss 实际 Java TickerPushMessage / WebSocket handler、trade-app 实际客户端协议核对。地址取自 App `.env.test`：trade-app.trade777.online 与 trader-market-wss.trade777.online，是已部署测试环境。原服务工程无代码变更，git status 干净。公开行情匿名，只申请一次性 30 秒 Ticket；每次重连重新申请，Ticket 不输出和保存。订阅 instrumentId、每批 20、PING、断线退避、200 品种上限与订阅租约已实现。
- 目录分页和详情分批同步，以队列、租约、重试和暂存/完整后原子发布实现。159 原生/159 发布/159 可选一致，158 个可归组，1 个保留单源；总计 12598 合约与 428 比价组。不能把可选目录数量解释为全部同时有新鲜行情。保留币种、到期与歧义约束，新增 App FRA40 核验别名；未进行静默价格乘手数或换币。
- 行情是 TICKER 事件推送，无 REST 价格轮询。保留原始 bid/ask 十进制字符串、sourceTimeMsc、publishedTimeMsc、flags、stale、marketStatus；拒绝错误 ID、精度、未来时间、倒序和重复事件。实际当前消息不带 sourceEpoch/sourceSequence，只在提供时校验游标。上游约 250ms latest-only 合并，不能宣称逐原生 tick 无损归档。
- 真实 App 源有时在新时间戳上返回 stale=true / STALE；监控保留价格和原时间并显示过期，暂停该源偏离计算。用户已告知该源端行为，不覆盖原值或伪造活跃状态。
- 45 秒生产真实验证通过：XAUUSD 135 条新消息（26 条源端 stale）、EURUSD 53（8）、USDJPY 36（7）、USDCAD 53（10）；均排除初始 snapshot，与同时直连源端 WS 样本的 instrumentId、raw bid/ask、UTC time、stale 一致。最后样本年龄 814/1608/1508/1876ms，连接 reconnects=1、285 条写入、rejected=0。证据 `evidence/lex-app-live-verification.json`，不能据此推断所有 159 品种时效。
- 属性源详情完整保留，显示真实 point/digits、手数/大小、币种、库存费、Etc/UTC 交易时段、买卖方向保证金比例；没有提供的字段显示未提供。Safari 实际筛选 Lex App ws 得到 159 条、搜索 XAUUSD 仅 1 条，详情每手100、digits3、swap -87.54 / 21.57、周三3倍、方向初始/维持比例2及金额未提供均可见。截图 `lex-app-contracts-159.png`、`lex-app-contract-details.png`。浏览器成功切换 Lex App 主源，并看到独立 Tick 与图表图例，截图 `lex-app-comparison.png`。
- 菜单慢的实测原因包含约 4.4MB 全量配置传输、12k 原生 select 选项、3500 Tick 行高频更新。合约页改轻配置/首屏属性并行加载，配置787字节、单次实测769ms；100条属性752ms。完整比价配置仍需约3.8秒（受网络和目录冷缓存影响），已增加初始/导航/筛选的转圈状态。品种菜单最多200项，搜索覆盖全量并保留当前选择；追加12598条目录的筛选回归测试。Tick默认最近300行、100/全部可选、每源500条保留与CSV范围不变，绘制以100ms合并更新，行情接收/存储没有改成定时取价。
- 品种目录并发读、同 Worker 并发请求共享重建；目录未变时前端不重建下拉 DOM。属性请求取消过期请求，后台刷新不会抢占手动查询。28个Node测试、TypeScript、两个实际workerd/SQLite集成与前端脚本语法检查均通过。上线菜单顺序、轻配置体积、12598总数、428组和App159/connected已核验，证据 `menu-performance.json`、`deployment-latest.json`。没有交易调用或资源槽配置改动。


## 账户工作台、公开读取与 Lark 报警（2026-10-29）

- 已接入六家 MetaApi 账户概览、MetaStats 查询、历史 K 线/Tick、Billing 查询。按用户最终指示，仅移除交易统计菜单，其旧 hash 回到账户概览；账户、历史、费用账单和报警四个新入口保留。没有开通 MetaStats。官方 enableFeaturesOrApis 文档说明收费且会暂停终端，用户明确选择暂不开通，本次未发启用请求。
- 六家账户身份核验和资金字段读取通过；账单余额、状态、待结单、已生成账单接口均通过。Exness 黄金 30 根历史 K 线、下一页无重叠、UTC 与原生代码验证通过；历史 Tick 上游返回空数组，如实显示空结果。MetaStats 返回 FEATURE_DISABLED，不能把错误或空值展示为统计为零。详细样本仅存 .private，摘要 evidence/portal-live-verification.json。
- 口令机制最初实现并做了会话/CSRF测试；用户明确要求取消口令后改为 PORTAL_PUBLIC_READ=true，已解释公开站点访客可以查看这些数据。访问模式由环境显式控制，后台管理与 Lark 测试仍需 INGEST_TOKEN。上游密码/Token、支付方式、团队用户清单不返回前端。
- Lark 使用已授权目标群机器人，Webhook 置于 Worker secret。Cloudflare 每分钟 Cron 读取现有状态/活跃订阅健康度，不轮询价格、不打开交易接口。SQLite 保存异常生命周期与待发送消息，持续确认、去重、恢复、退避重试已通过实际 workerd 集成。公开的报警中心只读，发送测试为管理接口。真实通道测试 code=0、attempts=0，事件 ec789f70-850c-48d6-99c3-7865d670d721，evidence/lark-live-verification.json；不能将接口确认等同于群成员已读。
- 规则：断连持续120秒；心跳年龄90秒并持续确认；同步失败300秒；报价60秒未更新/源端stale、至少2同品种新鲜对照源、持续120秒；连续恢复60秒。休市、闲置、人工停止不触发对应报价/连接项。仅覆盖活跃订阅及后台基准订阅，不宣称全12598合约都持续订阅。网络不确定时通知可能重发，事件ID可识别；自身Cloudflare停机须外部监控。
- 30个Node测试、TypeScript、Portal与Alerts实际workerd/SQLite集成，以及既有MetaApi/LexApp集成通过。后续菜单移除仅做前端语法和TypeScript检查、上线导航核验；未反复请求计费统计。部署最终版本与菜单/报警Cron核验见 evidence/portal-menu-final.json。

2026-10-29 菜单调整：按用户最新要求移除账户概览入口，保留多源比价、合约属性、历史行情、费用账单、报警中心。旧账户概览链接回到历史行情；只移除菜单与对应前端路由。
