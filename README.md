# MyBus

## Git 推送与 Pages 发布

`main` 分支保留项目源码，`gh-pages` 分支仅包含 `public/` 网页文件。创建 GitHub 空仓库后，可按以下方式推送与发布，无需自行编写定时采集 Action：

```bash
git remote add origin <仓库地址>
git push -u origin main
git subtree split --prefix public -b gh-pages
git push origin gh-pages
```

在仓库 Settings → Pages 中选择 Deploy from a branch、`gh-pages`、`/(root)`，保存后使用其发布网址。后续修改后提交 main，再运行 subtree split（已有本地 gh-pages 时可用 `git subtree push --prefix public origin gh-pages`）同步网页。不要选择不受支持的 `/public` 发布目录。

`config.local.json`、`evidence/private/`、构建包与缓存不会提交；用户同意公开的默认两组通勤配置会随网页发布。Pages 自身会显示部署运行记录，不需要定时请求公交数据的工作流。

## 当前通勤页面

两张卡现在都提供单独刷新按钮：可以在任何时段只查询指定的一趟，并在主源不可用时为该趟尝试应急源。另一张卡保持原结果；手动应急也计入原有出发 3 次／回家 2 次限制。未自动使用应急源的卡片改为“可单独查询”，同时如实说明主源暂不可用。

2026-12-17 应急更新：已对两个固定站台实测 ApiZero 并加入自动切换，当前通勤方向在主源故障或缺预测时可尝试匿名应急查询。备用按本机滚动 24 小时早上最多 3 次、晚上最多 2 次计数，失败也计入；免费额度有限，不是持续刷新保障。页面显示真实来源和查询时间，主源与备用分别冷却。详见 [候选复核与应急备用](docs/Provider_Redundancy_2026-12-17.md)。

2026-12-17 早间确认：共享接口返回 Cloudflare 1027（免费每日请求额度耗尽），且错误响应未开放跨域读取。当前没有有效 ETA，查询未恢复。已减少同源无效重试、让七天内已核对站台直接查询，并放缓连续连接失败后的自动轮询；手动重试仍可用。详见 [早间故障证据与修正](docs/Reliability_2026-12-17.md)。

2026-12-16 更新：自动刷新与手动刷新已分开。成功后手动按钮仅有 5 秒防连点，失败或缺预测后立即可重试；只有真正的 429 限流才等待服务要求的时间。新增同服务“最近来车”备用查询与本机最近十次诊断。源可靠性尚未通过通勤实测，不能把空列表当作确定无车。详见 [本次修正与验证](docs/Reliability_2026-12-16.md)。

用户已明确选择将两组通勤设为公开默认值，存放在 `public/config.default.json`。部署后的网页在任何新设备上首次打开即自动加载，不需要导入配置。个人查询历史、凭据和 Cookie 不随之公开。

本地启动使用以下命令，可从 `config.local.json` 覆盖默认设置，并保存至该浏览器 LocalStorage：

```bash
python3 scripts/serve.py
```

访问 <http://127.0.0.1:8000/>。首次明确同意使用 `ts-api.tundrey.com` 后，之后每次打开自动查询两组下一辆车。桌面固定早上在左、晚上在右；手机固定早上在上、晚上在下。北京时间只用于当前场景提示，不改变卡片位置。前台每分钟刷新，后台暂停，回到前台按频率限制刷新。没有 ETA 时显示未知或暂无车辆，不用时刻表代替实时数据。

网站公开默认值包含用户同意公开的两组线路、站点、乘车方向及已核对的公交站台信息。其他本地设置与个人查询证据仍保存在 Git 忽略文件中。本地服务器仅绑定 127.0.0.1，`/__local_config` 不属于发布用静态目录。页面仍支持导入/导出以覆盖默认值；导入文件和公开默认值均不能自行授予服务连接权限。

运行 `python3 scripts/package_site.py` 生成 `dist/mybus-pages.zip`，其中包括网页、配置、模块文件及 `.nojekyll`。解压后将里面的文件上传到 GitHub 仓库根目录，Pages 选 main 分支的根目录即可；不要直接上传 ZIP 文件。

环线按“上车站＋后续途经站”匹配物理站台；同名站点 ID 可能相同，不能仅按站名、sId 或方向 0/1 区分。7 项前端核心测试覆盖环线同名站台、错误方向、非法 ETA、北京时间切换与配置字段约束：

```bash
node --test tests/commute.test.mjs
```

下文保留 P0 公共站点探测工具的使用方式和历史证据。

上海个人公交站牌。当前完成的是 **P0 接口探测工具与浏览器验证页**，尚未作为日常通勤产品发布。

任务书见 [docs/Development_Plan.md](docs/Development_Plan.md)，实际证据与判断见 [docs/P0_Data_Source_Report.md](docs/P0_Data_Source_Report.md)。仅使用公开测试站点；它们与用户住址、公司或实际通勤无关。

## 运行接口探测

需要 Python 3.11+ 和 curl，无第三方 Python 依赖。在本目录运行：

```bash
python3 scripts/probe.py --provider chelaile --line 71 --stop 凯旋路 \
  --samples 5 --interval 60 --origin https://andydaodao.github.io \
  --output evidence/private/probe.json
```

