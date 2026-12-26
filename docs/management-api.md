# 🛠️ 管理 API

**注意：以下内容适用于有一定技术能力的用户，否则请跳过此页面！！！**

本文档说明如何直接调用 Metapi 管理后台的 `/api/*` 接口，用脚本完成站点与账号管理。

[返回文档维护页](./README.md)

[返回文档首页](/)

---

## 适用范围

这组接口适合以下场景：

- 初始化新实例，批量导入站点和账号
- 用 Shell / Python / CI 脚本维护现有管理数据
- 在外部系统里接入 Metapi 后台能力，而不是手工点页面

> [!IMPORTANT]
> 本页介绍的是 **管理 API**，不是下游客户端调用的 `/v1/*` 代理接口。
> - 管理 API 使用 `AUTH_TOKEN`
> - 代理接口使用 `PROXY_TOKEN`

## 认证方式

所有受保护的管理接口都需要携带：

```http
Authorization: Bearer <AUTH_TOKEN>
```

其中：

- `AUTH_TOKEN` 就是你启动 Metapi 时配置的管理员令牌
- 如果你后来在「设置」里修改过管理员令牌，脚本里也要同步改成新值
- 管理端如果启用了 `ADMIN_IP_ALLOWLIST`，脚本调用方的来源 IP 也必须命中白名单

管理 API 不需要额外先调用“登录接口”；脚本直接带 `AUTH_TOKEN` 即可。

推荐先准备两个环境变量：

```bash
export METAPI_ADMIN_BASE_URL="http://127.0.0.1:4000"
# 或者
# export METAPI_ADMIN_BASE_URL="https://your-domain.com"
export METAPI_AUTH_TOKEN="your-admin-token"
```

之后所有请求都可以复用：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/sites" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

## 通用约定

| 项目 | 说明 |
|------|------|
| 接口前缀 | 管理接口统一在 `/api/*` |
| 请求体 | 默认使用 `application/json` |
| 认证方式 | `Authorization: Bearer <AUTH_TOKEN>` |
| 成功判定 | 除了看 HTTP 状态码，也要看响应体里的 `success` / `error` / `message` |
| 业务失败返回 | 有些接口会返回 `200`，但响应体里是 `success: false` |
| 常见错误码 | `400` 参数错误、`401/403` 认证失败、`409` 资源冲突、`429` 触发限流 |
| 错误字段名 | 有的接口返回 `{"error": "..."}`，有的返回 `{"message": "..."}`，两种都要兼容 |

> [!WARNING]
> 不需要请求体的接口（如 `POST /api/accounts/:id/balance`、`POST /api/checkin/trigger/:id`、`DELETE /api/sites/:id`）**不要带 `Content-Type: application/json` 加空 body**。Fastify 会直接回 `400 FST_ERR_CTP_EMPTY_JSON_BODY`（"Body cannot be empty when content-type is set to 'application/json'"）。
> 用 curl 时不要加 `-H 'Content-Type: application/json'`；用 fetch 时不要传 `Content-Type`，或者干脆传个 `{}`。

> [!TIP]
> 对脚本来说，最稳妥的做法是：
> 1. 先检查 HTTP 状态码
> 2. 再检查返回 JSON 里的 `success`、`error`、`message`
> 3. 不要只靠 `200` 判断调用成功

## 常用脚本流程

脚本化添加一个新站点并绑定账号，通常按下面顺序：

1. `POST /api/sites/detect` 自动识别平台
2. 如命中官方预设，记下返回的 `initializationPresetId`
3. `POST /api/sites` 创建站点
4. `POST /api/accounts/verify-token` 验证凭证
5. `POST /api/accounts` 保存账号

如果你要自动化的是 Codex / Claude / Gemini CLI / Antigravity 这类 provider 授权，则改看本文后面的 **OAuth 接口**，不要强行走普通账号导入。

管理一个账号的完整生命周期还包括：

6. `POST /api/accounts/:id/balance` 刷新余额
7. `POST /api/checkin/trigger/:id` 触发签到（该账号需开启 `checkinEnabled`）
8. `GET /api/accounts` / `GET /api/checkin/logs` 复核结果

### 操作 → 接口速查

| 想做的事 | 接口 | 同步 / 异步 |
|----------|------|-------------|
| 看站点列表 | `GET /api/sites` | 同步 |
| 建站点 / 改站点 / 删站点 | `POST /api/sites`、`PUT /api/sites/:id`、`DELETE /api/sites/:id` | 同步 |
| 批量启停 / 删除 / 改代理 | `POST /api/sites/batch` | 同步 |
| 探测站点可用模型 | `POST /api/sites/:id/probe-now` | 同步（可能较慢） |
| 站点 / 密钥探测设置（接口类型、流式、UA、请求头、Key 客户端模拟） | `GET /api/model-probe/sites`、`PUT /api/model-probe/sites/:id` | 同步 |
| 全局探测配置（兴趣正则、提示词、超时、并发） | `GET/PUT /api/model-probe/config` | 同步 |
| 全量探测预览 | `POST /api/model-probe/preview` | 同步，只读；不返回任务 ID |
| 启动全量探测 | `POST /api/model-probe/run` | 异步排队，返回 `taskId` |
| 查看探测结果 | `GET /api/model-probe/results` | 同步读取已保存结果 |
| 验证凭证 | `POST /api/accounts/verify-token` | 同步 |
| 重绑 Session | `POST /api/accounts/:id/rebind-session` | 同步 |
| 刷新余额 | `POST /api/accounts/:id/balance` | 同步 |
| 批量刷新余额 | `POST /api/accounts/batch` + `action: refreshBalance` | 同步（逐个串行，慢） |
| 刷新运行健康状态 | `POST /api/accounts/health/refresh` | 带 `wait: true` 同步，否则返回 `jobId` |
| 看账号列表 | `GET /api/accounts` | 同步 |
| 建账号 / 改账号 / 删账号 | `POST /api/accounts`、`PUT /api/accounts/:id`、`DELETE /api/accounts/:id` | 同步返回（模型/令牌在后台继续同步） |
| 管理账号令牌（Key） | `/api/account-tokens/*` | 同步 |
| 单账号签到 | `POST /api/checkin/trigger/:id` | 同步 |
| 全量签到 | `POST /api/checkin/trigger` | 异步，返回 `jobId` |
| 查异步任务 | `GET /api/tasks/:id` | 同步 |

> [!TIP]
> 返回体里带 `jobId` 的接口是异步的，用 `GET /api/tasks/:id` 轮询 `status`（`pending` / `running` / `succeeded` / `failed`）和 `result`；不带 `jobId` 的接口直接把结果放在响应里。

最小流程示例：

```bash
# 1. 自动识别站点类型
curl -sS "${METAPI_ADMIN_BASE_URL}/api/sites/detect" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://api.example.com"
  }'

# 2. 创建站点
curl -sS "${METAPI_ADMIN_BASE_URL}/api/sites" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "My New API",
    "url": "https://api.example.com",
    "platform": "new-api"
  }'

# 3. 验证 API Key 或 Session Token
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts/verify-token" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "siteId": 1,
    "accessToken": "sk-or-session-token",
    "credentialMode": "apikey"
  }'

# 4. 保存账号
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "siteId": 1,
    "accessToken": "sk-or-session-token",
    "credentialMode": "apikey"
  }'
```

## 站点接口

### 1. 获取站点列表

`GET /api/sites`

返回当前全部站点。响应除了站点自身字段，还会带上聚合出来的 `totalBalance` 和 `subscriptionSummary`。

> [!NOTE]
> 新实例的站点列表**不是空的**：系统启动时会自动创建内置的官方预设站点（如「OpenAI 官方」）。脚本里不要假设 `GET /api/sites` 返回空数组，也别拿 `id === 1` 当自己新建的站点。

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/sites" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

示例响应：

```json
[
  {
    "id": 1,
    "name": "My New API",
    "url": "https://api.example.com",
    "platform": "new-api",
    "status": "active",
    "useSystemProxy": false,
    "totalBalance": 42.5,
    "subscriptionSummary": null
  }
]
```

