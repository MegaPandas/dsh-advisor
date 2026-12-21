# DSH Advisor

[English](../README.md) · **简体中文**

[![npm 版本](https://img.shields.io/npm/v/@megapandas/dsh-advisor)](https://www.npmjs.com/package/@megapandas/dsh-advisor)

DSH Advisor 是受 MiniMax Code 启发的 DeepSeek Harness 只读顾问插件。主模型可以调用 `advisor`，请另一模型独立核查架构方案、排障思路或高风险改动。

[安装与启用](#安装与启用) · [会话命令](#会话命令) · [咨询流程](#咨询流程) · [数据与权限](#数据与权限) · [咨询限制](#咨询限制) · [本地开发](#本地开发) · [MITNC-1.0 许可证](../LICENSE)

## 安装与启用

需要 DSH Web `>=0.3.0-rc.1 <0.4.0` 和 Node.js 22 或更高版本。安装或更新插件后，重启 DSH Web。

```bash
dsh plugin --profile web add @megapandas/dsh-advisor@latest
```

从 Advisor 0.3.0 起，**按 DSH 版本号的前两位选择 Advisor**。例如，DSH 0.3.x 用户应选择 Advisor 0.3.x 中的最新版。两者的修订号独立递增。具体兼容范围见所选版本 `package.json` 中的 `engines.dsh`。

如果 `@latest` 需要更高版本的 DSH，请从 [npm 版本列表](https://www.npmjs.com/package/@megapandas/dsh-advisor?activeTab=versions) 选择兼容版本，将上面命令中的 `@latest` 替换为 `@` 加完整版本号。

顾问默认关闭。要在当前会话启用，请点击输入框旁的「顾问」并选择来源。要让所有会话默认启用，请在插件设置中选择来源，打开「默认启用顾问」，点击「保存更改」。

| 顾问来源 | 在 DSH 主机上需要完成的准备 |
| --- | --- |
| DSH | 从 DSH 模型目录选择提供方和模型。 |
| Codex | 安装官方 `codex`，用运行 DSH Web 的系统账号登录，通过 `codex login status` 检查。 |
| Antigravity | 安装官方 `agy`，用运行 DSH Web 的系统账号登录，通过 `agy login --status` 检查。 |

DSH Web 需要能从自己的 `PATH` 找到所选 CLI。每个 CLI 沿用自己的登录、配置和额度。初次使用建议将「模型 ID」留空，「思考强度」保留为「CLI 默认」。在输入框菜单中修改这两项后，点击「应用到当前会话」。

输入 `/advisor status` 可以查看当前选择，这条命令只检查配置。要实际试用，请让主模型就某个具体文件咨询顾问。展开「顾问」条目可查看来源、问题、回答和耗时。如果 CLI 提示模型不支持指定的思考强度，可用 `/advisor effort default` 恢复默认强度。

## 会话命令

输入框旁的顾问控件和下列命令只影响当前会话。各来源分别记住模型和思考强度，切换来源从下一次咨询生效。

| 命令 | 作用 |
| --- | --- |
| `/advisor` 或 `/advisor status` | 查看当前选择和会话是否有单独设置 |
| `/advisor on`、`/advisor off` | 启用或关闭顾问，保留当前选择 |
| `/advisor dsh`、`/advisor codex`、`/advisor agy` | 切换来源并启用顾问。使用 DSH 时需选好模型 |
| `/advisor <provider>/<model> [effort]` | 选择 DSH 模型并启用顾问。省略强度时，新模型支持原 DSH 强度就沿用该值 |
| `/advisor codex <model> [effort]`、`/advisor agy <model> [effort]` | 选择 CLI 并启用顾问。模型填 `default` 使用默认模型，省略强度则使用 CLI 默认强度 |
| `/advisor effort <level>`、`/advisor effort default` | 指定当前来源的思考强度，或恢复默认强度 |
| `/advisor reset` | 清除当前会话的所有单独设置，恢复全局默认设置 |

例如，`/advisor codex default high` 使用 Codex 默认模型并指定高思考强度。输入 `/advisor agy default` 切换到 Antigravity 的默认模型和强度，再输入 `/advisor codex` 即可回到之前的 Codex 设置。

## 咨询流程

主模型通过 `advisor({ question, context?, files? })` 提问。插件按统一格式生成一份简报，交给用户选定的顾问。成功时，主模型只收到回答正文。失败时，主模型收到工具错误，插件不会改用其他来源重试。

![一份简报交给选定的 DSH 模型、Codex 或 Antigravity，主模型只收到回答正文。](./images/consultation.zh-CN.svg)

## 数据与权限

简报包含本轮首条带有非空文本的用户消息中的文字、主模型的问题，以及可选的背景和文件路径。文件路径只提供线索，插件不会自动附上文件内容。所选顾问可以在查证时读取工作区数据。

- **DSH** 沿用原有顾问系统提示，可使用 DSH 在当前步骤开放的 `read`、`grep` 和 `glob`。需要交互审批的查证会被拒绝。每次查证最多保留前 16,000 个字符，超出部分会截断并标注。点击查证记录中读取成功的路径可打开对应文件。审查 Git 改动时，主模型应在背景中提供相关差异或日志。
- **Codex** 通过 [`codex exec`](https://developers.openai.com/codex/noninteractive/) 从标准输入接收简报，使用 `--sandbox read-only`、`approval_policy="never"` 和 `--ephemeral`。
- **Antigravity** 使用 [`agy -p`](https://antigravity.google/docs/cli/headless/) 和[规划模式](https://antigravity.google/docs/cli/modes/)，同时通过[单次会话权限](https://antigravity.google/docs/permissions/?tab=cli)拒绝 `write_file(*)`、`command(*)` 和 `mcp(*)`。简报作为命令行参数传入，受操作系统参数长度限制，能查看进程参数的用户也能看到简报。

CLI 在当前会话的工作目录启动。会话未指定目录时，沿用 DSH 进程的工作目录。官方客户端负责权限和查证，DSH 的查证规则与记录仅适用于 DSH 模型。CLI 异常退出时，Web 咨询详情显示退出状态，并在有标准错误输出时附上最后一行诊断信息，最多 1,024 个字符。

## 咨询限制

| 插件设置 | 默认值 | 范围 |
| --- | --- | --- |
| 咨询超时（`timeoutMs`，所有来源） | 10 分钟（600 秒） | 5–1800 秒，配置值以毫秒计 |
| 最多查证轮数（`maxSteps`，仅 DSH） | 5 轮 | 1–12 轮 |

DSH 一轮可以包含多次查证。达到上限后，顾问会根据已有证据再回答一次，此时无法调用工具。超时或取消会中止 DSH 模型请求和正在执行的查证，或终止 CLI 进程。回答为空或 DSH 回答因输出上限被截断时，咨询失败。

## 本地开发

在项目根目录依次运行以下命令。集成测试会加载构建后的 Host 和 Web 插件，修改源码后请先重新构建再测试。

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
```

要试用本地构建，请在项目根目录运行以下命令。

```bash
dsh plugin --profile web add "$PWD"
```

重启 DSH Web，按[安装与启用](#安装与启用)中的说明选择模型并检查状态。
