---
section: fixed
---

- **A locked settings or spending file no longer counts as empty.** When a virus scan or a backup holds a file for a moment, VisualDen reads it again instead of starting from defaults. If it stays locked, VisualDen names the file, writes nothing over it and starts no paid sandbox until it can read the spending ledger again. A damaged spending ledger is kept the same way, instead of starting the month's spending from zero or stopping the server.
