# 远程探测 API

Telegram 机器人和其他集成可通过 `/api/remote-probe/*` 发起模型可用性探测。接口沿用后台管理员鉴权：每次请求携带 `Authorization: Bearer <AUTH_TOKEN>`。`PROXY_TOKEN` 和下游密钥不能用于这些接口；若启用了后台 IP 白名单，调用方地址也要在白名单内。

| 路径（均以 `/api/remote-probe` 开头） | 用途 |
| --- | --- |
| `GET /targets` | 实时预览可探测站点和模型 |
| `POST /run` | 发起探测 |
| `GET /status` | 查询最近一次探测任务 |
| `GET /status/:taskId` | 查询指定任务 |
| `GET /active` | 检查是否有探测待执行或正在运行，不会启动任务 |

## 范围与设置

站点范围是 **连接管理 → 完整账号** 与 **直连 Key** 中站点的并集；指定 ID 也不能超出该范围。已停用或关闭探测的站点不参与。服务端先用每把 Key 获取实时模型目录，再匹配网页设置的模型正则；获取失败、超时或目录为空的 Key 不参与本轮，不用历史目录补齐。

网页与远程探测共用[模型可用性设置](./configuration.md)。每把 Key 可单独指定是否参与、接口类型、响应方式、User-Agent、额外请求头和模拟客户端。选择 Cloud Code、Codex、Pi 或 Anti-Gravity 后，模拟指纹接管逐模型验证请求的手动 UA/额外请求头；不影响模型目录发现，也不改变探测端点或请求体。`none` 是默认值，切回后恢复使用手动设置；`/run` 请求体不直接设置模拟客户端。关闭的 Key 不会发出目录或模型请求。目录超时默认每把 Key 10 秒，实际模型验证请求会消耗上游配额。

## 预览目标

`GET /targets` 的查询参数均可省略：

- `siteIds=1,2`：限制到指定站点。省略时预览整个连接管理范围。
- `summary=false`：为每个站点附带 `models` 数组，默认只返回数量。

响应中，`sites[]` 提供 `siteId`、`siteName`、`platform`、`status` 和 `modelCount`。`summary.totalSites` 是站点数，`summary.totalModels` 是各站点模型数之和，`summary.estimatedTargets` 是预计的 Key × 模型请求数。后续执行会重新校验，实际探测数可能不同。

## 发起任务和查状态

`POST /run` 接收 JSON：

| 字段 | 用法 |
| --- | --- |
| `siteIds` | 必填，`"all"` 或非空的正整数 ID 数组 |
| `waitForCompletion` | 默认 `true`。预览目标数不超过 50 时可同步等结果；设为 `false` 或超过 50 时直接进入后台 |
| `timeout` | 同步等待上限，单位毫秒；默认 `300000`，可设 `10000`～`600000`。这不是获取模型列表或探测单个模型的超时 |

即使不等待完成，`/run` 入队前也会实时预览。同步完成返回 HTTP 200 和 `status: "completed"`；转后台或同步等待到期返回 HTTP 202、`status: "running"` 和 `taskId`。同范围的在途任务可以复用，但不同范围可能各自启动任务。需要判断是否忙碌时，先读 `/active` 的 `running`（忙碌时另有 `taskId` 和 `title`），不要用 `/run` 试探。

```bash
BASE_URL='http://127.0.0.1:4000'

# 预览指定站点
curl -H "Authorization: Bearer $AUTH_TOKEN" \
  "$BASE_URL/api/remote-probe/targets?siteIds=1,2&summary=false"

# 启动后台探测
curl -X POST -H "Authorization: Bearer $AUTH_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"siteIds":[1,2],"waitForCompletion":false}' \
  "$BASE_URL/api/remote-probe/run"

# 查询返回的 taskId，也可以去掉 /<任务ID> 查询最近一次
curl -H "Authorization: Bearer $AUTH_TOKEN" \
  "$BASE_URL/api/remote-probe/status/<任务ID>"
```

查询成功时，HTTP 200 和 `success: true` 只表示查到了任务。任务是否完成，以 `/status` 返回的 `pending`、`running`、`completed` 或 `failed` 为准，进度字段不提供精确比例。无任务可查（包括从未探测、任务过期或服务重启后记录丢失）时返回 HTTP 404，不会自动重跑。

## 完成结果与余额

完成响应包括：

- `taskId` 和 `summary`：本轮实际探测数 `totalProbed`，以及 `supported`、`unsupported`、`inconclusive` 数量。
- `available[]`：仅包含可用模型，按站点名、模型名排序。每条含 `siteId`、`siteName`、`accountId`、`modelName`、`keyName`、`isPrimary`、`latencyMs`、`checkedAt` 和余额信息。完整历史记录在网页「探测结果」查看。
- `skippedKeys`：未实时取得模型目录的 Key 及原因；`skippedSites`：跳过的站点及原因代码。
- `balanceRefresh.accounts[]`：余额刷新记录，包含站点、来源账号、状态、金额和时间。模型请求结束后，各站点可并行刷新；站内先查探测账号，再查其他符合条件的账号。拿到首个真实金额即停止，`0` 也算成功。余额刷新完成后，任务才进入完成状态。

`siteRepresentative: true` 表示该刷新记录代表整个站点。`available[].balanceRefreshStatus` 为 `refreshed`、`failed`、`skipped` 或 `null`（无记录），并附 `balanceRefreshedAt`、`balanceRefreshReason`。刷新成功时 `balance` 使用本轮金额；若借用了同站其他账号，`balanceSourceAccountId` 和 `balanceSourceAccountUsername` 标明来源。未刷新时保留已有金额。同步结果与状态查询读取同一份任务记录，查状态不会再刷新余额。

## 常见错误

| HTTP 状态码 | 含义 |
| --- | --- |
| `400` | 参数无效 |
| `401` | 缺少 `Authorization` |
| `403` | 管理令牌错误或调用方不在后台 IP 白名单内 |
| `404` | 查不到任务或路径错误 |
| `500` | 预览或同步探测未成功 |

鉴权错误的说明在 `error` 中，业务请求失败通常返回 `success: false` 和 `message`。
