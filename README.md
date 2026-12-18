# DSH Advisor

[![npm 版本](https://img.shields.io/npm/v/@megapandas/dsh-advisor)](https://www.npmjs.com/package/@megapandas/dsh-advisor)

DSH Advisor 是一款受 MiniMax Code 启发的 DeepSeek Harness 只读顾问插件。主模型可调用 `advisor`，让另一模型独立核查架构方案、排障思路或高风险变更。

## 安装与更新

适用于 DSH Web `>=0.3.0-rc.1 <0.4.0`，需要 Node.js 22 或更高版本。

```bash
dsh plugin --profile web add @megapandas/dsh-advisor@latest
```

重启 DSH Web，在插件设置中选择顾问模型并启用。输入 `/advisor status` 查看当前配置。

## 使用

顾问默认关闭。插件设置中的模型、思考强度、查证轮数和超时是全局默认值。

输入框旁的顾问控件仅修改当前会话。它会显示当前生效的模型，并标明是否沿用全局默认设置。选择模型会启用顾问。也可以使用以下命令。

| 命令 | 作用 |
| --- | --- |
| `/advisor` 或 `/advisor status` | 查看当前生效的配置 |
| `/advisor on`、`/advisor off` | 在当前会话中启用或关闭顾问 |
| `/advisor <provider>/<model> [effort]` | 切换模型并启用顾问。省略强度时保留兼容的值，否则使用模型默认值 |
| `/advisor effort <level>`、`/advisor effort default` | 指定思考强度或恢复模型默认强度 |
| `/advisor reset` | 清除当前会话的覆盖设置，重新继承全局配置 |

会话设置随会话记录保存。咨询时可展开顾问条目查看问题、查证进度和建议，点击读取成功的文件路径可打开相应位置。

## 顾问能看到什么

顾问模型会收到当前轮用户请求的文本、主模型提出的问题（`question`）和可选的背景（`context`）、文件线索（`files`）。涉及未提交的改动或提交历史时，主模型应把相关 Git 差异、状态或日志摘录放进 `context`。

顾问只能调用 DSH 在当前 Agent、本轮步骤中开放的 `read`、`grep` 和 `glob`。文件访问范围、敏感文件限制和结果处理取决于宿主策略。需要交互审批的查证会被拒绝。顾问没有独立的文件或 Git 访问通道，也不能调用写入工具、Shell 或其他顾问。没有可用查证工具时，顾问根据简报回答。

查证结果会送给所选顾问模型。插件只将建议正文返回主模型，界面中的查证记录包含工具名、路径或搜索摘要和执行状态。

## 咨询限制

- `maxSteps` 默认为 5，范围为 1–12。一轮可以包含多次查证。达到上限后，顾问根据已有证据再做一次无工具回答。
- `timeoutMs` 默认为 120000，设置页以秒为单位，范围为 5–600 秒。超时或取消会向模型请求和正在执行的查证传递中止信号。
- 模型请求失败、输出被截断或回答为空时，主模型收到工具错误。

## 本地开发

在项目根目录运行以下命令。集成测试会加载构建后的 Host 和 Web 插件。

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm test
```

将本地插件挂载到 `web` 配置：

```bash
dsh plugin --profile web add "$PWD"
```

## License

本项目采用 [MIT 许可证](./LICENSE)。
