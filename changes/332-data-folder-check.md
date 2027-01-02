---
section: fixed
---

- **A data folder that can't be right is refused at the start.** With `--home=~/den`, or a `CODEDEN_HOME` in which nothing replaced `~` or a variable, VisualDen made a folder with that name wherever it started, and an empty app in it. It now says what is wrong and writes nothing. The same holds for an empty `--home`, for a whole drive, and for your home folder or any folder above it, where its files would lie among yours.
