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

顾问默认关闭。启用前请确认所选模型可以接收[本轮请求和查证结果](#数据与权限)。

- 要**仅在当前会话启用**，在输入框旁的顾问控件中选择模型即可。
- 要**默认启用**，在插件设置中选择顾问模型，打开「默认启用顾问」，点击「保存更改」。

输入 `/advisor status` 检查配置。显示 `advisor on` 和提供方、模型名称后，主模型就可以按需咨询顾问。若显示 `(no model selected)`，请先选择模型。

咨询时，展开「顾问」条目可查看问题、查证进度和建议。点击读取成功的文件路径可打开对应位置。

## 会话命令

输入框旁的顾问控件和下列命令只影响当前会话。单独设置的选项随会话保存，其余选项沿用全局设置。

| 命令 | 作用 |
| --- | --- |
| `/advisor` 或 `/advisor status` | 查看开关、模型、已指定的思考强度和设置来源 |
| `/advisor on`、`/advisor off` | 启用或关闭顾问，保留模型选择 |
| `/advisor <provider>/<model> [effort]` | 选择模型并启用顾问。省略思考强度时，若新模型支持当前强度则保留，否则使用模型默认值 |
| `/advisor effort <level>` | 指定当前模型支持的思考强度 |
| `/advisor effort default` | 使用模型默认的思考强度 |
| `/advisor reset` | 清除当前会话的所有单独设置，重新沿用全局设置 |

## 咨询流程

启用顾问并选好模型后，主模型自行决定何时调用 `advisor`。顾问可以直接根据简报回答，也可以先查证。

![顾问可以直接回答，也可以先通过 DSH 只读工具查证，再向主模型返回建议。](./images/consultation.zh-CN.svg)

例如，顾问在同一次回复中请求搜索一次、读取两次文件，这三次查证合计只算一轮。

## 数据与权限

每次咨询时，所选顾问模型会收到一份简报和后续查证结果。

- **用户请求**取自本轮首条含非空文本的用户消息，仅提取文本。
- 主模型提出的问题（`question`），以及可选的背景（`context`）和文件线索（`files`）。
- 查证工具返回的文本，可能包含文件内容。每次工具调用最多保留前 16,000 个字符，超出部分会截断并标注。

顾问只能使用 DSH 在当前代理、本轮步骤中开放的 `read`、`grep` 和 `glob`。文件访问和敏感内容限制由 DSH 控制。需要交互审批的查证会被拒绝。没有可用工具时，顾问根据简报回答。

顾问不能写文件、运行 Shell、执行 Git 命令或调用其他顾问。审查未提交的改动或提交历史时，主模型应在 `context` 中提供相关 Git 差异、状态或日志摘录。

咨询成功后，插件只将建议正文返回给主模型。界面的查证记录显示工具名、路径或搜索摘要和执行状态。

## 咨询限制

以下选项在插件设置中调整，对所有会话生效。

| 设置 | 默认值 | 范围 |
| --- | --- | --- |
| 最多查证轮数（`maxSteps`） | 5 轮 | 1–12 轮 |
| 咨询超时（`timeoutMs`） | 120 秒 | 5–600 秒，配置值以毫秒计 |

一轮可以包含多次查证。达到轮数上限后，顾问会根据已有证据再回答一次，此时无法调用工具。

超时或取消会向模型请求和正在执行的查证发送中止信号。模型请求失败、回答因输出上限被截断或回答为空时，主模型会收到工具错误。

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
