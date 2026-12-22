# Kiln 2.0

In progress, and not published to npm. [Today's Kiln](../kiln) is the one to use.

```bash
npm install
npm run build -w @lchase/kiln-2
npm start -w @lchase/kiln-2
```

This serves http://127.0.0.1:4200. Pass `-- --port <number>` to use another port.

It can run next to today's Kiln. The two share no code and no data:

|                 | Today's Kiln                | Kiln 2.0                      |
| --------------- | --------------------------- | ----------------------------- |
| Command         | `kiln`                      | `kiln2`                       |
| Home folder     | `~/.kiln` or `$KILN_HOME`   | `~/.kiln2` or `$KILN2_HOME`   |
| Port            | 4100                        | 4200                          |
| Branch prefix   | `kiln/` or the issue key    | `kiln2/`                      |

## Factory folders

A factory folder says which workers exist and which stages a task goes through. It follows
[Open Factory Spec 0.2.0](src/factory/spec/README.md). There are two to start from: [simple](examples/simple) and
[delivery](examples/delivery), which has groups, loops and routes that Kiln can read but not run yet.

```bash
npm run build -w @lchase/kiln-2
node packages/kiln-2/dist/cli.js check packages/kiln-2/examples/delivery
```

`check` lists the workers, stages and paths. It also names anything Kiln can't run yet, and reports each mistake with
its file and line.

Kiln adds these keys under `x-kiln`, so the file still passes the spec's own schema:

| Key         | Where              | What it does                                                                                      |
| ----------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| `if`        | A route in a list  | A fixed rule, such as `tests.failed > 0`. Kiln decides it, before any route the foreman decides   |
| `maxVisits` | A route in a list  | How often the route may be taken. After that the task stops as stuck                              |
| `otherwise` | The last route     | Taken when no other route applies                                                                 |
| `parallel`  | A group            | Runs all of its stages at the same time                                                           |
| `artifacts` | A stage            | What it must produce, each with a JSON Schema file                                                |

A rule compares one required field with a number, `true`, `false`, or text in quotes. On a stage it can read that
stage's outputs, and on a group the outputs of the stages inside it. For an approval it reads `<approval>.answer`, which
is `approve` or `revise`. On a group's `start` it reads `entry.reason`: `new`, `changes_requested` or `main_moved`.