### 2. 自动识别站点类型

`POST /api/sites/detect`

用于在真正创建站点前，先根据 URL 探测平台类型；如果命中官方预设，还会顺带返回 `initializationPresetId`。

请求体：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `url` | `string` | 是 | 待识别的站点地址。通用平台通常传根地址；如果你想命中官方预设，则直接传预设对应的完整地址 |

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/sites/detect" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://api.example.com"
  }'
```

成功响应：

```json
{
  "url": "https://api.example.com",
  "platform": "new-api"
}
```

命中预设时，响应可能类似：

```json
{
  "url": "https://coding.dashscope.aliyuncs.com/v1",
  "platform": "openai",
  "initializationPresetId": "codingplan-openai"
}
```

失败响应（HTTP `400`）：

```json
{
  "error": "Could not detect platform"
}
```

### 3. 创建站点

`POST /api/sites`

请求体字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | `string` | 是 | 站点名称 |
| `url` | `string` | 是 | 站点地址。服务端会做归一化：去末尾斜杠和查询串；`/v1` 这类通用路径会被剥成站点根地址（`https://api.example.com/v1` → `https://api.example.com`）；有语义的路径（如 `/v1beta`）会保留 |
| `platform` | `string` | 否 | 平台类型；留空时服务端会再次尝试自动识别 |
| `initializationPresetId` | `string` | 否 | 官方预设 ID；用于保留预设语义、初始化建议和后续跳转 |
| `proxyUrl` | `string \| null` | 否 | 站点专用代理地址，支持 `http(s)` / `socks` |
| `useSystemProxy` | `boolean` | 否 | 是否使用全局 `SYSTEM_PROXY_URL` |
| `customHeaders` | `string \| null` | 否 | 自定义请求头，注意这里传的是 **JSON 字符串** |
| `externalCheckinUrl` | `string \| null` | 否 | 外部签到地址，需为 `http(s)` |
| `status` | `string` | 否 | `active` 或 `disabled` |
| `isPinned` | `boolean` | 否 | 是否置顶 |
| `sortOrder` | `number` | 否 | 排序值，非负整数 |
| `globalWeight` | `number` | 否 | 站点全局权重，必须为正数 |
| `apiEndpoints` | `array` | 否 | 仅用于 API 请求的数据面地址池；不替代主站点 URL |
| `probeEndpointType` | `string` | 否 | 模型探测使用的端点类型：`auto` / `chat` / `messages` / `responses`（与探测设置的站点级字段同一份，详见「模型探测设置」） |
| `probeUserAgent` | `string` | 否 | 模型探测时使用的 User-Agent（同上） |

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/sites" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Proxy Site",
    "url": "https://proxy-site.example.com",
    "platform": "new-api",
    "proxyUrl": "socks5://127.0.0.1:1080",
    "useSystemProxy": true,
    "customHeaders": "{\"cf-access-client-id\":\"site-client-id\",\"x-site-scope\":\"internal\"}",
    "externalCheckinUrl": "https://checkin.example.com/welfare",
    "globalWeight": 1.5
  }'
```

成功响应示例：

```json
{
  "id": 1,
  "name": "Proxy Site",
  "url": "https://proxy-site.example.com",
  "platform": "new-api",
  "proxyUrl": "socks5://127.0.0.1:1080",
  "useSystemProxy": true,
  "customHeaders": "{\"cf-access-client-id\":\"site-client-id\",\"x-site-scope\":\"internal\"}",
  "externalCheckinUrl": "https://checkin.example.com/welfare",
  "status": "active",
  "globalWeight": 1.5
}
```

常见失败：

- `409`：同一个 `(platform, url)` 已存在
- `400`：`proxyUrl`、`externalCheckinUrl`、`customHeaders`、`globalWeight` 等字段格式不合法

> [!TIP]
> `customHeaders` 不是对象，而是 JSON 字符串；并且 value 必须是字符串。

### 4. 使用官方预设创建站点

如果你前一步 `detect` 已经拿到了 `initializationPresetId`，推荐在创建时显式带回去：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/sites" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Aliyun CodingPlan",
    "url": "https://coding.dashscope.aliyuncs.com/v1",
    "platform": "openai",
    "initializationPresetId": "codingplan-openai"
  }'
```

这样响应里也会保留该预设信息，便于脚本按预设类型做后续分流。

> [!NOTE]
> 即使请求里传了 `.../v1`，落库并返回的 `url` 也会被归一化成站点根地址 `https://coding.dashscope.aliyuncs.com`，`initializationPresetId` 会原样保留。以响应里的 `url` 为准，不要拿请求里的地址去拼后续请求。

### 5. 更新站点

`PUT /api/sites/:id`

字段与创建站点时一致（`name` / `url` / `platform` / `proxyUrl` / `useSystemProxy` / `customHeaders` / `externalCheckinUrl` / `status` / `isPinned` / `sortOrder` / `globalWeight` / `apiEndpoints`）。**只传要改的字段即可**，没传的字段保持原值。`apiEndpoints` 传数组表示整体覆盖，传 `[]` 表示清空。

示例（停用一个站点并把权重降下来）：

```bash
curl -sS -X PUT "${METAPI_ADMIN_BASE_URL}/api/sites/1" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "disabled",
    "globalWeight": 0.5
  }'
```

响应是更新后的完整站点对象（含 `apiEndpoints`）。

常见失败：

- `404`：站点不存在
- `400`：字段格式不合法（如 `status` 不是 `active` / `disabled`）
- `409`：改完 `platform` / `url` 后与已有站点冲突

> [!IMPORTANT]
> `status` 有级联副作用：把站点改成 `disabled` 会把该站点下**所有账号**一起置为 `disabled`；改回 `active` 会把之前被级联禁用的账号重新置为 `active`。所以「只想临时停用某个账号」请改账号的 `status`，不要动站点。

### 6. 删除站点

`DELETE /api/sites/:id`

```bash
curl -sS -X DELETE "${METAPI_ADMIN_BASE_URL}/api/sites/1" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

成功响应：

```json
{ "success": true }
```

> [!WARNING]
> 删除站点会级联删除该站点下的账号、账号令牌、模型可用性、禁用模型、探测结果与相关路由，**且只删本地数据、不会去上游删除任何东西**。站点不存在时同样返回 `success`（幂等）。

### 7. 批量操作站点

`POST /api/sites/batch`

请求体：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `ids` | `number[]` | 是 | 站点 ID 列表 |
| `action` | `string` | 是 | `enable` / `disable` / `delete` / `setProxyRef` |
| `proxyRef` | `number \| null` | 仅 `setProxyRef` | 代理池 ID；传 `null` 表示不走代理 |

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/sites/batch" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "ids": [1, 2], "action": "disable" }'
```

响应（部分成功不会整体失败，要逐项看）：

```json
{
  "success": true,
  "successIds": [1],
  "failedItems": [{ "id": 2, "message": "Site not found" }]
}
```

### 8. 查看与设置站点禁用模型

| 接口 | 作用 |
|------|------|
| `GET /api/sites/:id/disabled-models` | 查看当前被禁用的模型 |
| `PUT /api/sites/:id/disabled-models` | 整体覆盖禁用列表 |

```bash
curl -sS -X PUT "${METAPI_ADMIN_BASE_URL}/api/sites/1/disabled-models" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "models": ["gpt-4o-mini"] }'
```

响应：`{ "siteId": 1, "models": ["gpt-4o-mini"] }`。

> [!TIP]
> 这是**整体覆盖**，不是追加：想「只禁用某一个」要先 `GET` 现有列表，拼上新模型再 `PUT` 回去。传 `{"models": []}` 表示清空。

### 9. 查看站点已发现的模型

`GET /api/sites/:id/available-models`

返回该站点下所有账号/令牌已经发现到的可用模型（已去重排序）：

