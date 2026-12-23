# Kiln 2.0

In progress, and not published to npm. [Today's Kiln](../kiln) is the one to use.

```bash
npm install
npm run build -w @lchase/kiln-2
npm start -w @lchase/kiln-2
```

This serves http://127.0.0.1:4200. Pass `-- --port <number>` to use another port.

A [factory folder](FACTORY.md) says which workers exist and which stages a task goes through.

## Running a task

> [!WARNING]
> Agents run directly on your machine for now, with your permissions and no sandbox. Use a throwaway repository.

1. Copy [`examples/simple`](examples/simple) somewhere and put your repository in its `factory.yaml`.
2. Create `~/.kiln2/config.json`, then start Kiln:

   ```json
   {
     "factory": "/path/to/factory",
     "repos": { "your-name/your-repo": "/path/to/your-repo" },
     "tasksAtOnce": 3
   }
   ```

   Leave a repository out of `repos` to fetch it from GitHub. Kiln works in its own copy, never in your checkout. Set
   `"adapter": "mock"` to replay prepared answers from `test/fixtures/<stage>/work.json` in the repository, at no cost.

3. Add a task and look at it. The screens for this come later:

   ```bash
   curl localhost:4200/api/tasks -H 'content-type: application/json' \
     -d '{"repo": "your-name/your-repo", "title": "Add a greeting", "text": "Create hello.txt that says hello."}'
   curl localhost:4200/api/tasks/1
   curl -X POST localhost:4200/api/tasks/1/cancel -H 'content-type: application/json'
   ```

4. The task stops at its approval, and nothing runs while it waits. Its history has an `approval.opened` entry with the
   question, and `about` names the visit whose output to judge. Answer with its `visit`:

   ```bash
   curl localhost:4200/api/tasks/1/answer -H 'content-type: application/json' \
     -d '{"approval": "plan#1/plan_ok", "answer": "approve", "note": "Keep it short."}'
   ```

   The next stage starts at once, or as soon as a place is free when `tasksAtOnce` tasks are already running, and it is
   given your note. `reject` ends the task and needs a note that says why. Only the first answer counts, and it is saved
   with your user name on this computer.

Each task gets a folder, `~/.kiln2/tasks/<id>`, with its git worktree and its runs.

## Next to today's Kiln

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
