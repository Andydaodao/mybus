# MyBus — 上海个人实时公交电子站牌

> Codex 开发任务书 / V1.1（修正为早晚两组通勤场景）
> 资料核查日期：2026-12-15
> 建议独立仓库：`mybus`（名称可自行调整）

## 1. 项目背景与目标

用户在上海上下班，本项目仅关注两组固定公交查询场景：早上从家出发乘公交前往地铁站；晚上下地铁后乘公交回家。线路、上车站点、方向基本固定，但公交到站不准时。冬天希望在家中或地铁站内等待，接近到站时才前往公交站，避免在室外长时间等待。不额外纳入地铁与公司之间的换乘场景。

开发一个手机优先的轻量网页：打开即显示预设公交的最近一班、下一班（如果数据源支持）、预计到站分钟数、数据更新时间和建议出发时间。不需要每天打开地图、输入线路、选择站点或定位。

目标：GitHub Pages 发布，手机浏览器收藏或添加到主屏幕即可使用；优先免费、低维护、无持续运行的个人电脑。国内移动网络下无需 VPN 是重要验收目标，而非已确认的能力。

**开发原则：先 P0 验证真实实时数据，再实现 UI 和部署。禁止用模拟数据、固定时刻表或前端倒计时冒充实时公交。**

## 2. 已有项目参考

用户以前已实现 GitHub Pages 项目：

- https://github.com/Andydaodao/wealth-product-monitor
- 参考 README：https://github.com/Andydaodao/wealth-product-monitor#readme

已核查其公开 README：项目有本地 FastAPI 版本、GitHub Actions 云端扫描与静态页面发布；个人持仓使用浏览器 `localStorage`，不上传 GitHub。静态页面通过 `scripts/build_site.py` 生成 `public/`，README 说明可在 Pages 设置中选择 GitHub Actions 发布。

请 Codex 阅读其 `.github/workflows/` 和静态站点生成相关代码，复用适合的发布流程、页面状态展示和本地配置思路。不要修改原理财仓库，也不要复制其中的个人数据或不相关业务逻辑。

关键差异：理财净值可定时更新，公交 ETA 必须在手机打开或刷新网页时即时请求。GitHub Actions 只负责构建、测试和发布，不负责实时数据采集。Actions 的定时任务最短间隔为 5 分钟且可能延迟。

## 3. 数据源候选与调查顺序

以下文档和仓库地址已核查存在；尚未完成上海目标线路的真实返回、准确率、授权、CORS 和移动网络可达性测试。开源代码存在不代表其上游接口仍有效或获得授权。

### 3.1 Code410 实时公交（P0 首选，低接入成本）

- 文档：https://www.code410.com/api/231
- URL：`https://api.code410.com/api/traffic/bus`
- 方法：GET，文档标注 JSON、免费开放；站点整体有调用限制，实际限制以服务方为准。
- 参数：`city`（城市）、`site`（站点名称）、`backward`（省略为默认方向，传 `1` 切换方向）。

PowerShell 测试（替换真实站名）：

```powershell
$station = [uri]::EscapeDataString('实际站点名称')
$city = [uri]::EscapeDataString('上海')
$url = "https://api.code410.com/api/traffic/bus?city=$city&site=$station"
Invoke-RestMethod -Uri $url -TimeoutSec 15 | ConvertTo-Json -Depth 20
Invoke-RestMethod -Uri "$url&backward=1" -TimeoutSec 15 | ConvertTo-Json -Depth 20
```

重点验证上海城市名称是否可识别、两种方向是否覆盖目标站台、能否精确筛选线路、返回 ETA 单位和多班次情况、数据更新频率、空结果含义。不能把 `backward` 的取值直接当作所有线路的统一上下行定义。通过实际返回与终点站匹配确认。

还要在本地 HTTP 页面及实际 GitHub Pages Origin 下验证 CORS，不能只凭 curl 成功判断浏览器可用。之前尝试获取上海站点数据未取得有效响应，因此当前状态为未验证，不承诺此接口可用。

### 3.2 ApiZero 实时公交（有 Key 的备选）