工具先按精确线路名解析两个方向的线路 ID，再从线路详情查真实站台 ID、站序与 WGS-84 坐标，然后分别查询到站。不会将不同来源的方向编号互换，不从站数或车辆位置推算 ETA。

每方向的采样起点间隔至少 60 秒，最多 30 轮。超时 20 秒（连接阶段最多 8 秒）；无隐藏自动重试。遇到 401、403、429 停止采样，保留失败记录，不绕过验证页。默认结果保存在 Git 忽略的 `evidence/private/`；个人通勤信息必须保持在此目录。

实时采样只有每次均取得有效 ETA 时退出码才为 0；失败或未取得 ETA 时为 2，中断为 130。无车也可能使探测退出非零，不等于服务故障。退出码不代替 P0 验收结论。

Code410 只做一次可用性检查，成功后可检查反方向；遇访问限制立即停止：

```bash
python3 scripts/probe.py --provider code410 --stop 延安东路西藏中路 \
  --samples 1 --output evidence/private/code410.json
```

用户补充的 `ark930/shanghai-bus` 已审查，只检查其旧公开页面可达性，不模拟微信客户端或运行原项目：

```bash
python3 scripts/probe.py --provider ark930 --samples 1 --output evidence/private/ark930.json
```

它的 Flask API 是自部署服务路径，不能直接作为公网数据源。当前旧上游域名无法解析，且仓库未声明许可证，暂只参考接口设计。

ApiZero 每次运行只发一个匿名请求，不轮询，不接受或储存 API Key：

```bash
python3 scripts/probe.py --provider apizero --apizero-type cities
python3 scripts/probe.py --provider apizero --apizero-type stations --stop 凯旋路
python3 scripts/probe.py --provider apizero --apizero-type query --stop 凯旋路 --platform 1
```

每种测试使用不同 `--output` 可保留全部证据。ApiZero 文档的匿名额度为每天 5 次，普通登录账号为每天 20 次；不要照搬车来了采样频率。城市列表、站名搜索成功不代表实时数据已验证。`--platform` 是站台序号，不能当作其他来源的线路方向。Key 接入需要后端 Secret，后续另做；本项目没有创建账号、购买配额或部署外部服务。

## 浏览器跨域验证

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory public
```

访问 <http://127.0.0.1:8000>，点击“查询到站”。页面会从真实接口解析上海 71 路“西藏中路”两个方向，再用站牌卡片显示终点、预计到站分钟、下一班与查询时间。缺少 ETA 显示“时间未知”，无车与请求失败分别处理；技术数据放在默认折叠的“查看接口诊断”中。

没有示例到站数值、定时表、假倒计时、Service Worker 或后台轮询。每轮至少间隔 60 秒，按钮显示剩余冷却时间；数据超过 90 秒标为过期，不把本地倒计时当成车辆接近。同一页面内缓存已核对的线路与站台信息，后续只刷新到站请求。只向固定候选服务发请求，不接受任意 API URL。

浏览器的 `window.probeResult` 和页面显示相同诊断结果。请求本身不写入后端；浏览器仍会把查询参数发给所选 API 服务。测试页显示的 Origin 是实际页面 Origin。

macOS 可用系统 WebKit 引擎自动执行同一测试页，无需下载浏览器、启用 Safari 远程自动化或读取 Safari 个人资料：

```bash
swiftc -module-cache-path /tmp/mybus-swift-cache scripts/browser_probe.swift -o /tmp/mybus-webkit-probe
/tmp/mybus-webkit-probe evidence/private/browser.json
```

保持本地 HTTP 服务器运行。WebKit 使用非持久化浏览器存储，保留默认网页跨域检查；最多等待 110 秒，失败不会标记通过。

curl 手动添加 Origin 只证明服务端响应头；不等于浏览器跨域测试通过。尚未发布的 GitHub Pages Origin 必须在实际部署后再验收。国内手机 Wi-Fi/移动网络、不同日期的稳定性与实地到站准确率也分别记录，不能由本机一次成功推出。

## 本地验证

```bash
python3 -m unittest discover -s tests -v
node --check public/probe.js
python3 scripts/report.py
```

离线测试覆盖非法 ETA、零秒、已过站车辆、方向/线路/站序不匹配、无车与未知数据、时间戳矛盾、响应头解析和脱敏。测试构造数据仅存在于单元测试中，不作为实时接口证据或页面占位数据。

`evidence/2026-12-15-*.json` 只包含本次公开站点的脱敏观察；车牌、客户端 IP 已移除或遮蔽，车辆 ID 作稳定哈希。不会保存 Cookie、认证头、Cloudflare 验证页正文。

## 后续实现与发布

先确认可长期使用的数据服务与配额，再做主源适配器和正式手机界面；之后一起创建独立 GitHub 仓库、配置 Pages、实测手机网络，再输入两组实际通勤配置。现阶段不把探测页当作完成的通勤站牌。

已阅读理财项目的 `deploy-pages.yml`、构建入口及静态生成代码。可复用 `configure-pages → upload-pages-artifact(public) → deploy-pages` 的发布结构。公交查询由浏览器按需触发；不复用理财扫描、定时采集、状态文件提交或业务数据。本次没有修改该仓库。