```json
{ "siteId": 1, "models": ["claude-sonnet-4-5", "gpt-4o-mini"] }
```

### 10. 立刻探测站点模型

`POST /api/sites/:id/probe-now`

真正发请求去站点探测每个模型是否可用，并同步更新路由。请求体可为空（但不要带 `Content-Type: application/json`，否则传 `{}`）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `scope` | `string` | 否 | `all`（默认，探测全部）或 `single`（只探测一个模型） |
| `modelName` | `string` | `scope: single` 时 | 要探测的模型名 |
| `latencyThresholdMs` | `number` | 否 | 延迟阈值（毫秒） |

> [!IMPORTANT]
> `scope: "all"` 受**模型兴趣正则**限制：没在「模型探测设置」里配置并启用正则时，会直接返回 `422`：
> `{"error":"没有启用的模型兴趣正则：请先在模型探测设置中添加或勾选正则，否则不会探测任何模型"}`。
> 兴趣正则用 `PUT /api/model-probe/config` 设置，例如 `{"interestPatterns": ["gpt", "claude"]}`。
>
> `scope: "single"` + 显式 `modelName` **不受正则过滤**，但模型必须真实存在于上游列表，否则 `422` `{"error":"实时模型列表中不存在模型 xxx，未执行探测"}`。
>
> 另外，站点下必须有一个「携带可用凭据的活跃账号」，否则 `422` `{"error":"该站点没有携带可用凭据的活跃账号，请先为账号补充 API Key 或访问令牌"}`。

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/sites/1/probe-now" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "scope": "all" }'
```

成功响应示例：

```json
{
  "success": true,
  "scope": "all",
  "probed": 2,
  "supported": 2,
  "unsupported": 0,
  "inconclusive": 0,
  "skipped": 0,
  "disabled": 0,
  "routingSynced": false,
  "discoverySource": "live",
  "credentialVerified": true,
  "details": [
    {
      "modelName": "gpt-4o-mini",
      "status": "supported",
      "latencyMs": 4,
      "reason": "model replied: 「ok」",
      "httpStatus": 200,
      "failureKind": null,
      "endpointUsed": "chat"
    }
  ]
}
```

失败时返回 `422` + `{ "error": "..." }`。

> [!NOTE]
> 探测全站模型可能耗时很久。需要边跑边看进度可以用 SSE 版本 `GET /api/sites/:id/probe-stream?scope=all`（`curl -N` 才不会被缓冲）。
>
> 探测时用哪个接口类型、是否流式、什么 UA、加什么请求头，由下文的「模型探测设置」控制；`probe-now` 只用**站点级**设置，不用密钥级覆盖。

## 模型探测设置（站点可用性探测）

站点探测配置提供默认值；保存 Key 级配置后，该 Key 使用自己保存的完整配置（未保存的 Key 才继承站点默认），不是把每个字段逐项叠加。

1. **全局配置** `GET/PUT /api/model-probe/config`：兴趣正则、提示词、UA 预设、超时、并发、是否同步到路由
2. **站点级探测设置** `PUT /api/model-probe/sites/:id`（不带 `accountId`/`tokenId`）：该站点所有 key 的默认值
3. **密钥（key）级探测设置** `PUT /api/model-probe/sites/:id`（带 `accountId` + `tokenId`）：只覆盖这一个 key

站点级支持以下 5 个字段；Key 级配置还支持 `probeClientSimulation`：

| 字段 | 类型 | 说明 |
|------|------|------|
| `probeEndpointType` | `string` | 探测用的接口类型：`auto`（默认，按平台能力推断并允许跨协议回退）/ `chat` / `messages` / `responses`（固定只用这一个端点） |
| `probeStream` | `boolean` | `true` 时探测请求体带 `stream: true`（流式），默认 `false`。注意：探测结果/任务详情里**没有**流式标记，效果只能从上游行为或抓包观察 |
| `probeUserAgent` | `string` | 探测请求的 User-Agent，最长 512；空字符串表示用全局默认 UA 预设 |
| `probeClientSimulation` | `string`（仅 Key 级） | `none`（默认）、`cloudcode`、`codex`、`pi`、`antigravity`。选择客户端后，模拟指纹接管手动 `probeUserAgent` 和 `probeHeaders`，只作用于逐模型验证请求，不影响模型目录发现；也不改端点或请求体。原手动值仍保存，切回 `none` 后恢复使用。 |
| `probeHeaders` | `object` | 只用于探测请求的额外请求头，如 `{"cf-access-client-id":"xxx"}`。**这里是 JSON 对象，不是字符串**（和站点 `customHeaders` 不同）；与站点 `customHeaders` 合并，同名时探测头覆盖站点头；名称不区分大小写、不能重复、不能包含换行 |
| `modelProbeEnabled` | `boolean` | 该站点 / 该 key 是否参与探测 |

### 1. 查看站点探测设置

`GET /api/model-probe/sites`

只返回「有账号/Key 连接」的站点。每个站点带自己的默认值和一个 `keys` 数组，每一项是该站点下一个可探测的凭据：

```json
{
  "success": true,
  "sites": [
    {
      "id": 8,
      "name": "My New API",
      "url": "https://api.example.com",
      "platform": "new-api",
      "status": "active",
      "modelProbeEnabled": true,
      "probeEndpointType": "auto",
      "probeStream": false,
      "probeUserAgent": "",
      "probeHeaders": {},
      "keys": [
        {
          "accountId": 1,
          "tokenId": 0,
          "tokenName": "",
          "isPrimary": true,
          "skipReason": null,
          "modelProbeEnabled": true,
          "probeEndpointType": "auto",
          "probeStream": false,
          "probeUserAgent": "",
          "probeClientSimulation": "none",
          "probeHeaders": {}
        }
      ]
    }
  ]
}
```

说明：

- `tokenId: 0` 表示账号自带的主凭据（`apiToken` / `accessToken`）；`tokenId > 0` 是 `account_tokens` 里的令牌。
- `isPrimary: true` 的是第一个 key（同 `tokenId: 0`）。
- `skipReason` 不为 `null` 表示这个 key 当前用不了（会被跳过）。
- 站点对象的 `modelProbeEnabled` 是聚合值：`keys` 里有任何一个 key 启用且可用就是 `true`。

### 2. 修改站点级探测设置

`PUT /api/model-probe/sites/:id`

请求体是上面 5 个字段的**任意子集**（partial，没传的保持原值）。

```bash
curl -sS -X PUT "${METAPI_ADMIN_BASE_URL}/api/model-probe/sites/8" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "probeEndpointType": "messages",
    "probeStream": true,
    "probeUserAgent": "claude-cli/2.1.63 (external, cli)",
    "probeHeaders": {
      "cf-access-client-id": "site-client-id",
      "x-probe-scope": "internal"
    },
    "modelProbeEnabled": true
  }'
```

成功响应 `{ "success": true, "site": { ...站点探测视图（结构同上） } }`。

注意：

- 请求体是**严格校验**的：多传任何未知字段都会 `400` + `{"success":false,"message":"Unknown nope in site probe config payload."}`
- `probeEndpointType` 必须是 `auto` / `chat` / `messages` / `responses` 之一（注意是 `responses` 不是 `response`），否则 `400` `Invalid probeEndpointType in site probe config payload.`
- `probeHeaders` 非法时 `400`：非对象/重复头名/含换行 → `Invalid probeHeaders in site probe config payload.`；值不是字符串 → `Invalid probeHeaders.<头名> in site probe config payload.`
- 站点不存在 → `404` `{"success":false,"message":"site not found"}`

> [!NOTE]
> `probeEndpointType` 和 `probeUserAgent` 这两个字段也能通过 `PUT /api/sites/:id`（或 `POST /api/sites`）设置，值是同一份；但 `probeStream` / `probeHeaders` / `modelProbeEnabled` 只能走 `/api/model-probe/sites/:id` 的站点级配置；`probeClientSimulation` 仅能随 Key 级配置（带 `accountId` + `tokenId`）保存。

### 3. 修改某个密钥（key）的探测设置

`PUT /api/model-probe/sites/:id`，请求体里带 `accountId` + `tokenId`。

> [!IMPORTANT]
> key 级需带 `accountId`、`tokenId` 和上面 5 个基础字段；`probeClientSimulation` 可选，省略时兼容旧客户端并按 `none` 处理。少任何一个基础字段都返回 `400`，例如漏 `probeStream`：
> `{"success":false,"message":"Invalid probeStream in key probe config payload."}`

```bash
curl -sS -X PUT "${METAPI_ADMIN_BASE_URL}/api/model-probe/sites/8" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "accountId": 1,
    "tokenId": 0,
    "probeEndpointType": "responses",
    "probeStream": false,
    "probeUserAgent": "codex_cli_rs/0.20.0",
    "probeHeaders": { "x-key-probe": "k" },
    "modelProbeEnabled": true,
    "probeClientSimulation": "codex"
  }'
