# DSH Advisor

**English** · [简体中文](./docs/README.zh-CN.md)

[![npm version](https://img.shields.io/npm/v/@megapandas/dsh-advisor)](https://www.npmjs.com/package/@megapandas/dsh-advisor)

DSH Advisor is a read-only plugin for DeepSeek Harness inspired by MiniMax Code. The primary model can call `advisor` to get a second opinion on design decisions, debugging hypotheses, or risky changes.

[Getting started](#getting-started) · [Session commands](#session-commands) · [How a consultation works](#how-a-consultation-works) · [Data and permissions](#data-and-permissions) · [Consultation limits](#consultation-limits) · [Local development](#local-development) · [MITNC-1.0 license](./LICENSE)

## Getting started

Requires DSH Web `>=0.3.0-rc.1 <0.4.0` and Node.js 22 or later. Run this command to install or update the plugin, then restart DSH Web.

```bash
dsh plugin --profile web add @megapandas/dsh-advisor@latest
```

**Choosing a version.** Starting with Advisor 0.3.0, match the first two version numbers to DSH. For example, use the latest Advisor 0.3.x with DSH 0.3.x. Patch numbers advance independently. Check `engines.dsh` in the selected release’s `package.json` for the exact supported range.

If `@latest` targets a newer DSH version, replace it in the command above with an exact version from the [npm version list](https://www.npmjs.com/package/@megapandas/dsh-advisor?activeTab=versions).

The advisor is off by default. Before enabling it, make sure you can share [the current request and check results](#data-and-permissions) with the selected model.

- **For this session only**, select a model using the advisor control next to the chat input.
- **To enable it by default**, open the plugin settings, select an advisor model, turn on **Enable advisor by default**, and click **Save changes**.

Run `/advisor status` to check your setup. When you see `advisor on` followed by the provider and model, the primary model can consult the advisor as needed. If you see `(no model selected)`, select a model first.

Expand the **Advisor** entry to see the question, check progress, and advice. Click the path of a file the advisor successfully read to open it at the relevant location.

## Session commands

The advisor control and these commands affect only the current session. The session saves your overrides. Other settings continue to use the global defaults.

| Command | Effect |
| --- | --- |
| `/advisor` or `/advisor status` | Show whether the advisor is on, the selected model, any explicit reasoning effort, and whether the session has overrides. |
| `/advisor on`, `/advisor off` | Enable or disable the advisor without changing the selected model. |
| `/advisor <provider>/<model> [effort]` | Select a model and enable the advisor. If you omit the effort, the new model keeps the current level if supported. Otherwise it uses its default. |
| `/advisor effort <level>` | Set a reasoning effort level supported by the current model. |
| `/advisor effort default` | Use the model’s default reasoning effort. |
| `/advisor reset` | Clear all session overrides and restore global defaults. |

## How a consultation works

Enabling the advisor and selecting a model makes the tool available. The primary model decides when to call it. The advisor can answer from the brief alone.

![The advisor can answer directly or run read-only checks before returning advice to the primary model.](./docs/images/consultation.svg)

For example, if the advisor requests one search and two file reads in a single response, all three checks count as one round.

## Data and permissions

For each consultation, the selected advisor model receives a brief and the results of any checks.

- The brief includes the text of the first user message in the current turn that contains nonempty text.
- The primary model supplies a question (`question`) and can include background information (`context`) and suggested files (`files`).
- Check results can include file contents. The plugin sends up to the first 16,000 characters of text per tool call and marks truncated results.

The advisor can use only `read`, `grep`, and `glob`, and only when DSH makes them available to the current agent in the current step. DSH controls file access and restrictions on sensitive content. The plugin rejects checks that require interactive approval. If no tools are available, the advisor answers from the brief.

The advisor cannot write files, run shell or Git commands, or call other advisors. For reviews of uncommitted changes or commit history, the primary model should include relevant excerpts from Git diffs, status, or logs in `context`.

On success, the plugin returns only the advice text to the primary model. The check history in the UI shows the tool name, file path or search summary, and outcome.

## Consultation limits

These plugin settings apply to all sessions.

| Setting | Default | Range |
| --- | --- | --- |
| Max check rounds (`maxSteps`) | 5 rounds | 1–12 rounds |
| Timeout (`timeoutMs`) | 120 seconds | 5–600 seconds in the UI, stored in milliseconds |

A round can include multiple checks. Once the advisor reaches the round limit, it makes one final attempt to answer from the evidence it has gathered, with tools disabled.

A timeout or cancellation sends an abort signal to the model request and any check in progress. The primary model receives a tool error if the model request fails, the output limit cuts the answer short, or the answer is empty.

## Local development

Run these commands from the repository root. The integration tests load the built Host and Web plugins, so rebuild before testing source changes.

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
```

To try the local build, run this command from the repository root.

```bash
dsh plugin --profile web add "$PWD"
```

Restart DSH Web, then follow [Getting started](#getting-started) to select a model and check its status.
