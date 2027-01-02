---
section: fixed
---

- **On Windows, a check with a line break no longer passes on its first line.** Windows runs only the first line of a command that has several, so a failing second line counted as passed, and a project without GitHub could merge on it. Such a check, setup command or dev server command now fails and says why: write it on one line with `&&` between the commands, or put it in a script file. On macOS and Linux all lines run, as before.