```

成功响应同上（`{ "success": true, "site": {...} }`，`keys[]` 里能看到该 key 的覆盖值；PUT 响应的 key 项可能不带 `skipReason`，要完整列表以 `GET` 为准）。

- `accountId` / `tokenId` 必须来自 `GET /api/model-probe/sites` 当前返回的 `keys[]`；已经不存在（账号或令牌被删/换了）时返回 `409` + `{"success":false,"message":"账号或 Key 已变化，请刷新后重试"}` —— 重新 `GET` 一次再设。
- 探测时有独立 Key 配置就使用该配置；未保存 Key 配置才继承站点默认。选择 `probeClientSimulation` 后，模拟指纹替代该 Key 的手动 UA/额外请求头。

### 4. 全局探测配置

`GET /api/model-probe/config`

```json
{
  "success": true,
  "config": {
    "interestPatterns": [],
    "disabledInterestPatterns": [],
    "prompts": ["请用一个词回答：你好", "... 共 6 条，此处节选"],
    "userAgents": [
      { "id": "claude-code", "label": "Claude Code", "value": "claude-cli/2.1.63 (external, cli)" }
    ],
    "defaultUserAgentId": "claude-code",
    "errorKeywords": [
      "no available channel", "无可用渠道", "no such model", "model not found",
      "model_not_found", "模型不存在", "模型不可用", "不支持的模型"
    ],
    "siteConcurrency": 5,
    "modelConcurrency": 1,
    "modelListTimeoutSec": 10,
    "timeoutMs": 15000,
    "maxTokens": 64,
    "syncToRouting": false
  },
  "limits": {
    "minSiteConcurrency": 1, "maxSiteConcurrency": 50,
    "minModelConcurrency": 1, "maxModelConcurrency": 8,
    "minConcurrency": 1, "maxConcurrency": 8,
    "minModelListTimeoutSec": 1, "maxModelListTimeoutSec": 60,
    "minTimeoutMs": 3000, "maxTimeoutMs": 60000,
    "minMaxTokens": 1, "maxMaxTokens": 4096,
    "maxInterestPatterns": 50, "maxInterestPatternLength": 200,
    "maxPrompts": 50, "maxErrorKeywords": 50,
    "confirmTargetThreshold": null, "maxRunTargets": 300
  }
}
```

（`userAgents` / `prompts` / `errorKeywords` 示例为节选；`minConcurrency` / `maxConcurrency` 是旧字段的兼容别名，值同 model 轴。）

`PUT /api/model-probe/config`

请求体也是 partial（且严格校验），可改字段：`interestPatterns`、`disabledInterestPatterns`、`prompts`、`userAgents`、`defaultUserAgentId`、`errorKeywords`、`siteConcurrency`、`modelConcurrency`、`modelListTimeoutSec`、`timeoutMs`、`maxTokens`、`syncToRouting`。

```bash
# 配置模型兴趣正则（scope=all 的探测/扫站会用到）
curl -sS -X PUT "${METAPI_ADMIN_BASE_URL}/api/model-probe/config" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "interestPatterns": ["gpt", "claude"] }'
```

响应 `{ "success": true, "config": {...}, "limits": {...} }`。正则不合法时 `400`，并在 `invalidPatterns` 里指出是哪条：

```json
{
  "success": false,
  "message": "Invalid model interest pattern: \"(\" (Invalid regular expression: /(/i: Unterminated group)",
  "invalidPatterns": [{ "source": "(", "reason": "Invalid regular expression: /(/i: Unterminated group" }]
}
```

### 5. 全量探测：预览 → 运行 → 取消

| 接口 | 作用 |
|------|------|
| `POST /api/model-probe/preview` | 只读预览：不发探测请求，告诉你会测哪些站点/模型 |
| `POST /api/model-probe/run` | 启动一次全量探测（异步任务） |
| `POST /api/model-probe/run/:taskId/cancel` | 取消正在跑的那次探测 |

`preview` / `run` 的请求体都可以带 `siteIds`（站点 ID 数组，不传表示全部有连接的站点；`[]` 会被 400 拒绝，message：`Invalid siteIds in probe preview payload.`）。

> [!IMPORTANT]
> 只有匹配**启用的模型兴趣正则**的模型才会进 `models` / `targetCount`。刚初始化的实例 `interestPatterns` 是空数组，此时 `preview` 会返回 `discoveredCount: 2`（上游确实发现了 2 个模型）但 `models: []`、`targetCount: 0`、`totalModels: 0`——不是接口坏了。先 `PUT /api/model-probe/config` 设好正则（如 `{"interestPatterns": ["gpt", "claude"]}`）再预览。

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/model-probe/preview" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "siteIds": [8] }'
```

`preview` 响应（节选，已配置 `interestPatterns: ["gpt", "claude"]`）：

```json
{
  "success": true,
  "preview": {
    "sites": [
      {
        "siteId": 8,
        "siteName": "My New API",
        "source": "live",
        "credentialVerified": true,
        "liveKeyCount": 1,
        "probableKeyCount": 1,
        "discoveredCount": 2,
        "models": ["gpt-4o-mini", "claude-sonnet-4-5"],
        "targetCount": 2,
        "keys": [
          { "tokenId": 0, "tokenName": "", "isPrimary": true, "skipReason": null, "discoveredCount": 2, "modelCount": 2 }
        ],
        "liveFailure": null,
        "notes": ["以下令牌与主 Key 的值相同，已合并为一个 Key，不会重复探测：default"]
      }
    ],
    "totalModels": 2,
    "invalidPatterns": [],
    "skipped": [],
    "exceedsRunLimit": false
  }
}
```

`run` 成功返回 `202`：

```json
{
  "success": true,
  "queued": true,
  "taskId": "e5e645b7-9a32-47a3-a597-0d273667a203",
  "reused": false,
  "targetCount": 2,
  "preview": { "...": "同上 preview 结构" }
}
```

`run` 也可能返回 `409`，此时看 `code`：

| `code` | 含义 |
|--------|------|
| `run_limit_exceeded` | 目标数超过单次上限（`limits.maxRunTargets`，当前 300），`message` 里有具体数字 |
| `confirmation_required` | 目标数超过二次确认阈值，需要用相同的目标数带 `confirmedTargetCount` 重试（当前阈值未启用，`limits.confirmTargetThreshold` 为 `null`） |

任务类型是 `active-model-probe`，标题形如「主动模型测活（1 个站点）」，用 `GET /api/tasks/:taskId` 轮询，完成后 `task.result` 里有：

```json
{
  "siteCount": 1,
  "probed": 2,
  "supported": 0,
  "unsupported": 2,
  "inconclusive": 0,
  "skipped": 0,
  "disabled": 0,
  "routingSynced": false,
  "skippedSites": [],
  "skippedKeys": [],
  "invalidPatterns": [],
  "cancelled": false,
  "remaining": 0,
  "balanceRefresh": { "accounts": [] }
}
```

取消接口的三种结果：`202` + `{ "success": true, "cancelled": true, "taskId": "..." }`；任务不存在 `404` + `code: "not_found"`；任务已结束 `409` + `code: "already_finished"`。

