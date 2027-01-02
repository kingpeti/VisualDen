---
section: fixed
---

- **A Codex that doesn't answer no longer locks its session.** When Codex doesn't answer at all as a session starts, the session now fails after 45 seconds and says so, and your next message starts it again. Before, it failed after a minute with "Runner command session.start timed out", each message after that was refused with "is already running", and the Codex process stayed until the runner ended.
