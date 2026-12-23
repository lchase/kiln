# Kiln 2.0

In progress, and not published to npm. [Today's Kiln](../kiln) is the one to use.

```bash
npm install
npm run build -w @lchase/kiln-2
npm start -w @lchase/kiln-2
```

This serves http://127.0.0.1:4200. Pass `-- --port <number>` to use another port.

A [factory folder](FACTORY.md) says which workers exist and which stages a task goes through.

It can run next to today's Kiln. The two share no code and no data:

|                 | Today's Kiln                | Kiln 2.0                      |
| --------------- | --------------------------- | ----------------------------- |
| Command         | `kiln`                      | `kiln2`                       |
| Home folder     | `~/.kiln` or `$KILN_HOME`   | `~/.kiln2` or `$KILN2_HOME`   |
| Port            | 4100                        | 4200                          |
| Branch prefix   | `kiln/` or the issue key    | `kiln2/`                      |

Node.js >= 22.13, for its built-in SQLite. Node 22 prints a warning that SQLite is experimental.

## Themes

The page uses shadcn/ui and Tailwind. Each file in `ui/themes/` is one theme and shows up in the theme picker under its
file name. To add one, copy a file, rename its `[data-theme='…']`, and change the values. Tests check that it sets every
value and that text is readable on it. Components use the named values, such as `bg-card`, and never a fixed color.