> [!WARNING]
> `cancel` 不需要请求体：**不要带 `Content-Type: application/json` + 空 body**，否则 Fastify 会报 `400 FST_ERR_CTP_EMPTY_JSON_BODY`；要带就传 `{}`。

### 6. 探测结果

`GET /api/model-probe/results`

查询参数：`model`（模型名子串）、`siteId`、`status`（`supported` / `unsupported` / `inconclusive` / `skipped` / `disabled` / `unavailable`）、`sortBy`（`site` / `model` / `status` / `key` / `latency` / `balance` / `endpoint` / `checkedAt` / `prompt` / `userAgent` / `reason`）、`order`（`asc` / `desc`）、`limit`（≤500）、`offset`。空字符串参数会被当作没传。

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/model-probe/results?siteId=8&status=unsupported&sortBy=latency&order=asc&limit=5" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

响应（`items` 是站点×模型的结果，`keyItems` 是逐密钥的结果）：

```json
{
  "success": true,
  "items": [
    {
      "id": 2,
      "siteId": 8,
      "siteName": "My New API",
      "accountId": 1,
      "accountUsername": "alice",
      "balance": 10,
      "balanceRefresh": {
        "accountId": 1,
        "accountUsername": "alice",
        "siteRepresentative": true,
        "siteId": 8,
        "balance": 10,
        "refreshedAt": "2026-12-23T08:04:29.934Z",
        "status": "refreshed",
        "reason": null
      },
      "tokenId": 0,
      "tokenName": "",
      "isPrimary": true,
      "modelName": "claude-sonnet-4-5",
      "status": "unsupported",
      "latencyMs": 3,
      "httpStatus": 404,
      "failureKind": "model_missing",
      "reason": "{...上游返回片段...}",
      "endpointUsed": "responses",
      "promptUsed": "Name one color.",
      "userAgentUsed": "codex_cli_rs/0.20.0",
      "checkedAt": "2026-12-23T08:04:29.926Z"
    }
  ],
  "keyItems": [
    {
      "id": 2,
      "siteId": 8,
      "accountId": 1,
      "tokenId": 0,
      "tokenName": "",
      "isPrimary": true,
      "modelName": "claude-sonnet-4-5",
      "status": "unsupported",
      "latencyMs": 3,
      "httpStatus": 404,
      "failureKind": "model_missing",
      "reason": "...",
      "endpointUsed": "responses",
      "checkedAt": "2026-12-23T08:04:29.926Z"
    }
  ],
  "total": 2,
  "query": { "siteId": 8, "status": "unsupported", "sortBy": "latency", "order": "asc", "limit": 5 }
}
```

`sortBy` / `status` 传了非法值会返回 `400`，message 里指明具体字段：`Invalid sortBy in probe results query payload.` / `Invalid status in probe results query payload.`（`order` / `siteId` 等同理）。

`DELETE /api/model-probe/results` 清空全部探测结果，返回 `{ "success": true }`。

## 账号接口

### 1. 获取账号列表

`GET /api/accounts`

返回账号快照对象，而不是裸数组。响应里包含：

- `generatedAt`：快照生成时间
- `accounts`：当前全部账号，以及关联站点、凭证模式、能力信息、今日花费、运行健康状态等聚合字段
- `sites`：前端常用的站点列表快照

> [!IMPORTANT]
> 这个列表有 **15 秒快照缓存**。刚创建/修改/删除账号后立刻调 `GET /api/accounts`，可能还是旧数据（实测刚建完账号时甚至还是空数组）。写操作后要读最新状态，请用 `GET /api/accounts?refresh=1` 跳过快照缓存（它只重新聚合数据库里的当前状态，**不会去上游刷余额**）。
>
> 返回的账号行里含 `accessToken` / `apiToken` 明文，写日志时注意脱敏。

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

示例响应：

```json
{
  "generatedAt": "2026-04-09T06:00:00.000Z",
  "accounts": [
    {
      "id": 1,
      "siteId": 1,
      "username": "alice",
      "status": "active",
      "credentialMode": "apikey",
      "capabilities": {
        "canCheckin": false,
        "canRefreshBalance": false,
        "proxyOnly": true
      },
      "site": {
        "id": 1,
        "name": "My New API",
        "url": "https://api.example.com",
        "platform": "new-api"
      }
    }
  ],
  "sites": [
    {
      "id": 1,
      "name": "My New API",
      "url": "https://api.example.com",
      "platform": "new-api"
    }
  ]
}
```

### 2. 验证凭证

`POST /api/accounts/verify-token`

建议在真正保存账号前先调用一次。这样脚本可以在入库前拿到更明确的错误信息。

请求体字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `siteId` | `number` | 是 | 目标站点 ID |
| `accessToken` | `string` | 是 | Session Token / Session Cookie / API Key |
| `platformUserId` | `number` | 否 | 某些 `new-api` / `anyrouter` 站点需要手动传 |
| `credentialMode` | `string` | 否 | `auto` / `session` / `apikey`，脚本里推荐显式传 |

#### 验证 API Key

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts/verify-token" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "siteId": 1,
    "accessToken": "sk-fast-verify",
    "credentialMode": "apikey"
  }'
```

成功响应：

```json
{
  "success": true,
  "tokenType": "apikey",
  "modelCount": 2,
  "models": ["gpt-5-mini", "gpt-4o-mini"]
}
```

#### 验证 Session Token

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts/verify-token" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "siteId": 1,
    "accessToken": "session=xxxx",
    "credentialMode": "session"
  }'
```

成功响应：

```json
{
  "success": true,
  "tokenType": "session",
  "userInfo": {
    "username": "alice",
    "displayName": "Alice"
  },
  "balance": {
    "balance": 10,
    "used": 2,
    "quota": 12,
    "todayIncome": 1,
    "todayQuotaConsumption": 0.5
  },
  "apiToken": "sk-generated-by-upstream"
}
```

> [!NOTE]
> Session 模式下的 `balance` 是**对象**（不是数字），字段与余额刷新接口一致；要取余额数字请读 `balance.balance`。

> [!TIP]
> 对 `new-api` / `anyrouter` 一类站点，如果返回 `needsUserId: true`，说明脚本里要补上 `platformUserId` 再重试。

### 3. 保存账号

`POST /api/accounts`

请求体字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `siteId` | `number` | 是 | 目标站点 ID |
| `accessToken` | `string` | 是 | 输入凭证；即使是 API Key 模式，也先放这里 |
| `username` | `string` | 否 | 用户名；Session 模式下通常可由服务端自动识别 |
| `apiToken` | `string` | 否 | 可显式指定要保存的 API Key；留空时服务端会自动推断 |
| `platformUserId` | `number` | 否 | 平台用户 ID，New API 系站点常用 |
| `checkinEnabled` | `boolean` | 否 | Session 模式下是否开启签到 |
| `credentialMode` | `string` | 否 | `auto` / `session` / `apikey` |
| `refreshToken` | `string` | 否 | `sub2api` 会话可附带刷新令牌 |
| `tokenExpiresAt` | `number \| string` | 否 | `sub2api` 会话过期时间戳 |
| `skipModelFetch` | `boolean` | 否 | 为 `true` 时可跳过即时模型拉取 |

#### 保存 API Key 账号

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "siteId": 1,
    "accessToken": "sk-proxy-only",
    "credentialMode": "apikey"
  }'
