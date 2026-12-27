# Factory folders

A factory folder says which workers exist and which stages a task goes through. It follows
[Open Factory Spec 0.2.0](src/factory/spec/README.md). There are two to start from: [simple](examples/simple) and
[delivery](examples/delivery), which has groups, loops and stages that run at the same time. Kiln can't run delivery
yet, because it also has a route that the foreman decides.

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
| `parallel`  | A group            | Runs all of its stages at the same time. See below                                                |
| `artifacts` | A stage            | What it must produce, each with a JSON Schema file                                                |
| `skill`     | A stage            | The skill that starts it. See below                                                               |
| `skills`    | A stage            | The other skills that its agents can use. Without it, all that its worker has                     |
| `files`     | A stage            | Which files it hands over, such as screenshots, in words for its agent. Without it, none          |
| `ticket`    | A stage            | Makes it check the ticket before work starts. See below                                           |
| `checks`    | A stage            | Claims in its answer that Kiln looks into itself. See below                                       |
| `maxQuestions` | A stage         | How many questions its agents may ask you in one task. 3 without it, and 0 for none               |

A rule compares one required field with a number, `true`, `false`, or text in quotes. On a stage it can read that
stage's outputs, and on a group the outputs of the stages inside it. For an approval it reads `<approval>.answer`: `approve`,
or `revise` for Send back. On a group's `start` it reads `entry.reason`: `new`, `changes_requested` or `main_moved`.

## What a stage produces

A stage can define several outputs. An agent has to give all of them, each is checked against its own schema, and the
agent is told which one is wrong. In the delivery example, `build` also reports how it read the ticket and which gaps it
filled itself.

With `files`, a stage can also hand over files that aren't part of the change. The agent puts them in `.kiln-files/`, and
Kiln moves them out of its reach and removes secrets from text. Pictures are shown on the task page, and everything else
opens as text or is downloaded. A stage may hand over 100 files, each up to 10 MB, and 50 MB together. With more than
that, it fails. Later stages can't open them yet.

## Stages at the same time

A group with `parallel: true` starts all of its stages together, whatever their `to` says, and goes on when each has
ended. That suits several reviews of one change.

- Each stage gets its own copy of the task's files. It can run commands there, but nothing it changes is kept, only its
  answer and the files it hands over. A `changed` check is therefore a mistake here.
- The copy has what is committed. Installed packages and other ignored files aren't in it.
- If one fails, the others finish first. A retry runs only the ones that failed.
- `tasksAtOnce` counts tasks, so one task can have several agents at work.
- A parallel group can't have a group inside it yet.

## Skills

A skill is a folder with a `SKILL.md`, as Claude Code uses them. Kiln finds skills in three places:

- `skills/<name>/` is for every worker.
- `workers/<worker>/skills/<name>/` is for one worker, and is used instead of a shared one with the same name.
- `imports/<any name>.yaml` takes them from a repository on GitHub, for every worker:

```yaml
source: owner/repo@0123456789abcdef0123456789abcdef01234567
path: skills # Where to look. Without it, the whole repository
skills:
  include: [implement, engineering/tdd, "review-*"] # Names, paths or patterns
  exclude: [review-old]
```

A stage names the skill that starts it and the others that it may use:

```yaml
x-kiln:
  skill: implement
  skills: [tdd]
```

- The stage starts with its `skill` as if you had typed `/implement`, so it can also be one that only a person may start.
- Its agents see no other skills, not even those in the repository that they work on. `skills: []` means none.
- The source needs a full commit. A branch or a tag is refused, because it can change without you. To update, write
  another commit.
- Kiln fetches a commit once, with your own git login. A skill that it can't find is a mistake, like any other in the
  factory.
- A task keeps the skills that it started with, and no longer needs the other repository.
- An agent with skills can start others, as many skills do to keep their work apart or to be faster. At most 8 run at a
  time, in the same sandbox, and they can't start more. The stage waits for them, and its cost includes theirs.
- Kiln's rules come first. A skill can't commit or push, even if it says so.

## Checking the ticket

With `ticket`, a stage reads the ticket and says whether work can start:

```yaml
check_ticket:
  worker: planner
  prompt: { file: stages/check-ticket.md }
  x-kiln:
    artifacts: { ticket: { schema: schemas/ticket.json } }
    ticket: { criteria: ticket.criteria.text, missing: ticket.missing }
  to: build
```

- `criteria` names the field with the acceptance criteria. Kiln checks that each one is quoted from the ticket.
- `missing` names the field that lists what the ticket lacks. When it is empty and there are criteria, work starts at once.
- Otherwise the task waits in the Inbox with that list. Once you change the ticket where it came from, Kiln checks it
  again within about a minute. You can also send it on as it is, with a note that every later agent reads.
- Such a stage asks no questions, unless `maxQuestions` says so.

## What Kiln checks itself

An answer can have the right shape and still be wrong. Under `checks`, a stage lists the claims that Kiln looks into:

| Check | What must be true |
| ----- | ----------------- |
| `{ every: ticket.criteria.id, in: plan.steps.criterion }` | The second field has every value of the first, which another stage gave, and nothing else |
| `{ changed: change.files }` | This stage changed each of these files. An empty list means that it changed none |
| `{ exists: review.findings.file, line: review.findings.line }` | Each file exists, and has that line. `line` can be left out |
| `{ handedOver: proof.entries.files }` | Each file is among those the stage handed over |

A field is written as `<output>.<field>`, and goes through lists by itself. The agent is told about the checks before it
starts. A false claim goes back to the same stage with the reason, and its files stay as they are. After two corrections
the stage fails. A correction doesn't count as a round.

## Going back

- A stage can send the work back with a route to an earlier stage. The next agent there is told why: the route's `when`,
  the newest output of every stage, or your note.
- Every loop needs a route with `maxVisits`. The count starts from zero each time the task enters the group again.
- When no route applies, the task stops as stuck.
- The task also stops when the same problem comes back right after it was worked on, even if rounds are left. Kiln compares
  the whole output that the rule reads, without times and other details that change on every run. An output with only a
  number, or a verdict, says too little to compare.
- For a task that is stuck at `maxVisits`, you can allow more rounds. That raises the limit for this visit to the group by
  the number you give, and the task stops there again.
- Doing a failed stage again doesn't count as a round.
- Send back on an approval follows the route with a rule on that approval's answer. Without one, the same stage, or the
  whole group, does its work again. You decide each time, so that has no limit.
- A rule on an output that wasn't made this time doesn't apply.
