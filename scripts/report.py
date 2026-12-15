#!/usr/bin/env python3
"""Regenerate the public-stop P0 report from checked-in observations."""
import json
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from probe import summarize

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'evidence'


def load(name):
    path = EVIDENCE / name
    return json.loads(path.read_text()) if path.exists() else {}


def local_time(iso):
    return datetime.fromisoformat(iso).astimezone(ZoneInfo('Asia/Shanghai')).strftime('%Y-%m-%d %H:%M:%S') if iso else '未知'


def build_report():
    main = load('2026-12-15-chelaile-71.json')
    records = main.get('records', [])
    stats = summarize(records)
    rows = [r for r in records if r.get('kind') == 'realtime']
    count = stats['realtimeRequests']
    success = stats['validEtaResponses']
    success_rate = f'{success / count:.1%}' if count else '未采样'
    browser = load('2026-12-15-browser-localhost.json')
    browser_status = browser.get('browserCors', 'NOT_TESTED')
    browser_eta = browser.get('realtimeEta', 'NOT_TESTED')
    browser_details = '\n'.join(f"- 方向 {d['direction']} → {d['destination']}：实时标志 `{d['realData']}`，ETA（秒）`{d['etaSeconds']}`。" for d in browser.get('directions', []))
    sample_table = '\n'.join(
        f"| {r['sampleIndex']} | {local_time(r['fetchedAt'])} | {r['resolvedStop']['direction']} | "
        f"{r['httpStatus'] or '无响应'} | {r['curlExitCode']} | {r['elapsedMs']} | {r['normalized']['status']} | "
        f"{', '.join(str(a['etaSeconds']) for a in r['normalized'].get('arrivals', []) if a['etaSeconds'] is not None) or '—'} |"
        for r in rows)
    direction_table = '\n'.join(
        f"| {direction} | {s['requests']} | {s['successfulHttpRequests']} | {s['distinctVehiclePositions']} | {s['distinctEtaLists']} |"
        for direction, s in stats['directionObservations'].items())
    supplement = load('2026-12-15-chelaile-network-check.json')
    supplement_stats = summarize(supplement.get('records', []))
    network_rows = '\n'.join(
        f"| {local_time(r['fetchedAt'])} | {r['httpStatus'] or '无响应'} | "
        f"{r.get('networkTimingsMs', {}).get('dns', '—')} | {r.get('networkTimingsMs', {}).get('connect', '—')} | "
        f"{r.get('networkTimingsMs', {}).get('tls', '—')} | {r.get('networkTimingsMs', {}).get('firstByte', '—')} | "
        f"{r['elapsedMs']} | {r.get('transportError', '无')} |"
        for r in supplement.get('records', []) if r.get('kind') == 'realtime')
    stop_rows = []
    for stop in main.get('resolvedStops', []):
        details = [r['body'] for r in records if r['path'] == '/v1/lines/detail' and
                   isinstance(r.get('body'), dict) and r['body'].get('line', {}).get('lineId') == stop['lineId']]
        physical_ids = [s.get('physicalStId') for d in details for s in d.get('stations', [])
                        if s.get('sn') == stop['stopName'] and s.get('order') == stop['targetOrder']]
        physical_id = physical_ids[0] if len(physical_ids) == 1 else '未知'
        stop_rows.append(f"| {stop['direction']} | {stop['destination']} | {stop['lineId']} | {stop['stationId']} | {physical_id} | {stop['targetOrder']} |")
    stop_table = '\n'.join(stop_rows)
    apizero_rows = []
    for platform in [1, 2]:
        evidence = load(f'2026-12-15-apizero-query-platform{platform}.json')
        for record in evidence.get('records', []):
            data = (record.get('body') or {}).get('data', {})
            if not isinstance(data, dict):
                continue
            for line in data.get('lines', []):
                if line.get('line') == '71路':
                    buses = line.get('buses', [])
                    apizero_rows.append(f"| {platform} | {data.get('station_id', '未提供')} | {line.get('terminal')} | "
                                        f"{[b.get('travel_minutes') for b in buses]} | {[b.get('stops_remaining') for b in buses]} | "
                                        f"{record['elapsedMs']} | {data.get('updated_at')} |")
    evidence_links = '\n'.join(f'- [{p.name}](../evidence/{p.name})' for p in sorted(EVIDENCE.glob('2026-12-15-*.json')))
    return f'''# P0 数据源验证报告：公开站点阶段

本报告全部时间按北京时间（Asia/Shanghai）展示。原始证据时间戳使用 UTC ISO 8601。

## 结论与验收边界

**整体 P0：BLOCKED，尚未通过用户通勤验收。** 已证实至少两个候选服务可返回上海公开站点的实时到站字段，但尚未证实长期稳定性、上游数据新鲜度和国内手机网络可达性。用户明确要求真实通勤站点与方向留到部署阶段再提供；此项有意延后，并非把公开站点当作其通勤配置。

- 车来了 Workers 入口：已解析上海 71 路“凯旋路”两个物理站台；{count} 次实时采样中 {success} 次取得有效 ETA，比例 **{success_rate}**。失败请求完整保留，不因稍后恢复而删除。可作为继续开发的技术候选，暂不承诺日常可靠性。
- Code410：当前测试路径 HTTP 403 + `cf-mitigated: challenge`，没有 JSON。停止测试，不解决或绕过验证页。
- ApiZero：匿名查询已取得上海公交站台与到站数据，但每日匿名配额有限，未进行连续轮询。作为正规文档接入的备选；需要账号、Key 或付费时另由用户决定。
- 车来了 Vercel 入口：线路搜索 HTTP 402，当前不作为备用。
- 当前无已通过全部验收的生产主源。先保留可切换适配器结构，待服务使用条件、配额和手机网络确认后定选。

PASS 表示该项有实际证据，FAIL 表示该测试路径失败，BLOCKED 表示仍有接入或验收前提，NOT_TESTED 表示未测。不会从一次 HTTP 200 推断整体 PASS。

| 来源 | 总体状态 | 已确认 | 尚待确认或失败原因 |
| --- | --- | --- | --- |
| Code410 | FAIL（当前路径） | 文档可读，真实请求 403 | Cloudflare 验证页，无 JSON；未确认上海覆盖与可用 CORS |
| 车来了 Workers 公共服务 | BLOCKED（生产选用）；接口取数 PASS | 精确线路/方向/站台，秒级 ETA，内容变化，允许跨域响应头 | 连接超时、长期稳定性、原始车辆更新时间、上游使用条件与托管服务保障 |
| 车来了 Vercel 公共服务 | FAIL | 对文档列出的入口完成实测 | 搜索返回 402；没有可用实时返回 |
| ark930/shanghai-bus 旧上游 | FAIL（当前路径）；代码复用 BLOCKED | 已阅读 Flask 路由与数据获取源码 | 旧公开页面域名无法解析，尚无实时响应；仓库未声明许可证 |
| ApiZero 匿名接口 | BLOCKED（日常配额与稳定性）；公开站点取数 PASS | 官方站名搜索、两个站台的到站查询、业务成功码 0 | 匿名每天 5 次；普通登录每天 20 次；未进行连续轮询；Key 方案需后端 |
| 随申行开放平台 | BLOCKED | 已核对网关要求 | 接入域名、商户号、签名盐值通过邮件提供，需出口 IP；没有用户接入资格与凭据 |

## 真实采样：车来了 Workers

- 固定 API：`https://ts-api.tundrey.com`，仅调用其公开 HTTP 层；没有复刻上游非公开接口、签名或解密。
- 公开测试线路：上海 71 路；公开测试站名：凯旋路。精确匹配线路名称，拒绝误选 71 路区间、T2、嘉定 71、浦东 71。
- 各方向线路详情由本次查询取得，依据终点与站序验证，不将 0/1 当作跨来源通用方向。
- 首次实时采样：{local_time(rows[0]['fetchedAt']) if rows else '尚无'}；末次：{local_time(rows[-1]['fetchedAt']) if rows else '尚无'}。
- 每轮间隔至少 60 秒，两个方向顺序查询；连接超时 8 秒、请求总超时 20 秒。未做自动重试。超时代表本测试网络路径未及时连接，**不能单凭它断定上游服务器故障**。
- {stats['http2xx']}/{count} 次实时请求 HTTP 2xx；{success}/{count} 次符合身份核对与 ETA 校验。
- 含失败请求的耗时中位数 {stats['medianLatencyMs']} ms，P95 {stats['p95LatencyMs']} ms；样本较少，此 P95 仅描述本次样本。
- 返回 `realData: true`，ETA 来自 `buses[].eta.travelTime`（秒），同时检查预计到站毫秒时间戳是否与查询时间严重矛盾。
- `Cache-Control: no-store`；未提供车辆数据实际更新时间。`sourceUpdatedAt` 保持 `null`，HTTP Date、查询时间与 arrivalTime 都不是源更新时间。
- 本次实际响应有多辆未过站车携带 ETA，与 README 中“仅最近一辆有 ETA”的说明不完全一致。因此下一班必须由每次真实响应决定，不能根据 README 示例固定假设。
- 站序差不自动写成剩余站数；未验证距离字段含义时也保持 `null`。已过站车辆被剔除，非法/负数/未知 ETA 不变成 0。

| 方向 | 终点 | 线路 ID | 查询用 sId | 物理站台 physicalStId | 站序 |
| --- | --- | --- | --- | --- | --- |
{stop_table}

特别注意：此线路的两个方向 **sId 相同**，但 physicalStId、坐标、线路 ID 和站序不同；仅保存或比较 sId 会误选站台。取数请求需同时绑定已解析的线路方向、站序、站台坐标，物理站台核对使用 physicalStId。

变化按**同一方向**分别统计，避免将两个方向的不同内容误认为更新：

| 方向 | 请求数 | HTTP 成功数 | 不同车辆位置集合数 | 不同 ETA 集合数 |
| --- | --- | --- | --- | --- |
{direction_table}

这些变化支持“接口在返回变化的车辆与 ETA 数据”，无法代替实地到站准确率验证，也无法排除上游延迟。

| 轮次 | 北京时间 | 方向 | HTTP | curl 退出码 | 耗时 ms | 归一化状态 | 有效 ETA（秒） |
| --- | --- | --- | --- | --- | --- | --- | --- |
{sample_table}

为排查三次连接超时，另对方向 0 做了三轮低频补测，增加网络阶段计时：{supplement_stats['validEtaResponses']}/{supplement_stats['realtimeRequests']} 次取得有效 ETA，耗时中位数 {supplement_stats['medianLatencyMs']} ms。这组样本单独记录，不用它替换原先失败记录。没有再次复现故障时，无法倒推出原先三次超时的具体原因。

各阶段为 curl 自请求开始计算的累计耗时，单位 ms：

| 北京时间 | HTTP | DNS 完成 | TCP 完成 | TLS 完成 | 首字节 | 总耗时 | 传输错误分类 |
| --- | --- | --- | --- | --- | --- | --- | --- |
{network_rows}

## ApiZero 单次验证

使用文档允许的匿名请求，无 Key、无登录、无付费。人工城市列表请求一次，另有站名搜索一次、站台 1/2 各一次，共四次 POST；没有高频轮询。城市列表包含上海，站名搜索存在精确的公交站“凯旋路”，并且 `queryable: true`。

返回同名站台共两个，各自站台 ID 与方向终点不同；`direction` 是站台序号，不能直接转换为 Workers 的线路 direction。查询时还需精确筛选线路与终点，响应中的线路摘要不应当作完整线路清单。

| 站台序号 | 实际站台 ID | 71 路终点 | 上游 travel_minutes | 剩余站数 | 耗时 ms | 响应生成时间 |
| --- | --- | --- | --- | --- | --- | --- |
{chr(10).join(apizero_rows)}

`travel_minutes` 是分钟精度，不能伪装成秒级预测。`updated_at` 文档定义为生成时间，不当作已验证的车辆原始更新时间。当前文档的匿名额度每天 5 次，普通账号每天 20 次，**不足以支持 30–60 秒日常自动刷新**；会员服务价格和实际账户配额尚未核对。

**本次站台 2 的 71 路全部 `travel_minutes` 均为 null**，其中一车标记已过站，其余仅有剩余站数；不能展示分钟 ETA 或据此给出发建议。接口业务成功不保证每条线路、每个方向都有 ETA。

没有连续采样就不声称 ApiZero 稳定，也不把另一来源的成功率套用到它。

## 用户补充：ark930/shanghai-bus

已阅读 README、`bus.py`、`bus_routers.py`、`router.py`；GitHub 元信息显示最后推送时间为 2019-05-18，`license` 为 null，仓库根目录未声明许可证。未复制其代码，也未执行或安装该项目。

可借鉴之处：先查线路与方向的站点清单，再按固定站点取实时数据；独立返回 ETA、剩余站数、距离、车辆状态。README 的 `time` 标注秒，但没有当代真实响应，不能认定该旧上游的单位已实测。

它是需要运行 Flask 的 HTTP 包装服务。README 中 `/bus/<router_name>` 与 `/bus/<router_name>/stop/<stop_id>` 是自己部署后的路径，不是作者提供并承诺维护的公网 API。

实际依赖 `https://shanghaicity.openservice.kankanews.com/public/bus` 旧网页，通过 Session、HTML 解析和表单请求查公交。仅用普通 GET 检查公开页面，当前测试返回 curl 退出码 6（无法解析域名），HTTP 0，无到站数据。不伪造其旧代码中的微信 User-Agent、Referer 或认证，不尝试替换受限入口。

另用 Cloudflare 公共 DNS 的 A 记录查询交叉检查，返回 `Status: 3`（NXDOMAIN），并非只依赖本机一次解析失败。此结论限本次查询时间；没有声称所有旧域名或未来迁移入口均不可用。

不能直接照搬的行为：非列表响应统一写 `waiting`，可能将错误误当等待发车；空列表直接取第一项会报错；网络请求没有显式超时；`/details` 遍历整条线的每站逐一请求，不适合固定站台的轻量查询。还没有配置浏览器跨域支持。这些是源码审查结果，未通过运行原项目推断。

因此**保留为接口设计参考，暂不列为可用数据源或部署底座**。独立证据见 `2026-12-15-ark930-*.json`。

## 浏览器、CORS 与部署路径

- 命令行请求分别携带拟用 Origin `https://andydaodao.github.io`。这是响应头测试，未部署 Pages，不代表在实际 Pages 页面上通过。
- Workers 实时响应返回 `Access-Control-Allow-Origin: *`、允许 GET，且 `Cache-Control: no-store`。浏览器测试**没有**关闭网页安全机制、没有设置 `--disable-web-security`、没有用 `no-cors` 获取不可读响应。
- 实际浏览器本地页面 CORS：**{browser_status}**；本轮浏览器实时 ETA：**{browser_eta}**。浏览器：`{browser.get('browser', '尚未完成')}`。Origin：`{browser.get('origin', '尚未完成')}`。
{browser_details}
- 测试使用 macOS 系统 WKWebView 非持久化存储。初次自动运行在 110 秒内未得到结果，记录为测试器超时、CORS 未确认；修正为等待页面模块初始化后再点击后，重测取得以上浏览器响应。首轮超时证据保留，不把它当作 API 故障或成功。
- ApiZero 命令行返回匹配 Origin 的允许头；其 JSON POST 还需要浏览器预检，未完成时不标 PASS。正式 Key 接入必须走后端 Secret。
- 技术上若选用允许无 Key 调用的 Workers 公共 HTTP 服务，可由静态前端直接 GET；不代表公共实例已有可依赖的服务保障或长期上游授权。若最终选 ApiZero Key，则采用静态页面 + 受限 API 后端。
- GitHub Pages、该公共服务和任何后端的**国内手机移动网络：NOT_TESTED**。本机测试网络与手机网络不同，不保证无 VPN 可用。
- iOS Safari、Android 浏览器、手机主屏幕体验：NOT_TESTED。

## 许可证与上游条件

已阅读 `Justintunsday/chelaile-api-server` README、LICENSE、HTTP API 文档，以及 `src/tools/lines.ts` 和 `src/format.ts` 中的数据变换逻辑。仓库代码为 MIT；README 说明数据来自车来了接口，用于学习研究，应遵守上游条款。**MIT 代码许可不等于上游公交数据授权，也不等于公共实例的长期调用承诺**。本项目没有复制其签名、解密或认证逻辑，仅对文档明确公开的 HTTP 服务做低频只读验证。

ApiZero 提供公开接入文档与匿名试用配额；个人持续使用的配额、费用和条件需在选择套餐前核对。随申行需正式申请接入，不尝试替代凭据或绕过限制。

## 已阅读参考项目与工程产物

已读取理财仓库 `.github/workflows/deploy-pages.yml`、`scripts/build_site.py`、`src/wealth_monitor/static_site.py`。发布工作流使用 `configure-pages@v5`、`upload-pages-artifact@v3`（public）与 `deploy-pages@v4`。公交适用其静态产物发布结构；不沿用其定时扫描、云端状态提交、Python 理财业务和个人数据。未修改理财仓库。

- `scripts/probe.py`：固定候选域名、精确站台解析、低频采样、超时/失败证据、ETA 身份校验、脱敏保存。
- `public/index.html` / `public/probe.js`：只读真实接口的 P0 浏览器验证页，无正式通勤建议或模拟到站值。
- `tests/test_probe.py`：离线边界校验；测试构造数据不会进入页面或接口证据。
- `scripts/report.py`：从证据重建本报告。

没有创建公开仓库，没有发布网页或外部后端，没有注册服务账号、购买配额或写入真实通勤信息。

## 下一阶段门槛

1. 确认最终数据服务的个人使用条件与额度；延长不同日期、早晚高峰的低频取样。目前约数分钟的夜间样本不能证明长期稳定。
2. 用户准备部署时，再一起选仓库与托管平台；发布后验证实际 Pages Origin 和国内手机 Wi-Fi/移动网络。
3. 按用户安排，届时输入两组真实站点、线路与终点；配置只保留在浏览器或本地私有文件。
4. 至少五次实地到站对照，记录预测误差、漏车和方向错误。尚无实地记录，不先承诺出发建议可靠。

## 原始证据

所有证据均为公开站点。IP、车牌与凭据不进入证据；车辆 ID 做稳定哈希。403 验证页只记录类型，不保存脚本或 Cookie。

{evidence_links}

## 资料

- [Code410 文档](https://www.code410.com/api/231)
- [ApiZero 机器可读文档](https://apizero.cn/aidocs/bus-realtime/raw.md)
- [车来了 HTTP API 文档](https://justintunsday.github.io/chelaile-api-server/API.html)
- [车来了项目 README 与上游说明](https://github.com/Justintunsday/chelaile-api-server)
- [车来了项目许可证](https://github.com/Justintunsday/chelaile-api-server/blob/main/LICENSE)
- [ark930 上海公交项目](https://github.com/ark930/shanghai-bus)
- [ark930 实际上游与错误处理源码](https://github.com/ark930/shanghai-bus/blob/master/bus.py)
- [随申行接入网关](https://open-web.shmaas.cn/docs/guide/)
- [参考 Pages 工作流](https://github.com/Andydaodao/wealth-product-monitor/blob/main/.github/workflows/deploy-pages.yml)
'''


if __name__ == '__main__':
    destination = ROOT / 'docs/P0_Data_Source_Report.md'
    destination.parent.mkdir(exist_ok=True)
    destination.write_text(build_report())
    print(destination)