```

成功响应示例：

```json
{
  "id": 1,
  "siteId": 1,
  "tokenType": "apikey",
  "credentialMode": "apikey",
  "capabilities": {
    "canCheckin": false,
    "canRefreshBalance": false,
    "proxyOnly": true
  },
  "modelCount": 1,
  "apiTokenFound": true,
  "queued": true,
  "jobId": "fda78550-cbf0-4101-b5df-b810553a42a8",
  "message": "已添加为 API Key 账号，后台正在同步模型和路由信息。"
}
```

> [!NOTE]
> - 创建接口只返回账号行和几个标记，**模型/令牌/余额是后台异步同步的**。所以创建后立刻查 `GET /api/accounts/:id/models` 可能是空数组；要看同步是否完成，用响应里的 `jobId` 去轮询 `GET /api/tasks/:id`。
> - 传了 `skipModelFetch: true` 时不会入队同步，响应里就没有 `jobId`（`queued: false`）。
> - Session 模式成功响应的 `message` 是「账号已添加，后台正在同步令牌、余额和模型信息。」

#### 保存 Session 账号

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "siteId": 1,
    "accessToken": "session=xxxx",
    "credentialMode": "session",
    "platformUserId": 1001,
    "checkinEnabled": true
  }'
```

常见失败：

- `400` + `requiresVerification: true`：凭证还没有通过验证，建议先调用 `/api/accounts/verify-token`
- `400`：`siteId` 不存在、Token 为空、凭证类型与 `credentialMode` 不匹配

> [!TIP]
> 对纯脚本导入场景，建议始终显式传 `credentialMode`，不要依赖 `auto` 推断。

### 4. 重新绑定 Session Token

`POST /api/accounts/:id/rebind-session`

用于账号 Session 过期后，脚本直接把新 Session Token 重新写回账号。

请求体字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `accessToken` | `string` | 是 | 新的 Session Token |
| `platformUserId` | `number` | 否 | 覆盖或补充平台用户 ID |
| `refreshToken` | `string` | 否 | `sub2api` 会话可附带 |
| `tokenExpiresAt` | `number \| string` | 否 | `sub2api` 会话过期时间戳 |

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/accounts/1/rebind-session" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "accessToken": "session=new-token",
    "platformUserId": 1001
  }'
```

成功响应示例：

```json
{
  "success": true,
  "account": { "id": 1, "siteId": 1, "username": "alice", "status": "active", "checkinEnabled": true, "...": "账号完整字段" },
  "tokenType": "session",
  "credentialMode": "session",
  "capabilities": {
    "canCheckin": true,
    "canRefreshBalance": true,
    "proxyOnly": false
  },
  "apiTokenFound": true
}
```

响应里的 `account` 是重绑后的完整账号行。

### 5. 更新账号

`PUT /api/accounts/:id`

只传要改的字段即可：

| 字段 | 类型 | 说明 |
|------|------|------|
| `username` | `string` | 用户名 |
| `accessToken` | `string` | 新的 Session Token / API Key |
| `apiToken` | `string \| null` | 显式指定 API Key；`null` 表示清空 |
| `status` | `string` | `active` / `disabled` / `expired` |
| `checkinEnabled` | `boolean` | 是否参与签到 |
| `unitCost` | `number \| null` | 单位成本（用于选路成本排序） |
| `extraConfig` | `string \| object \| null` | 附加配置（内部结构，非必要不要改） |
| `refreshToken` | `string \| null` | `sub2api` 刷新令牌 |
| `tokenExpiresAt` | `number \| string \| null` | `sub2api` 会话过期时间 |
| `isPinned` | `boolean` | 是否置顶 |
| `sortOrder` | `number` | 排序值（非负整数） |
| `proxyUrl` | `string \| null` | 账号级代理 |

示例（停用账号 + 关闭签到）：

```bash
curl -sS -X PUT "${METAPI_ADMIN_BASE_URL}/api/accounts/1" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "status": "disabled",
    "checkinEnabled": false
  }'
```

响应是更新后的账号对象。

> [!NOTE]
> 只要请求里出现 `accessToken` / `apiToken` / `extraConfig` / `refreshToken` 之一，服务端就会**同步重新拉取该账号的模型列表并重建路由**，这次请求可能明显变慢；`status`、`checkinEnabled` 这类字段不会触发。

### 6. 删除账号

`DELETE /api/accounts/:id`

```bash
curl -sS -X DELETE "${METAPI_ADMIN_BASE_URL}/api/accounts/1" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

响应 `{ "success": true }`，随后服务端会重建路由。该账号的令牌、模型可用性、探测配置一并级联删除（只删本地）。

### 7. 批量操作账号

`POST /api/accounts/batch`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `ids` | `number[]` | 是 | 账号 ID 列表 |
| `action` | `string` | 是 | `enable` / `disable` / `delete` / `refreshBalance` |

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/accounts/batch" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "ids": [1, 2, 3], "action": "refreshBalance" }'
```

响应：`{ "success": true, "successIds": [...], "failedItems": [{ "id": 3, "message": "..." }] }`。

### 8. 刷新账号运行健康状态

`POST /api/accounts/health/refresh`

根据账号最近一次探测 / 签到的结果，重算每个账号的「运行健康状态」（`healthy` / `unhealthy` / `degraded` / `disabled` / `unknown`）。**它不会去上游刷余额，也不会替账号签到。**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `accountId` | `number` | 否 | 只刷新指定账号；不传表示刷新全部账号 |
| `wait` | `boolean` | 否 | `true` 时同步等待并返回结果；默认异步 |

同步版：

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/accounts/health/refresh" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "accountId": 1, "wait": true }'
```

响应示例：

```json
{
  "success": true,
  "summary": {
    "total": 1,
    "healthy": 1,
    "unhealthy": 0,
    "degraded": 0,
    "disabled": 0,
    "unknown": 0,
    "success": 1,
    "failed": 0,
    "skipped": 0
  },
  "results": [
    {
      "accountId": 1,
      "username": "alice",
      "siteName": "My New API",
      "status": "success",
      "state": "healthy",
      "message": "余额刷新成功"
    }
  ]
}
```

异步版（不传 `wait` 或 `wait: false`）返回 `202` + `{ "success": true, "queued": true, "reused": false, "jobId": "5ca6a8e4-4338-41bd-b96b-97ad36002c5d", "status": "pending", "message": "..." }`，用 `GET /api/tasks/:id` 轮询。

> [!NOTE]
> 纯代理账号（API Key 连接）会被记为 `status: "skipped"`、`state: "unknown"`，`message` 为「仅代理账号不支持…」，不会报错。

### 9. 查看账号可用模型 / 手动添加模型

`GET /api/accounts/:id/models`

```json
{
  "siteId": 1,
  "siteName": "My New API",
  "models": [
    { "name": "gpt-4o-mini", "latencyMs": 820, "disabled": false, "isManual": false }
  ],
  "totalCount": 1,
  "disabledCount": 0
}
```

`POST /api/accounts/:id/models/manual`

当站点不支持模型列表接口时，手工给账号补模型：

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/accounts/1/models/manual" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "models": ["gpt-4o-mini", "claude-sonnet-4-5"] }'
```

## 余额与签到接口

### 1. 刷新单个账号余额

`POST /api/accounts/:id/balance`

无请求体，同步返回。**不要带 `Content-Type: application/json`**（Fastify 会报 `400 FST_ERR_CTP_EMPTY_JSON_BODY`）；要带就传 `{}`。

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/accounts/1/balance" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

成功响应示例：

```json
{
  "balance": 42.5,
  "used": 7.5,
  "quota": 50,
  "todayIncome": 1.2,
  "todayQuotaConsumption": 0.8
}
```

没真正去上游刷新时，会返回 `skipped: true` 并带 `reason`：

```json
{ "balance": 0, "used": 0, "quota": 0, "skipped": true, "reason": "proxy_only" }
```

| `reason` | 含义 |
|----------|------|
| `proxy_only` | API Key 类型连接没有余额接口，只能代理转发 |
| `balance_unsupported` | 该平台适配器不支持查询余额 |
| `site_disabled` | 站点已禁用，跳过 |

失败：`404` + `{"message": "account not found or platform not supported"}`；`400` + `{"message": "failed to fetch balance"}`（上游返回异常）。

> [!NOTE]
> 刷新成功后会把结果写回账号的 `balance` / `used` / `quota`，同时更新账号的运行健康状态，所以随后 `GET /api/accounts` 就能看到新数值（注意 15 秒快照缓存，急用加 `?refresh=1`）。

### 2. 批量刷新余额

用账号批量接口，`action` 传 `refreshBalance`（见上文「批量操作账号」）。它是**逐个串行**执行的，账号多时耗时较长；`skipped` 的账号也会算进 `successIds`。

### 3. 触发单个账号签到

`POST /api/checkin/trigger/:id`

无请求体，同步返回。账号需要 `checkinEnabled: true` 且是 Session 类型连接。同样**不要带 `Content-Type: application/json`**。

```bash
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/checkin/trigger/1" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

