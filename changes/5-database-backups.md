---
section: added
---

- **VisualDen keeps copies of its database.** It makes one before an upgrade changes the database and one a day, checks each and keeps the last few. "Back up now" is in Settings, Storage & runners, and in the terminal there are `visualden backup list`, `now` and `restore <name>`. Project folders, worktrees, boxes and the settings file are not in the copies.
- **A damaged or missing database no longer means starting from nothing.** VisualDen stops before it changes anything, says how old the newest good copy is and starts from it when you agree. The old file is kept. Factories, automatic merging, automations and messages to sessions about their pull requests stay off until you turn them on again. Nothing that was running in the copy goes on by itself, except agents in containers and cloud boxes. Project managers still take a turn for what is new on GitHub.
- **An older version refuses a database that a newer one has changed,** and names the copy to go back to.
