# ClockUp release notes

## [v1.3.3](https://github.com/Seggar-zackaria/clockup/tree/v1.3.3)

You can now start a timer directly from a task row, track individual subtasks and browse lists shared with you. Open `/clickup` to try the new task pane.

### What’s new since 0.3.3

- **Up next** brings your running, selected, recent and assigned tasks into one list. Click a task name to remember it for this folder, or press **Start** beside an open task to begin timing immediately.
- **Subtasks** expand under their parent. Press **▸** to see progress and start a subtask timer. **Add a subtask** creates one in the parent’s list and assigns it to you without starting a timer.
- **Search and create** share one field. Type a title and press Enter to filter loaded tasks, or paste a ClickUp link or task ID to select it. To create a task, check the destination list and press **Create + start**.
- **List browsing** now includes spaces, folders and lists shared with you. In **Settings**, choose a destination for new tasks. ClockUp loads each branch as you open it and caches the results for ten minutes.

### Where controls moved

Open **Mentions** to check recent comments. Open **Settings** to change the destination list, configure auto-start or mute reminders for the session. **Refresh** now also updates the expanded task’s subtasks.

### Compatibility

Tested on Claude Code **2.1.358** with all 23 mock tests passing. Claude Code 2.1.317 lacks the `tool.run` event required by this plugin.

[Installation and setup](README.md#install) · [Compare the changes](https://github.com/Seggar-zackaria/clockup/compare/d86520a...v1.3.3)