成功响应示例：

```json
{
  "success": true,
  "status": "success",
  "message": "签到成功",
  "reward": "0.5"
}
```

| `status` | 含义 |
|----------|------|
| `success` | 签到成功（`success: true`） |
| `failed` | 签到失败（`success: false`，`message` 里有原因） |
| `skipped` | 跳过（例如站点不支持签到接口 / 今日已签），响应里带 `skipped: true` |

账号不存在时返回 `{ "success": false, "message": "account not found" }`（HTTP 仍是 `200`）。

> [!TIP]
> 每次签到（含跳过/失败）都会写一条 `checkin_logs`，同时刷新该账号的运行健康状态；签到成功且平台支持时还会顺带刷新余额。

### 4. 触发全部账号签到

`POST /api/checkin/trigger`

异步执行，返回 `202`：

```json
{
  "success": true,
  "queued": true,
  "reused": false,
  "jobId": "f80681e4-00d3-4332-b0ce-19f96753d717",
  "status": "pending",
  "message": "已开始全部签到，请稍后查看签到日志"
}
```

`jobId` 是不透明的 UUID 字符串，不要假设它的格式。用 `GET /api/tasks/:id` 轮询任务，完成后 `result` 里有 `summary`（`total` / `success` / `skipped` / `failed`）和逐账号 `results`（每项 `{ accountId, username, site, result: { success, message, status, reward? } }`）。

### 5. 查询签到日志

`GET /api/checkin/logs?limit=50&offset=0&accountId=1`

`limit` 默认 50，`accountId` 可选。返回按时间倒序的日志数组。

> [!IMPORTANT]
> 每一项是**嵌套的 join 结构**，不是平的：`status` / `message` / `reward` 在 `checkin_logs` 子对象里，不在顶层。

```json
[
  {
    "checkin_logs": {
      "id": 3,
      "accountId": 2,
      "status": "success",
      "message": "签到成功",
      "reward": "0.5",
      "createdAt": "2026-12-23 07:06:21"
    },
    "accounts": { "id": 2, "username": "alice", "status": "active", "...": "账号完整字段" },
    "sites": { "id": 10, "name": "My New API", "platform": "new-api", "...": "站点完整字段" },
    "failureReason": {
      "code": "unknown_error",
      "category": "unknown",
      "title": "执行成功",
      "actionHint": "无需操作",
      "detailHint": "任务已成功完成。"
    }
  }
]
```

### 6. 设置签到计划

`PUT /api/checkin/schedule`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `mode` | `string` | 否 | `cron`（默认）或 `interval` |
| `cron` | `string` | `mode: cron` 时 | 如 `0 8 * * *` |
| `intervalHours` | `number` | `mode: interval` 时 | 间隔小时数 |

```bash
curl -sS -X PUT "${METAPI_ADMIN_BASE_URL}/api/checkin/schedule" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "mode": "cron", "cron": "0 8 * * *" }'
```

响应只回显本次传的字段：`{ "success": true, "mode": "cron", "cron": "0 8 * * *" }`；`interval` 模式则是 `{ "success": true, "mode": "interval", "intervalHours": 6 }`。

## 账号令牌（Token）接口

这组接口管理的是**账号下的上游 API Key 列表**（`account_tokens` 表），只对 **Session 类型账号**有意义。API Key 类型的连接（`credentialMode: apikey`）没有这一层，调用会返回 `400` + `{"success": false, "message": "API Key 连接不支持..."}`。

### 1. 列出账号令牌

`GET /api/account-tokens`（可选 `?accountId=1`）

返回数组，每项结构如下（字段名是 `tokenGroup`，不是 `group`）：

```json
[
  {
    "id": 1,
    "accountId": 2,
    "name": "default",
    "tokenGroup": "default",
    "valueStatus": "ready",
    "source": "sync",
    "enabled": true,
    "isDefault": true,
    "createdAt": "2026-12-23T07:06:21.753Z",
    "updatedAt": "2026-12-23T07:06:21.761Z",
    "tokenMasked": "sk-fak***0001",
    "account": { "id": 2, "username": "alice", "status": "active" },
    "site": { "id": 10, "name": "My New API", "url": "https://api.example.com", "platform": "new-api" }
  }
]
```

**列表不返回明文 token**（只有 `tokenMasked`），明文要用下面的 `/value` 接口取。API Key 类型账号的令牌不会出现在列表里（会被过滤掉）。

### 2. 新增账号令牌

`POST /api/account-tokens`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `accountId` | `number` | 是 | 所属账号 ID |
| `token` | `string` | 否 | 令牌明文。**不传则会去上游站点创建一个新令牌** |
| `name` | `string` | 否 | 名称；不传时自动生成 `key-1`、`key-2` … |
| `enabled` | `boolean` | 否 | 默认 `true` |
| `isDefault` | `boolean` | 否 | 设为默认令牌 |
| `group` | `string` | 否 | 分组 |
| `source` | `string` | 否 | 来源标记 |
| `unlimitedQuota` | `boolean` | 否 | 仅「上游创建」时生效 |
| `remainQuota` | `number` | 否 | 仅「上游创建」时生效；有限额度必填 |
| `expiredTime` | `number` | 否 | 仅「上游创建」时生效 |
| `allowIps` | `string` | 否 | 仅「上游创建」时生效 |
| `modelLimitsEnabled` | `boolean` | 否 | 仅「上游创建」时生效 |
| `modelLimits` | `string` | 否 | 仅「上游创建」时生效 |

两种用法：

```bash
# 1) 已知明文，直接写入本地
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/account-tokens" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "accountId": 1, "token": "sk-xxxxxxxx", "name": "main" }'

# 2) 不给 token，让服务端去上游创建并同步回来
curl -sS -X POST "${METAPI_ADMIN_BASE_URL}/api/account-tokens" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{ "accountId": 1, "name": "auto-1", "unlimitedQuota": true }'
```

> [!NOTE]
> 如果传进来的 `token` 是**被遮盖过的**（形如 `sk-****abcd`），服务端会把它存成「待补全」状态并强制 `enabled: false`，等后续用 `PUT` 补全明文后才可用。

两种用法的响应不同：

**1）带 `token`（本地直写）**：返回 `{ "success": true, "token": { ... } }`，这里的 `token` 对象**包含明文 `token` 字段**（与列表不同）。

**2）不带 `token`（上游创建）**：返回同步结果，带 `createdViaUpstream: true`：

```json
{
  "success": true,
  "createdViaUpstream": true,
  "accountId": 2,
  "accountName": "alice",
  "status": "synced",
  "synced": true,
  "created": 1,
  "updated": 1,
  "total": 3,
  "defaultTokenId": 1,
  "coverageRefresh": { "refresh": [], "rebuild": null },
  "token": { "id": 1, "name": "default", "token": "sk-fake-key-0001", "...": "令牌完整字段" }
}
```

上游创建失败返回 `502`（`站点创建令牌失败`）。

### 3. 更新账号令牌

`PUT /api/account-tokens/:id`

可改字段：`name` / `token` / `group` / `enabled` / `isDefault` / `source`，只改本地记录，未传的字段保持原值。响应 `{ "success": true, "token": { ... } }`。

### 4. 设为默认令牌

`POST /api/account-tokens/:id/default` → `{ "success": true }`。待补全（没有明文）的令牌不能设为默认，会返回 `400`。

### 5. 读取令牌明文

