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

The advisor is off by default. Open **Advisor** next to the chat input and choose a source for this session. To set a default for all sessions, choose the source in the plugin settings, turn on **Enable advisor by default** and click **Save changes**.

| Source | What to set up on the DSH host |
| --- | --- |
| DSH | Select a provider and model from the DSH catalog. |
| Codex | Install the official `codex` CLI and sign in as the user running DSH Web. Check with `codex login status`. |
| Antigravity | Install the official `agy` CLI and sign in as the user running DSH Web. Check with `agy login --status`. |

DSH Web must be able to start the selected CLI from its `PATH`. The CLI uses its own account, configuration and quota. Leave **Model ID** blank and **Reasoning effort** at **CLI default** to use its defaults. To change either value in the chat input menu, click **Apply to session**.

Run `/advisor status` to see the active selection. This checks settings only. To try a consultation, ask the primary model to consult the advisor about a specific file. Expand **Advisor** to see the source, question, answer and elapsed time. If a CLI rejects a reasoning level, try `/advisor effort default`.

## Session commands

The chat input control and these commands save overrides in the current session. Each source remembers its own model and reasoning effort. Switching sources affects subsequent calls.

| Command | Effect |
| --- | --- |
| `/advisor` or `/advisor status` | Show the selection and whether the session has overrides. |
| `/advisor on`, `/advisor off` | Toggle the advisor and keep the selection. |
| `/advisor dsh`, `/advisor codex`, `/advisor agy` | Switch to a source and enable it. DSH needs a selected model. |
| `/advisor <provider>/<model> [effort]` | Select a DSH model and enable it. Omit effort to keep the DSH level if supported. |
| `/advisor codex <model> [effort]`, `/advisor agy <model> [effort]` | Select and enable a CLI. Use `default` for its default model. Omitting effort uses the CLI default. |
| `/advisor effort <level>`, `/advisor effort default` | Set or clear the active source’s reasoning effort. |
| `/advisor reset` | Clear all session overrides and restore global defaults. |

For example, `/advisor codex default high` requests high effort with the default Codex model. Use `/advisor agy default` for Antigravity’s defaults, then `/advisor codex` to return to the previous Codex selection.

## How a consultation works

The primary model calls `advisor({ question, context?, files? })`. The plugin sends one brief to the source you selected. On success the primary model receives only the advice text. A failed call returns a tool error without retrying through another source.

![One brief goes to the selected DSH model, Codex or Antigravity. Only the answer returns to the primary model.](./docs/images/consultation.svg)

## Data and permissions

The brief includes the first nonempty user text message of the current turn, the question, optional context and suggested file paths. File paths are hints. The plugin does not attach the files. The selected advisor may read workspace data during its investigation.

- **DSH** uses the existing advisor system prompt and whichever of `read`, `grep` and `glob` DSH offers in the current step. Checks requiring interactive approval are denied. Each result includes up to 16,000 characters of text with a truncation notice if needed. The check history links to successfully read files. Include relevant Git diffs or logs in the context for reviews.
- **Codex** runs [`codex exec`](https://developers.openai.com/codex/noninteractive/) with `--sandbox read-only`, `approval_policy="never"` and `--ephemeral`. It reads the brief from standard input.
- **Antigravity** runs [`agy -p`](https://antigravity.google/docs/cli/headless/) in [plan mode](https://antigravity.google/docs/cli/modes/). The plugin sets [per-session permissions](https://antigravity.google/docs/permissions/?tab=cli) to deny `write_file(*)`, `command(*)` and `mcp(*)`. The brief is a command-line argument, subject to OS length limits and visible to users who can inspect process arguments.

CLI calls start in the session’s working directory, or the DSH process directory if none is set. The official client handles access and investigation. DSH check policies and traces apply only to DSH models. On a nonzero exit the Web entry shows the exit status and, when available, the last diagnostic line from stderr (up to 1,024 characters).

## Consultation limits

| Plugin setting | Default | Range |
| --- | --- | --- |
| Timeout (`timeoutMs`), all sources | 10 minutes (600 seconds) | 5–1800 seconds in the UI, stored in milliseconds |
| Max check rounds (`maxSteps`), DSH only | 5 rounds | 1–12 rounds |

A DSH round can include multiple checks. At the limit the model gets one final chance to answer with tools disabled. A timeout or cancellation aborts the DSH request and pending check or stops the CLI process. An empty answer or a DSH answer cut short by the output limit fails the consultation.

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
