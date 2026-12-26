---
section: fixed
---

- **Switching a project to Gitea checks the right branch.** Before the switch, CodeDen checks that the server has everything that was merged on your computer. In some clones it compared the branch you had checked out instead of the server's default one, and could miss commits that were never pushed. It now asks the server, and says so when it can't be reached.