`GET /api/account-tokens/:id/value`

```json
{ "success": true, "id": 2, "name": "main", "token": "sk-manual-token-999", "tokenMasked": "sk-man***-999" }
```

### 6. 删除账号令牌

`DELETE /api/account-tokens/:id`

> [!WARNING]
> 删除会**先尝试到上游站点删除这个令牌**，上游删除失败时本地不会删，并返回 `502`。只有上游删除成功（或该令牌本来就不需要上游删除）才会删本地记录。

### 7. 从上游同步令牌

| 接口 | 作用 |
|------|------|
| `POST /api/account-tokens/sync/:accountId` | 同步单个账号的上游令牌列表 |
| `POST /api/account-tokens/sync-all` | 同步全部账号；请求体传 `{"wait": true}` 时同步等待 |

同步会按上游结果补建/更新本地令牌记录；不支持该能力的平台返回 `400`，上游失败返回 `502`。

单账号同步响应示例（顶层直接是同步结果，不是 `{ token }`）：

```json
{
  "success": true,
  "accountId": 2,
  "accountName": "alice",
  "siteName": "My New API",
  "status": "synced",
  "synced": true,
  "created": 0,
  "updated": 1,
  "maskedPending": 0,
  "pendingTokenIds": [],
  "total": 2,
  "defaultTokenId": 1,
  "coverageRefresh": { "refresh": [], "rebuild": null }
}
```

`sync-all` 响应是汇总形式：`{ "success": true, "summary": { "total", "synced", "skipped", "failed", "created", "updated" }, "results": [ { "accountId", "status", "reason", "message", ... } ] }`。API Key 类型账号会被记为 `status: "skipped"`、`reason: "apikey_connection"`。

### 8. 批量操作令牌

`POST /api/account-tokens/batch`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `ids` | `number[]` | 是 | 令牌 ID 列表 |
| `action` | `string` | 是 | `enable` / `disable` / `delete` |

响应同样是 `{ "success": true, "successIds": [...], "failedItems": [...] }`；不存在的 id 会进 `failedItems`，`message` 是 `Token not found`（注意是英文）。

## 异步任务查询

### 1. 查询单个任务

`GET /api/tasks/:id`

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/tasks/5ca6a8e4-4338-41bd-b96b-97ad36002c5d" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

响应示例：

```json
{
  "success": true,
  "task": {
    "id": "5ca6a8e4-4338-41bd-b96b-97ad36002c5d",
    "type": "checkin",
    "title": "全部账号签到",
    "status": "succeeded",
    "message": "全部账号签到完成：成功 1，跳过 0，失败 0",
    "error": null,
    "result": {
      "summary": { "total": 1, "success": 1, "skipped": 0, "failed": 0 },
      "total": 1,
      "results": [
        {
          "accountId": 2,
          "username": "alice",
          "site": "My New API",
          "result": { "success": true, "message": "签到成功", "reward": "0.5", "status": "success" }
        }
      ]
    },
    "dedupeKey": "checkin-all",
    "createdAt": "2026-12-23T07:06:21.900Z",
    "updatedAt": "2026-12-23T07:06:21.910Z",
    "startedAt": "2026-12-23T07:06:21.905Z",
    "finishedAt": "2026-12-23T07:06:21.910Z",
    "expiresAtMs": 1798031085193,
    "logs": []
  }
}
```

`status` 取值：`pending` / `running` / `succeeded` / `failed`。任务记录保存在内存里，保留约 6 小时，服务重启后丢失 —— 长期结果请以 `checkin_logs` / `GET /api/accounts` 为准。

### 2. 查询最近任务列表

`GET /api/tasks?limit=50` → `{ "tasks": [...] }`。

## OAuth 接口

如果你要自动化的是 Codex / Claude / Gemini CLI / Antigravity 这类 provider 授权，请使用下面这组接口。

### 1. 获取可用 provider

`GET /api/oauth/providers`

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/oauth/providers" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

示例响应：

```json
{
  "providers": [
    {
      "provider": "codex",
      "label": "Codex",
      "platform": "codex",
      "enabled": true,
      "loginType": "oauth",
      "requiresProjectId": false,
      "supportsDirectAccountRouting": true,
      "supportsCloudValidation": true,
      "supportsNativeProxy": true
    }
  ]
}
```

### 2. 启动 OAuth 授权

`POST /api/oauth/providers/:provider/start`

请求体字段：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `projectId` | `string` | 否 | 某些 provider 可选传入的项目 ID，例如 Gemini CLI |
| `proxyUrl` | `string \| null` | 否 | 本次 OAuth 流程使用的显式代理；传 `null` 可清空继承代理 |

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/oauth/providers/codex/start" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{}'
```

成功响应：

```json
{
  "provider": "codex",
  "state": "oauth-state-123",
  "authorizationUrl": "https://auth.example.com/authorize?...",
  "instructions": {
    "redirectUri": "http://localhost:1455/auth/callback",
    "callbackPort": 1455,
    "callbackPath": "/auth/callback",
    "manualCallbackDelayMs": 15000
  }
}
```

### 3. 查询 OAuth 会话状态

`GET /api/oauth/sessions/:state`

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/oauth/sessions/oauth-state-123" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

典型状态包括：

- `pending`
- `success`
- `error`

### 4. 手动回填 callback URL

`POST /api/oauth/sessions/:state/manual-callback`

当浏览器已经完成授权，但回调没有自动打到 Metapi 时，可以手动提交最终 callback URL。

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/oauth/sessions/oauth-state-123/manual-callback" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "callbackUrl": "http://localhost:1455/auth/callback?code=demo&state=oauth-state-123"
  }'
```

### 5. 列出已有 OAuth 连接

`GET /api/oauth/connections`

示例：

```bash
curl -sS "${METAPI_ADMIN_BASE_URL}/api/oauth/connections?limit=50&offset=0" \
  -H "Authorization: Bearer ${METAPI_AUTH_TOKEN}"
```

### 6. 重绑或删除 OAuth 连接

| 接口 | 作用 |
|------|------|
| `POST /api/oauth/connections/:accountId/rebind` | 为已有 OAuth 账号重新发起授权 |
| `DELETE /api/oauth/connections/:accountId` | 删除 OAuth 连接 |

## 常见失败返回

### 站点创建冲突

当同一个 `(platform, url)` 已存在时，会返回：

```json
{
  "error": "A new-api site with URL https://api.example.com already exists."
}
```

### 需要补平台用户 ID

某些 `new-api` / `anyrouter` 站点会返回：

```json
{
  "success": false,
  "needsUserId": true,
  "message": "This site requires a user ID. Please fill in your site user ID."
}
```

这时请在 `/api/accounts/verify-token` 或 `/api/accounts` 里补上 `platformUserId`。

### 平台用户 ID 不匹配

```json
{
  "success": false,
  "invalidUserId": true,
  "message": "The provided user ID does not match this token. Please check your site user ID."
}
```

### 命中防护盾

```json
{
  "success": false,
  "shieldBlocked": true,
  "message": "This site is shielded by anti-bot challenge. Create an API key on the target site and import that key."
}
```

这通常意味着账号密码或 Session 流程被防护页拦住了，更适合改用 API Key 模式。

### 验证过于频繁

`POST /api/accounts/verify-token` 对同一来源 IP 有速率限制。超过限制后会返回：

```json
{
  "success": false,
  "message": "请求过于频繁，请稍后再试"
}
```

建议脚本在这类错误上做退避重试。

## 下一步

- [上游接入](./upstream-integration.md) — 查看不同站点类型应该怎么填 URL、凭证和 User ID
- [OAuth 管理](/oauth) — 查看浏览器授权、回调和重绑逻辑
- [配置说明](./configuration.md) — 查看 `AUTH_TOKEN`、`ADMIN_IP_ALLOWLIST`、系统代理等配置项
- [客户端接入](./client-integration.md) — 如果你要接的是 `/v1/*` 代理接口而不是后台管理接口，请看这里
