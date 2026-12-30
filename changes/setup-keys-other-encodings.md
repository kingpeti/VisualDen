---
section: security
---

- **The guided setup finds keys in files of other encodings.** Before it commits or pushes, it looks for private keys and access tokens in your files, their history and the commit messages. A letter saved in an older encoding, such as Latin-1, could hide a key on the same line, mostly on macOS. Now it doesn't.