- 产品文档：https://apizero.cn/marketplace/bus-realtime
- 机器可读接入文档：https://apizero.cn/aidocs/bus-realtime/raw.md
- URL：`https://v1.apizero.cn/api/bus-realtime`
- 方法：POST JSON，API Key 鉴权，配额及费用以实际账号和文档为准。

文档提供城市、官方站名、线路和车辆查询能力。优先查询官方站台 ID，解决同名站与不同方向问题。参数包括 `type`（例如 `query`）、`city`、`station`、`station_id`、`direction`。这里 `direction` 是站台序号，不能直接与其他接口的上下行值互换。

P0 阶段按官方 Markdown 说明完成鉴权和请求；验证上海覆盖、实时 ETA、频率限制、费用和个人使用授权。不要在 GitHub Pages JavaScript 中写入 Key；需要后端安全代理时再部署。

### 3.3 上海随申行开放平台（官方接入候选）

- 开放平台：https://open-web.shmaas.cn/docs/guide/
- 公交路线：https://open-web.shmaas.cn/docs/public-traffic/查询公交路线/
- 到站详情：https://open-web.shmaas.cn/docs/public-traffic/查询公交到站详情/
- 路径：`/api/v1/bst/queryBusLine`、`/api/v1/bst/getBusStopArriveDetails`
- 到站请求包含 `cityCode`、`lineId`、`lineName`、`stopId`、`stopName`、`direction`（0/1）。

按网关说明确认个人开发者资格、授权申请、签名、IP 白名单及其他限制。如果无法获得正式接入资格，记录原因后跳过，不绕过限制。适合有条件时作为长期稳定数据源。

### 3.4 GitHub 开源项目（并行阅读，验证后再选用）

