# n8n Telegram 探测机器人

这个工作流负责 Telegram 交互；站点范围、模型探测和余额刷新由 MetAPI 的[远程探测 API](./remote-probe-api.md)处理。

## 部署

1. 准备可访问的 MetAPI 和支持 Telegram 富消息（`sendRichMessage`）的 n8n，在 [@BotFather](https://t.me/BotFather) 创建机器人。
2. 在 n8n 中导入 [`integrations/telegram-bot-workflow.json`](../integrations/telegram-bot-workflow.json)。为 Telegram Trigger 和各 Telegram 节点选择同一个 **Telegram API** 凭据，在凭据中填写 Bot Token。
3. 新建 **Header Auth** 凭据：名称可用 `MetAPI Auth`，请求头名为 `Authorization`，值为 `Bearer <AUTH_TOKEN>`。为「获取站点列表」「查询是否在跑」「发起探测」「查询任务状态」选用这个凭据。使用 MetAPI 的管理员令牌，不是下游代理 Key。
4. 在「预处理」节点设置 `METAPI`（实例地址）和 `ALLOWED_USERS`（允许使用机器人的 Telegram 用户 ID）。不要在 Code 节点写入令牌。若 MetAPI 启用了后台 IP 白名单，将 n8n 的出口地址加入白名单。
5. 保存并发布工作流（旧版 n8n 叫启用）。先发 `/help` 确认机器人应答，再用 `/targets` 验证站点列表。

若要配置 Telegram 的命令菜单，可在 [@BotFather](https://t.me/BotFather) 使用 `/setcommands`，只登记命令名，例如 `probe - 发起探测`；不要把 `all` 或站点 ID 写进命令名。

## 使用

| 命令 | 用途 |
| --- | --- |
| `/target`、`/targets` | 获取当前可探测站点，打开多选面板。可全选、清空、刷新或探测已选站点 |
| `/probe`、`/probe all` | 探测连接管理范围内的全部可探测站点 |
| `/probe 1,2` | 探测指定站点 ID，以逗号分隔 |
| `/reprobe` | 重跑最近一次发起探测的站点范围；未记录时需先发起一次探测 |
| `/status`、`/status <任务ID>` | 查询最近一次或指定任务 |
| `/help` | 查看帮助 |

每次发 `/targets`、`/target` 或点面板的「刷新」，都会重新读取站点范围。它与网页共用 **连接管理 → 完整账号** 与 **直连 Key** 的站点并集；空列表或读取失败不会继续显示旧缓存。旧键盘仍带有已移出范围的站点时，服务端也会跳过它。

探测先用每把 Key 实时获取模型目录；无法获取时本轮跳过，结果消息列出跳过数和最多 5 条原因。探测消耗真实配额。长结果会分成多条富消息，按站点名、模型名排序，只列本轮可用的模型。

探测完成前会按站点刷新余额。成功时显示本轮金额，使用同站其他账号的余额会标注来源；未刷新时显示已有金额并标注「未刷新」。在 Telegram 发起探测后，可以在网页点「刷新」读取服务端记录；查不到对应记录会显示「刷新状态未知」。在[模型可用性设置](./configuration.md)中选择站点，可按 Key 调整是否参与、接口、流式选项、User-Agent 和请求头，也可按站点关闭特定模型的主动测试。Telegram 直接使用已保存的设置，无需修改工作流。

## 故障排查

| 现象 | 检查 |
| --- | --- |
| 机器人不回复 | 工作流是否已发布、Telegram 凭据是否正确、用户 ID 是否在 `ALLOWED_USERS` 内 |
| MetAPI 返回 `401` 或 `403` | Header Auth 是否带了正确的管理员令牌，后台 IP 白名单是否允许 n8n 出口 |
| `/targets` 没有站点 | 检查连接范围、站点是否启用探测、Key 的实时目录和模型匹配规则 |
| 点「直接探测」后只有统计提示 | 入队前还要实时预览目录，可缩小站点范围；在 n8n 的 **Executions** 查看「查询是否在跑」和「发起探测」 |
| 任务查不到 | 任务未启动、已过期或服务重启；先核对最近任务再决定是否重跑 |
| `/reprobe` 没有记录 | 用 `/probe` 或多选面板重新选择范围并发起一次 |

## 更新工作流

已配置好的实例优先同步需要变更的节点，保留原有凭据、地址、用户白名单和连线，然后保存并发布。只有明确要覆盖整份工作流时才使用 `integrations/deploy-telegram-bot-workflow.mjs`：它会替换节点、连线及部分配置。

本地验证不需要调用线上服务：

```powershell
node integrations/telegram-bot-workflow.simulate.mjs
node integrations/telegram-bot-workflow.render.test.mjs
node --test integrations/telegram-bot-workflow.balance-check.mjs
```

维护时保留三处行为：从 Telegram 回传的键盘恢复勾选状态；探测前应答按钮、发送进度提示并查 `/active`；发起任务用 `waitForCompletion: false`，结果用 `/status` 查询。收发面板使用 Telegram 节点的固定按钮槽位，调整布局时同步更新本地断言。
