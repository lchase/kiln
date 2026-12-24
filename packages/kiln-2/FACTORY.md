# Factory folders

A factory folder says which workers exist and which stages a task goes through. It follows
[Open Factory Spec 0.2.0](src/factory/spec/README.md). There are two to start from: [simple](examples/simple) and
[delivery](examples/delivery), which has groups and loops. Kiln can't run delivery yet, because it also has stages that
run at the same time and routes that the foreman decides.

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
| `maxVisits` | A route in a list  | How often the route may be taken. After that the task stops as stuck, and never takes another route |
| `otherwise` | The last route     | Taken when no other route applies                                                                 |
| `parallel`  | A group            | Runs all of its stages at the same time                                                           |
| `artifacts` | A stage            | What it must produce, each with a JSON Schema file                                                |
| `maxQuestions` | A stage         | How many questions its agents may ask you in one task. 3 without it, and 0 for none               |

A rule compares one required field with a number, `true`, `false`, or text in quotes. On a stage it can read that
stage's outputs, and on a group the outputs of the stages inside it. For an approval it reads `<approval>.answer`: `approve`,
or `revise` for Send back. On a group's `start` it reads `entry.reason`: `new`, `changes_requested` or `main_moved`.

## Going back

- A stage can send the work back with a route to an earlier stage. The next agent there is told why: the route's `when`,
  the newest output of every stage, or your note.
- Every loop needs a route with `maxVisits`. The count starts from zero each time the task enters the group again.
- When no route applies, the task stops as stuck.
- For a task that is stuck at `maxVisits`, you can allow more rounds. That raises the limit for this visit to the group by
  the number you give, and the task stops there again.
- Doing a failed stage again doesn't count as a round.
- Send back on an approval follows the route with a rule on that approval's answer. Without one, the same stage, or the
  whole group, does its work again. You decide each time, so that has no limit.
- A rule on an output that wasn't made this time doesn't apply.
