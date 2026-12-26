# 本地测试服务器

本页只说明如何启动一个**隔离的本地 SQLite 测试实例**。如果是开发热更新或跑自动化测试，请看 [`CONTRIBUTING.md`](./CONTRIBUTING.md) 和 `package.json` scripts。

## 环境要求

- Node.js 25+（以 `.nvmrc` 和 `package.json` 的 `engines.node` 为准）
- npm（仓库和 CI 统一使用 npm，不要混用 pnpm）

首次安装依赖：

```bash
npm ci
```

## 启动隔离测试服务器

先完整构建 Web、Server 和 Desktop 资源（首次启动或代码更新后执行）：

```bash
npm run build
```

### Windows PowerShell

在仓库根目录运行：

```powershell
$env:AUTH_TOKEN = 'test-admin-token'
$env:DATA_DIR = '.\tmp\test-db'
node dist/server/index.js
```

### Linux / macOS / Git Bash

```bash
AUTH_TOKEN=test-admin-token DATA_DIR=./tmp/test-db node dist/server/index.js
```

默认地址为 `http://localhost:4000`，管理后台令牌为 `test-admin-token`。首次启动会在 `tmp/test-db` 建立隔离的 SQLite 数据库；不要在这里填生产账号、令牌或真实站点密钥。

停止服务后，若要清空测试数据，可删除 `tmp/test-db` 目录。该目录已被 Git 忽略。

## 自动化测试

```bash
npm test
```

运行单个测试文件：

```bash
npx vitest run --root . src/server/services/modelProbeRunService.test.ts
```

测试结果和可运行命令以 `package.json` 为准；不要再使用旧版 worktree 路径或已删除的 `scripts/seed-test-data.js`。
