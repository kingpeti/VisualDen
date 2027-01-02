---
section: fixed
---

- **On macOS and Linux a provider's program that ignores being stopped no longer keeps running.** When VisualDen gives up on a Codex, Cursor, Antigravity or OpenCode process, a sign-in or version check, or an npm installation, it asks it to end and after two seconds ends it by force, with everything it started. Before, one that ignored the request kept running, and so could what it had started.
