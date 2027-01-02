---
section: fixed
---

- **A Codex that doesn't answer no longer locks its session.** The session now fails after 45 seconds and says that Codex did not answer, and your next message starts it again. Before, it failed after a minute with "Runner command session.start timed out", each message after that was refused with "is already running", and the Codex process stayed until the runner ended.
