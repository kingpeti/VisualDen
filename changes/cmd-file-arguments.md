---
section: fixed
---

- **Tools on Windows start from folders with unusual names.** A tool that starts through a `.cmd` file, such as Cursor, didn't start when a folder in its path had a `%`, `^`, `,`, `=` or `;` in its name, and npm could install into another folder than the one it was given. Now the file gets its path and its arguments unchanged. What can't be passed safely, such as a quotation mark, is refused with the reason.
