<p align="center">
  <img src="assets/clockup.svg" width="112" height="112" alt="ClockUp logo">
</p>
<h1 align="center">ClockUp</h1>
<p align="center"><strong>Track ClickUp time without leaving Claude Code.</strong></p>
<p align="center">Resume a task across sessions · Start a new timer · Log work you forgot to time</p>

ClockUp puts a timer above the Claude Code composer. Open **ClickUp** or type `/clickup` to pick a task. When you come back to the same project folder, **Resume** is one click away. If you already have a timer running, ClockUp shows it without starting another.

[What’s new in v1.3.3](RELEASE_NOTES.md) · Subtask timers, one-click starts and shared lists

## Install

**Version 1.3.3** was tested with Claude Code **2.1.358**. Use that build or a newer version with [mod support](https://code.claude.com/docs/en/plugins/mods/overview). Check with `claude --version`. Older builds such as 2.1.317 reject the `tool.run` event and cannot load this release.

Run both commands in your terminal.

```sh
claude plugin marketplace add Seggar-zackaria/clockup
claude plugin install clickup-timer@zakaria-mods
```

**ClockUp** is the project name. The installed plugin appears as **clickup-timer** in the **zakaria-mods** marketplace.

### Connect your account

1. In ClickUp, open **Settings → Apps → API Token** and copy your [personal API token](https://developer.clickup.com/docs/authentication).
2. In a fresh Claude Code session, open `/plugin` → **Installed** → **clickup-timer** → **Configure options**.
3. Paste the token **only in the masked field** and save. Keep it out of chat, shell commands and repository files.
4. Start a new Code session and type `/clickup`. Choose a workspace if prompted.

## Track your first task

| What you want to do | In ClockUp |
| --- | --- |
| Time an existing task | Press **Start** beside a task in **Up next**, or paste a ClickUp URL or ID into search, press Enter and choose **Start**. |
| Track a subtask | Clear the search and press **▸** beside a parent task. Start a subtask directly or use **Add a subtask** to create one without starting a timer. |
| Create a task and start immediately | Choose a list in **Settings**. Browse spaces, folders or shared lists. Return to **Tasks**, enter a title in search, press Enter, check the destination and choose **Create + start**. |
| Continue tomorrow | Click a task name in **Up next** to remember it for this folder. Use **Resume** above the composer next time. |
| Switch tasks | Stop the current timer explicitly, then start the selected task. Selecting a task alone records no time. |
| Work without tracking | Choose **Settings → Mute this session** to quiet the idle reminder and skip auto-start. |

**Closing Claude leaves the timer running.** Use **Stop** when you finish. **Refresh** checks ClickUp for changes made elsewhere. Claude controls where the pane docks and can show it inline on narrow screens.

### If you often forget to start

Auto-start is off by default. Select a task and choose **Settings → Enable for this task and folder**. On the first eligible typed prompt in a new session there, ClockUp checks that the task is open and the timer is idle. It never infers a task from your prompt. Stopping that task in ClockUp or choosing another task turns off the rule for that folder.

## Log work after the fact

In a configured interactive session, try asking Claude

> I worked on the invoice export yesterday from 9 to 11:30 AM. Create a task called “Fix invoice export” in the Support list and log that time.

Or give Claude an existing task link and the time range. The `log_task` tool shows a preview with the workspace, task, times and UTC offset. **Review it and choose Add to ClickUp** to write the entry. Cancel to leave ClickUp unchanged.

- For a new task, the work interval also sets its start and due dates. Use a list link or ID if the list name is ambiguous.
- Entries must end in the past and span at most 24 hours. ClockUp leaves a running timer alone and does not check for overlapping entries.
- Time-entry notes and billable flags may use your plan’s Advanced Time Tracking allowance. ClockUp sends a billable flag only when true. Otherwise ClickUp applies its default.
- If the task was created but logging failed, check your timesheet and retry with the existing task link to avoid a duplicate.

## Find tasks where you were mentioned

**Check next 4** checks up to four running, selected, recent or assigned tasks at a time. Repeat to advance. In a chosen list, use **Next 4 watched** or **Next 4 in list** to reach tasks outside your assignments. **Recheck selected** refreshes one task.

Matches require a [structured mention](https://developer.clickup.com/docs/comment-formatting) of your user ID in the [latest 25 top-level comments](https://developer.clickup.com/reference/gettaskcomments) per task. Saved matches can go stale. Task lists use the first page of up to 100 open tasks. For replies, descriptions, older comments and other notifications, use [ClickUp Inbox → Mentions](https://help.clickup.com/hc/en-us/articles/33947959867543-What-is-the-Inbox).

## Privacy and requests

ClockUp calls the ClickUp API directly. No separate MCP server, daemon or package install is required. Claude handles the token as a [sensitive plugin option](https://code.claude.com/docs/en/plugins/manifest-reference). The plugin stores task and workspace metadata, folder preferences, timer snapshots and mention results locally. It does not cache comment bodies or forward the conversation to ClickUp.

Elapsed time updates locally. Task pages are cached for five minutes and batch checks skip tasks checked in the last ten minutes. There is no periodic network polling. ClockUp checks the live timer before changes, but an external client can still change it between API calls. If a write is unconfirmed, check ClickUp before retrying.

## Verify a checkout

Run these commands from the repository root. The tests use simulated Claude surfaces, in-memory storage and mocked HTTP responses. No ClickUp token is needed.

```sh
claude plugin validate .
claude plugin test .
```