| 项目 | 可借鉴内容 | 注意事项 |
|---|---|---|
| [ark930/shanghai-bus](https://github.com/ark930/shanghai-bus) | 上海公交 HTTP 服务接口设计、线路/站点/方向、秒级 ETA、距离、车辆状态 | README 的接口是该项目服务的接口，不是已经验证的公网 API；检查上游有效性、许可与使用授权 |
| [gyfstephen/shanghai-bus](https://github.com/gyfstephen/shanghai-bus) | 上海公交查询实现 | 检查最新代码、依赖和上游可用性 |
| [hebingchang/shanghai-realtime-bus](https://github.com/hebingchang/shanghai-realtime-bus) | Python `shbus` 数据模型、站序与秒级到站信息 | 旧线路查询已废弃；涉及非公开数据处理，作为参考，不以破解或规避访问控制为接入方案 |
| [PeanutSplash/chelaile-mcp](https://github.com/PeanutSplash/chelaile-mcp) | 车来了 MCP；`bus_search`、`bus_get_line_detail`、`bus_get_line_realtime`、`bus_refresh_lines`，城市刷新策略 | MCP 是开发调研工具，不应要求最终手机网页运行 Codex/MCP；确认上游授权 |
| [Justintunsday/chelaile-api-server](https://github.com/Justintunsday/chelaile-api-server) | 将公交能力包装成 REST JSON，`/v1/search`、`/v1/lines/detail`、`/v1/lines/realtime`；有 Worker/Vercel 部署参考 | 优先阅读其 HTTP 文档和结构；项目自述的在线服务未验证，不能直接假定可用或无限制 |
| [2107596808/hacs-chelaile](https://github.com/2107596808/hacs-chelaile) | Home Assistant 固定线路监控、状态更新、个人电子站牌思路 | 涉及小程序上游接口；仅在授权允许时使用 |
| [liuweiGL/shanghai-bus-wx](https://github.com/liuweiGL/shanghai-bus-wx) | 手机界面与公交到站信息展示 | 参考 UI，检查许可证及接口状态 |
| [JerryChin/shanghai-bus-api](https://github.com/JerryChin/shanghai-bus-api) | 上海公交线路与站点 ID 的历史资料 | README 明确指出接口非公开且有访问控制；仅供理解数据模型，不尝试规避 |

车来了 HTTP 项目补充文档：https://justintunsday.github.io/chelaile-api-server/API.html

请优先研究 Code410 与 `chelaile-api-server` 的适用性，同时保留 ApiZero 的正规 Key 接入路线。如果有更新、更稳定且允许使用的公开数据源，也可作为候选，但须记录实际证据。复用代码前检查许可证（含依赖）、上游条款与调用频率要求。不开启破解、伪造认证或绕过访问控制的工作。

## 4. P0：真实数据验证（先完成再写正式页面）

用户尚未提供真实线路与站点，Codex 可以先研究接口并编写 probe 工具；涉及目标线路的验证时再向用户收集以下两组配置，不要猜测其住址或公司地址。

| ID | 场景 | 线路 | 上车站 | 方向/终点站 | 到站台步行分钟 |
|---|---|---|---|---|---|
| am-home | 早上：家 → 地铁 | 待填 | 待填 | 待填 | 待填 |
| pm-home | 晚上：地铁 → 家 | 待填 | 待填 | 待填 | 待填 |

允许先用一条用户真实线路验证；两组配置可分别验证。不要把实际通勤信息写进公开仓库。

P0 验证内容：

1. 获取目标线路、真实物理站台、方向和站序/ID，至少确认一条线路的正确方向。
2. 在服务允许的频率下多次取样，确认 ETA 来自上游实时响应而非时刻表；保存脱敏响应样本、HTTP 状态和耗时。
3. 与可信公交查询渠道和实地到站对照：优先覆盖早晚高峰，建议至少 5 次实际到站记录，记录误差、漏车和方向错误。无需在本阶段搭建复杂历史数据库。
4. 记录源数据时间戳（如有）、缓存年龄、查询时间、最近两班车是否可用，以及无车、停止运营、未知 ETA 的区别。
5. 验证 CORS、HTTPS、国内手机网络可达性、请求延迟及限流；若有 Key，明确月成本和频率预算。
6. 输出 `docs/P0_Data_Source_Report.md`，列出每个来源 PASS / FAIL / BLOCKED / NOT_TESTED、证据与失败原因，推荐主源、备源及原因。没有可用实时源时明确阻塞，不用模拟数据宣称 P0 成功。

P0 通过条件：真实目标线路、正确站台和方向、可获得可解释的实时 ETA（或明确数据限制），且至少一种可行部署路径。正式日常使用前还应完成手机网络和实地到站验证。

## 5. 技术架构

### 5.1 首选：纯静态 GitHub Pages

```mermaid
flowchart TD
  A[手机浏览器 / 主屏幕快捷方式] --> B[GitHub Pages 静态前端]
  B --> C[BusProvider 数据适配器]
  C --> D[获准使用的实时公交 API]
  B --> E[LocalStorage 通勤配置]
```

适用条件：数据源 HTTPS、允许目标网页跨域请求、无需保密凭据，且国内手机可直接访问。使用 HTML/CSS/原生 JavaScript（ES modules），优先不引入大型框架。不需要数据库或常驻本地电脑。

### 5.2 备选：静态前端 + 轻量 API 后端

如果数据源不支持 CORS、需要保管 Key 或需服务端 SDK，增加轻量 HTTP 服务（Cloudflare Workers、Vercel Functions 或其他实际可达的托管平台），按需向上游查询。

```mermaid
flowchart TD
  A[手机浏览器] --> B[GitHub Pages]
  B --> C[受限公交 API 后端]
  C --> D[实时公交数据源]
  C --> E[服务端 Secrets]
```

后端要求：仅允许固定上游和指定查询参数，不做任意 URL 代理；输入验证、超时、限流、适度短缓存、敏感信息脱敏、明确费用上限。CORS 白名单不是身份认证；若需防止公开接口被滥用，应采用实际认证或受限服务设计。API Key 放平台 Secret/环境变量，不能进入前端、构建产物、日志、Git 历史或公开 JSON。验证国内手机网络到前端及后端的访问；若 GitHub Pages 不稳定，保留可迁移到其他静态托管的能力，不以必须开 VPN 为最终解决方案。

GitHub Pages 默认是公开静态站点，不等于登录 GitHub 后才能访问。V1 默认不需要账号，个人线路仅存本地。若必须私有访问，后续单独设计认证和托管，不依赖隐藏 URL。

## 6. 数据模型与适配器

统一接口建议：

```ts
interface BusProvider {
  resolveStop(input: StopConfig): Promise<ResolvedStop>;
  getArrivals(stop: ResolvedStop): Promise<ArrivalResult>;
}
```

这是接口草案，不要求使用 TypeScript。各数据源独立适配，禁止将不同数据源的方向编号、站点 ID 或时间单位混用。优先使用经验证的主源，备源切换时标注来源，不把不同来源的车辆简单合并。

归一化结果示意（仅 schema 示例，不是真实响应）：

```json
{
  "provider": "example",
  "status": "ok",
  "line": "示例线路",
  "stopName": "示例站点",
  "destination": "示例终点",
  "fetchedAt": "2026-12-15T08:00:00+08:00",
  "sourceUpdatedAt": null,
  "arrivals": [
    {"etaSeconds": 420, "stopsAway": 3, "distanceMeters": null, "vehicleId": null}
  ]
}
```

- 时间统一秒，时间戳使用带时区 ISO 8601；展示按 Asia/Shanghai。
- `etaSeconds`、`stopsAway`、距离和车辆 ID 缺失均为 `null`，不编造。
- 状态建议：`ok` / `no_vehicle` / `out_of_service` / `unknown` / `error` / `stale`。仅在来源明确时判断无车或停运；接口报错不等于无车。
- 最近班次按有效 ETA 排序；下一班仅在数据支持时显示。
- 获取时间不等于车辆数据更新时间；上游时间戳缺失则显示“源更新时间未知”。
- 若上游只给剩余站数而无 ETA，直接显示站数，不用固定每站分钟数伪造实时 ETA。

## 7. V1 页面需求

### 7.1 主页面（手机优先）

用户打开网页无需搜索、无需定位，默认显示当前时段对应的固定线路，并允许查看早晚两组。

```text
MyBus · 我的通勤             [刷新]
晚间通勤                    18:32:10

地铁 → 家
XX路 · 开往 XX 终点站
XX公交站

          12 分钟
      还有 5 站 · 下一班 25 分钟

步行到站 3 分钟，预留 2 分钟
建议：可以在地铁站内再等约 7 分钟

来源：XXX · 最近查询 18:32:08
[设置]                         [全部线路]
```

上面的数值均为 UI 示例。真实页面不得以示例值占位成实时信息。

必须有：最近班次大字号、站点、终点方向、下一班（如有）、剩余站数（如有）、数据来源及更新时间、刷新按钮、异常提示。早晚自动切换按可配置的北京时间时段，同时允许手动切换早晚两组；非通勤时间可查看两组。支持 iOS Safari 与 Android 主流浏览器。

### 7.2 出发建议

用户设置步行到公交站台的分钟数及安全余量（默认建议 2 分钟，可改）。

`建议等待秒数 = ETA秒数 - 步行秒数 - 安全余量秒数`

- 结果为正：向下取整显示还能等待多久，并提醒以实际车况为准。
- 结果不大于 0：提示现在出发；如果 ETA 小于步行时间，提示可能赶不上，显示下一班（若有），不要保证能赶上。
- 数据过期、缺失、时间戳异常：停止给出出发建议。

### 7.3 刷新与失败处理

- 页面首次打开立即刷新；手动刷新实时请求，不依赖 GitHub 重新部署。
- 回到前台立即按允许频率刷新；可选前台自动刷新，建议 30–60 秒起步，遵守数据源实际限流与成本预算。
- 后台或隐藏标签页暂停轮询；同站请求合并，防止连续点击造成重复请求。
- 请求超时、429 限流及网络断开应明确展示；限流退避，尊重 Retry-After，不无限重试。
- 保留最近一次成功结果时，明确标注旧数据及年龄；建议初始过期阈值 90 秒（按数据源验证调整）。不允许网络断开后前端倒计时伪装车辆持续接近。
- PWA 可作为可选增强：提供 manifest、图标；若用 Service Worker，只缓存静态资源，不让旧 ETA 被当作实时数据。

### 7.4 配置页

支持分别编辑早晚两组固定线路、站点、行驶方向、步行时间、安全余量和通勤时段。V1 不要求额外场景管理。初次配置可用数据源搜索/解析站点，平时无需搜索。保存到 LocalStorage；提供本地导入/导出 JSON（不含 API Key），方便设备迁移。说明清除浏览器数据将丢失配置。

## 8. 建议目录结构

```text
mybus/
├── README.md
├── AGENTS.md                     # 可选：长期工程约束
├── docs/
│   ├── Development_Plan.md
│   └── P0_Data_Source_Report.md
├── scripts/
│   └── probe.mjs                 # 接口验证工具，或使用 Python
├── public/
│   ├── index.html
│   ├── style.css
│   ├── app.js
│   ├── manifest.webmanifest      # 可选
│   └── providers/
│       ├── index.js
│       └── code410.js            # 实际文件随选定来源调整
├── tests/
├── config.example.json           # 仅虚构示例，无真实通勤信息
├── .gitignore
└── .github/workflows/
    └── pages.yml
```

若需要后端再增加 `worker/` 或其他独立服务目录。目录只是建议，不强制复用旧项目 Python 架构。

本地预览示例：

```bash
python -m http.server 8000 --directory public
```

打开 `http://127.0.0.1:8000`，避免直接用 file:// 导致模块或跨域行为差异。

## 9. GitHub Pages 发布与验收

1. 创建独立仓库，例如 `Andydaodao/mybus`（尚未创建），提交无敏感配置的源码与测试。
2. 参考 wealth-product-monitor 的 Pages 工作流，在 push main 或 workflow_dispatch 时构建测试并发布；若直接使用静态目录，也可采用相应静态发布方式。
3. Settings → Pages → Source 选择 GitHub Actions（采用工作流发布时）。
4. 发布后目标地址示例：`https://andydaodao.github.io/mybus/`（仓库名称与发布状态确认后才能确定实际链接）。资源引用使用相对路径，避免项目子路径 404。
5. 在手机 Wi-Fi 和国内移动网络分别测试，确认不需要用户电脑常开。将网页加入手机主屏幕。

### V1 验收清单

- [ ] P0 数据报告已完成，至少一个授权可用数据源已真实验证。
- [ ] 固定两组通勤配置可保存、修改、恢复；正确线路及站台方向。
- [ ] 打开页面立即查询；手动刷新能获得新的查询结果，而非旧静态快照。
- [ ] 最近一班 ETA 与来源一致；下一班或站数缺失时不伪造。
- [ ] 数据过期、断网、限流、空响应、同名站、多方向、非法 ETA 均正确处理。
- [ ] 出发建议经过边界测试；数据不可靠时停止建议。
- [ ] 手机端无需地图、定位、日常搜索；布局清晰，主要数字一眼可见。
- [ ] GitHub 发布成功，手机网络实测可访问；不能通过时记录具体阻塞。
- [ ] 公开仓库无真实通勤配置、凭据、敏感日志；无无意义定时请求。
- [ ] README 包含部署、数据源限制、费用/配额、配置方法和故障排查。

## 10. 实施顺序与 Codex 工作要求

- P0：阅读参考项目，核验数据源，编写最小 probe，输出真实证据及推荐架构。缺少目标站点时先完成不依赖个人配置的调查与工具准备，再向用户一次性收集必要信息。
- P1：实现主源适配器、归一化模型、配置页、手机主页面、刷新与错误状态；先本地运行。
- P2：部署 GitHub Pages；确有必要才引入后端；完成手机实测与通勤验证。
- P3（可选）：第二数据源、主屏幕体验优化、短期误差统计。暂不做地图、路线规划、账户体系、数据库、复杂 AI 预测或通知系统。

**给 Codex 的执行指令：**

请将本文作为项目开发任务书。首先阅读已有理财项目的发布方式及上述公交项目的 README/必要源码，验证公开接口文档与真实返回，不要先写完整 UI。实现过程中记录测试命令、实际结果和不确定性；P0 未通过不得声称已实现实时公交。优先选择稳定、合法、低成本的最简单路径，尽量避免常驻服务器。待数据源可行后按 P1/P2 实现并提供可运行代码、测试及发布说明。不要修改原理财仓库，不提交真实线路配置或密钥，不为解决接口限制而绕过授权机制。需要用户账号、付费、创建公开仓库或部署外部服务时先说明必要性并取得同意。

## 11. 其他官方参考

- GitHub Actions 调度限制：https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onschedule
- GitHub Actions 调度延迟：https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule
- GitHub Pages 自定义工作流：https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages
