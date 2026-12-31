# Factory folders

A factory folder says which workers exist and which stages a task goes through. It follows
[Open Factory Spec 0.2.0](src/factory/spec/README.md). There are three to start from:

- [simple](examples/simple) has a plan that you approve, and a build.
- [ticket-to-pr](examples/ticket-to-pr) is for real work. It [uses skills](#from-ticket-to-pull-request) to build, review and
  prove what a ticket asks for.
- [delivery](examples/delivery) shows groups, loops, stages that run at the same time, and a route that
  [the foreman decides](#when-the-foreman-decides).

```bash
npm run build -w @lchase/kiln-2
node packages/kiln-2/dist/cli.js check packages/kiln-2/examples/delivery
```

`check` lists the workers, stages and paths. It also names anything Kiln can't run yet, and reports each mistake with
its file and line.

## From ticket to pull request

The [ticket-to-pr](examples/ticket-to-pr) example first decides what kind of work a ticket is. Each kind goes its own way:

| Kind | When | Its way |
| ---- | ---- | ------- |
| Feature | Anything that isn't one of the other two | Build backend, Build frontend or both, Review, Proof, Pull request |
| Bug | Something doesn't do what it should | Reproduce first, then the same as a feature |
| Investigation | The ticket wants to know something, and no change | Investigate, then your approval. There is no pull request |

An agent picks the kind, and it counts when the ticket says so itself. These are the stages:

| Stage | What happens | Where it goes next |
| ----- | ------------ | ------------------ |
| Check ticket | An agent lists the acceptance criteria, each quoted from the ticket, and where to test it | To the first stage of its kind, or to your Inbox when something is missing |
| Reproduce | Makes the bug happen and leaves a test that fails because of it. It can ask you what it needs to know | To the build stages, or to Investigate when the bug can't be reproduced |
| Investigate | Answers each question in the ticket, with how sure it is and the places in the code. It tries things out as needed | You approve the report, or send it back with a question |
| Build backend | Builds all that nobody sees on a screen. Starts with the `implement` skill, and can use `tdd` and `codebase-design`. Then Kiln runs the repository's checks | To Build frontend when something there is left to do, or else to Review |
| Build frontend | Builds what people see. Starts with the `frontend-design` skill, can use `tdd`, and looks at its own work in a browser. Then Kiln runs the checks | To Review once the checks pass |
| Review | Starts with `smart-review`, which looks at the change from six sides. Its whole report is kept beside the list of findings | Back to the build stage that a P0 or P1 finding is about, at most 3 times each |
| Proof | Starts with `show-evidence`, runs the software and hands over what shows that each criterion is met | Back to the build stage where the cause is, at most 2 times each |
| Pull request | An agent writes the description, with what is still open | You approve it, send it back or reject it |

Then Kiln opens the pull request and [follows it until it is merged](README.md#until-it-is-merged). When GitHub's checks fail
there, it goes through [a round](#rounds-on-the-pull-request) of two stages: Fix, by the builder, and a review of the fix. Fix is one stage for
both sides, because one stage has to answer all comments. It can use `frontend-design` too.

Proof is left out when the review says that nobody who uses the software could notice the change. Its reason is kept, and is in
the description that you approve.

You read a report in the Inbox or on the task's page, where it stays. Kiln doesn't post it to the ticket.

The approval of a change has [its own review page](#reviewing-finished-work), with all of this in one place.

To use it, copy the folder and change `repositories` in its `factory.yaml` to
[what your repository needs](#what-each-repository-needs). Two things to know:

- `implement`, `tdd` and `codebase-design` are from [mattpocock/skills](https://github.com/mattpocock/skills), `frontend-design` is from
  [anthropics/skills](https://github.com/anthropics/skills), and `smart-review` and `show-evidence` are from
  [lchase/kiln](https://github.com/lchase/kiln). `imports/` has the commit of each.
- Screenshots need a browser in the image that agents start from. [Languages and tools](README.md#languages-and-tools) has the
  command. Agents get `playwright-core` from npm to drive it, so `registry.npmjs.org` has to be under `allow`, also when your
  project doesn't use npm. Without a browser, Proof marks those criteria as not evidenced, and the work goes on to you.

### Frontend and backend

The two build stages have their own skills, prompt and worker, so each can also have its own model.

- **Where it begins** is for [the delivery lead to decide](#when-the-foreman-decides), from the ticket, or from your note when you sent the
  work back. That is one short run of an agent. When it can't tell, the work begins at the backend.
- **A ticket with both parts** begins at the backend. That stage says in `change.frontend_left` that something is left for the frontend,
  and a rule then takes it there. The review looks at both together.
- **Work that is sent back** goes to the stage that `verdict` of the review or the proof names. When both have something to fix, it is the
  backend, which hands the rest on in the same way.
- **After the main branch moved**, the backend stage makes everything fit again, because no stage can finish while a conflict is left.
- **A bug that needs both** is fixed whole in the backend stage. Its test has to pass before the work can go on.

To use other skills, import them and name them in the stage. `skill` is the one that an agent always starts with. Those under `skills`
are there when it wants them. Choose skills that can work alone: a stage can stop to ask you something, but can't show you a page to pick from, and it reaches only the websites under
`allow`. [Impeccable](https://github.com/pbakaus/impeccable), for example, downloads a program from GitHub and has you pick a design in a browser,
so it needs more setup than `frontend-design`, which is only text.

For a project without screens, take out `build_frontend` with the routes that lead there, and use `start: { to: build_backend }`. Then also take
`frontend` out of `verdict` in `schemas/review.json` and `schemas/proof.json`, and out of the prompts.

## What is in the folder

```
factory.yaml               The repositories, the default model, and the blueprint: which stage comes after which
workers/<name>/worker.md   Who does the work. Settings between two --- lines, then the prompt
stages/                    Prompts of stages that are too long for factory.yaml
schemas/                   JSON Schema files for what stages produce
skills/                    Skills for every worker
imports/                   Skills from other repositories
automations/<name>/        An automation.md each. Work that Kiln finds by itself, and the stage where it starts
scorers/<name>/            A scorer.md each. What good work looks like, for an agent that judges finished work
```

`factory.yaml` and a `worker.md` for each worker are needed. The rest depends on your stages. `stages/` and `schemas/` are
only the names that the examples use.

A **worker** is a kind of agent, with a prompt that fits every stage it does, such as "You write code that fits the codebase
you are in". `model` in its settings wins over the one under `workerDefaults` in `factory.yaml`. Both take what Claude Code
takes, such as `opus` or a full model name. The task page shows the model that really ran.

A **stage** is one step for one worker, with a prompt for just that step. A **group** is a stage that holds other stages. A
**gate** is an approval: once its stage is done, the task waits for you.

## What an agent is told

Each stage starts a new agent that remembers nothing of earlier ones. Kiln gives it:

- The worker's prompt, the stage's prompt and what the stage has to produce.
- The ticket, and what its [automation](#each-kind-of-work-with-its-own-start) says about that kind of work.
- The newest output of every earlier stage, your notes, and your answers to questions.
- Why the work came back, when it did.
- The repository's checks, and which setup commands ran already.
- Kiln's own rules, such as to never commit or push.

Claude Code itself also reads the `CLAUDE.md` and project settings of the repository that it works on. It reads nothing from
your own `~/.claude`.

## When you change the factory

Kiln reads the folder again whenever a task starts, so it needs no restart. A task keeps the version that it started with, with
all its prompts, schemas and skills. If the changed folder has a mistake, new tasks run on the last version without one, and
the New task page shows the mistake. So you can improve a stage while other tasks are running.

## Keys that Kiln adds

Kiln adds these keys under `x-kiln`, so the file still passes the spec's own schema:

| Key         | Where              | What it does                                                                                      |
| ----------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| `round`     | The top of the file | The stages for more work on the open pull request. [See below](#rounds-on-the-pull-request)      |
| `maxRounds` | The top of the file | How many rounds one pull request gets before it comes to you. 4 without it                       |
| `comments`  | The top of the file | Whose comments on the pull request [Kiln answers](#answering-comments), and where a round leaves the answers |
| `if`        | A route in a list  | A fixed rule, such as `tests.failed > 0`. Kiln decides it, before any route the foreman decides   |
| `maxVisits` | A route in a list  | How often the route may be taken. After that the task stops as stuck, and never takes another route |
| `otherwise` | The last route     | Taken when no other route applies, and when [the foreman can't tell](#when-the-foreman-decides)   |
| `pullRequest` | A route to `end` | `false` ends the task there without a pull request. [See below](#more-than-one-way-through)        |
| `outcome`   | A route to `end`   | Beside `pullRequest: false`: what the task ended with, in at most 40 characters                   |
| `parallel`  | A group            | Runs all of its stages at the same time. See below                                                |
| `artifacts` | A stage            | What it must produce, each with a JSON Schema file                                                |
| `skill`     | A stage            | The skill that starts it. See below                                                               |
| `skills`    | A stage            | The other skills that its agents can use. Without it, all that its worker has                     |
| `files`     | A stage            | Which files it hands over, such as screenshots, in words for its agent. Without it, none          |
| `ticket`    | A stage            | Makes it check the ticket before work starts. See below                                           |
| `verdict`   | A stage            | The output with its verdict on a dependency update. [See below](#testing-dependency-updates)      |
| `vulnerability` | A stage        | The output that says whether a reported vulnerability affects the repository. [See below](#vulnerability-reports) |
| `publishes` | A stage            | The output with the `title` and `text` of the pull request, which then shows nothing else that agents wrote. [See below](#what-everyone-can-read) |
| `perIssue`  | A stage            | The output that says for each issue of the task whether it is worth a change. [See below](#sonar-issues) |
| `keepsBehavior` | A stage        | `true` runs the checks before its change too, and refuses changes to tests. [See below](#sonar-issues) |
| `suggests`  | A stage            | The output with a list for you to tick. Each ticked item becomes a task. [See below](#upkeep-jobs) |
| `repeatChecks` | A stage         | Beside `suggests`: how often Kiln runs the checks on the same code first, from 2 to 50. [See below](#upkeep-jobs) |
| `runChecks` | A stage            | `false` leaves out [the repository's checks](#what-each-repository-needs) after this stage        |
| `checks`    | A stage            | Claims in its answer that Kiln looks into itself. See below                                       |
| `maxQuestions` | A stage         | How many questions its agents may ask you in one task. 3 without it, and 0 for none. Each new [review](#reviewing-somebody-elses-pull-request) of the same pull request starts at 0 again |
| `review`    | An approval        | Makes it an approval of finished work, with a page to review it on. [See below](#reviewing-finished-work) |
| `post`      | An approval        | Makes it an approval of comments on somebody else's pull request, which Kiln then posts. [See below](#posting-the-review) |
| `newTasksPerDay` | An `automation.md` | How many tasks this kind of work may add in 24 hours. 10 without it                         |
| `trustedBots` | An `automation.md`   | The bots whose issues it takes in too. [See below](#issues-that-tools-write)                     |
| `sameRule`  | An `automation.md` | Puts up to this many issues of one Sonar rule in one task. [See below](#sonar-issues)              |
| `timeZone`  | An `automation.md` | The time zone of a schedule's times. [See below](#work-at-set-times)                                |

A rule compares one required field with a number, `true`, `false`, or text in quotes. On a stage it can read that
stage's outputs, and on a group the outputs of the stages inside it. For an approval it reads `<approval>.answer`: `approve`,
or `revise` for Send back. It can also read `newTests.result`, which Kiln
[finds out itself](#when-new-tests-show-nothing). On a group's `start` it reads `entry.reason`: `new`, `changes_requested` or `main_moved`.
On the `start` of a round that is `checks_failed`.

## What each repository needs

An entry in `repositories` can say how to work on that repository:

```yaml
repositories:
  - owner: your-name
    name: your-app
    x-kiln:
      checkpoint: with-node
      allow: [registry.npmjs.org]
      setup: [npm ci, npm run build]
      checks: [npm run typecheck, npm test]
```

| Key | What it does |
| --- | ------------ |
| `checkpoint` | The shuru checkpoint that its agents start from, [with its languages and tools](README.md#languages-and-tools). Used instead of the one in `config.json` |
| `allow` | The websites that its agents and commands may reach, together with those in `config.json`. Put a website there only when every repository needs it |
| `setup` | Commands that prepare a fresh copy of the files, such as `npm ci` |
| `checks` | Commands that show whether the work is right. Every agent is told to have them pass, and then Kiln finds out itself |

Kiln runs the `setup` commands itself, in the sandbox and without your Claude token, before the first agent works on a copy of
the files. If one fails, the stage fails with its output, and no agent starts. Choose commands that change no file that git
tracks, or the change becomes part of the work. `npm ci` is one, `npm install` isn't.

After each stage that changed files, Kiln makes a fresh copy of the commit, runs `setup` and then every check in the sandbox,
and goes by their exit codes. When one fails, the same stage does its work again and gets the output. After three times in a
row, or when the checks fail in exactly the same way twice, the task stops as stuck. A command that takes more than 20 minutes
is stopped and counts as failed. The approval and the pull request show how each check went. Without `checks`, they say that
the change is unchecked.

A stage that writes the tests first leaves the checks failing. Give it `x-kiln: { runChecks: false }`.

### When the change touches the tests

Checks can also pass because a test is gone. So after each stage that changed files, Kiln compares the whole task with the
commit it started from. The approval and the pull request then name:

- Tests and expectations that were removed or changed, with their old line. One that only moved isn't named.
- Tests that are skipped now, such as with `it.skip`, `@Disabled` or `@pytest.mark.skip`. `it.only` counts too, because it
  skips the others.
- Changed files that decide what is checked: CI files, the settings of test tools, linters and type checkers, the `scripts`
  of a `package.json`, and scripts that your `setup` and `checks` name.

This works without `checks` too. Kiln reads only the text, in the common ways to write tests in JavaScript, Python, Go,
Java, C#, Ruby, Rust and others. It can miss a test that is written differently, and what it names can be fair, so nothing is
sent back for it. It is there to show you where to look.

### When new tests show nothing

A new test that also passes without the change doesn't show that the change works. So once all checks pass, Kiln makes another
fresh copy with the code put back as it was before the task, and the task's tests left in. It runs `setup` and the checks there
once more, up to the last one that runs tests, with [only the new and changed test files](#which-tests-run-on-the-old-code) where
it can. At least one of those must fail. The approval and the pull request say how it went:

| `newTests.result` | What it means |
| ----------------- | ------------- |
| `proven` | The tests fail without the change and pass with it |
| `unproven` | They pass either way, so they don't show that the change works |
| `none` | The task changed code, and added no line to a test |
| `only_tests` | The task changed tests and no code, so there is nothing to try them without |
| `unknown` | Kiln couldn't find out, for example because no check runs tests, or `setup` fails on the old code |

By itself, none of these sends work back. A route can, on the stage that changed the code or on one after it:

```yaml
to:
  - stage: build
    when: The new tests also pass without the change. Add one that fails without it.
    x-kiln: { if: newTests.result == 'unproven', maxVisits: 2 }
  - stage: review
    when: Anything else.
    x-kiln: { otherwise: true }
```

- Kiln takes a check for one that runs tests when its command says so, such as `npm test`, `pytest` or `npx vitest`.
- Test files, the settings of test tools and package files such as `package.json` stay as the task left them. Text files such
  as a README don't count as code.
- Any failure counts, also when the old code lacks something that the test imports. Open the output to see why it failed.
- Tests that are in the same file as the code, as in Rust, can't be tried this way.

#### Which tests run on the old code

Running every test again can take minutes, to learn something about a few files. So Kiln adds the names of the new and changed
test files to the command, such as `npm test -w app -- test/export.test.ts`. There is nothing to set up. Kiln works it out from
the check and the scripts in `package.json`:

- It knows Vitest, Jest and Playwright, called directly or by a script of npm, yarn or pnpm. The runner has to be the last command
  of the script, as in `npm run build && vitest run`.
- The same command first has to pass with the change. This takes a few seconds, and shows that Kiln named the files correctly.
- A check that Kiln doesn't fully understand runs whole. This goes for other runners, for scripts with `;` or `|`, and for a
  command that already picks some of the tests or has `--coverage`. It then takes about as long as the check itself, once more.
- When the few tests pass on the old code, and the task also changed a test helper, a snapshot, a package or a test setting, the
  checks run whole after all. A test that the task didn't touch can fail because of such a file, and that counts too.

All of it is optional. It is in the factory, not in the repository, so an agent can't give itself more websites or change its
own checks. A task keeps the settings it started with. `kiln2 check` shows them, and `kiln2 setup` looks for every checkpoint.

## What a stage produces

A stage can define several outputs. An agent has to give all of them, each is checked against its own schema, and the
agent is told which one is wrong. In the delivery example, `build` also reports how it read the ticket and which gaps it
filled itself.

With `files`, a stage can also hand over files that aren't part of the change. The agent puts them in `.kiln-files/` at
the top of its worktree, and Kiln moves them out of its reach and removes secrets from text. Pictures are shown on the
task page, and everything else opens as text or is downloaded. A stage may hand over 100 files, each up to 10 MB, and 50
MB together. With more than that, it fails. Later stages can't open them yet.

A `.kiln-files/` further down, such as `packages/app/.kiln-files/`, is a mistake. With a `handedOver` check, Kiln tells the
agent where its files are and has it move them. What is still there when the stage is done is deleted. It is never
committed, and doesn't count as a change.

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

A skill is a folder with a `SKILL.md`, as Claude Code uses them. In short: skills live in your factory, a task keeps a copy
of them from when it starts, and each stage's agents see only the ones meant for that stage.

### Where skills live

| Place                             | Who has it                                                   |
| --------------------------------- | ------------------------------------------------------------ |
| `skills/<name>/`                  | Every worker                                                 |
| `workers/<worker>/skills/<name>/` | Only that worker, instead of a shared one with the same name |
| `imports/<any name>.yaml`         | Every worker. It takes skills from a repository on GitHub    |

An import looks like this:

```yaml
source: owner/repo@0123456789abcdef0123456789abcdef01234567
path: skills # Where to look. Without it, the whole repository
skills:
  include: [implement, engineering/tdd, "review-*"] # Names, paths or patterns
  exclude: [review-old]
```

The source needs a full commit. A branch or a tag is refused, because it can change without you. To update, write another
commit. Kiln fetches each commit once, with your own git login.

### When they are copied

When a task starts, Kiln keeps a copy of the whole factory for it, with all its skills and the imported ones. The task uses
that copy to its end. So a changed skill or import counts for tasks that start later, and a task that has started no longer
needs the other repository.

### What a stage's agents see

A stage names the skill that starts it and the others that it may use:

```yaml
x-kiln:
  skill: implement
  skills: [tdd]
```

| In the stage                           | What its agents can use                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `skill: implement` and `skills: [tdd]` | They start with `implement`, and can use `tdd`                                             |
| `skill: implement` and `skills: []`    | They start with `implement`, and can use no other                                          |
| Only `skill: implement`                | They start with `implement`, and can use **every** other skill of the worker               |
| Neither                                | **Every** skill of the worker                                                              |
| Only `skills: []`                      | None                                                                                       |

"Every skill of the worker" includes the shared and the imported ones.

- They never see any other skill: not those in the repository that they work on, and not your own in `~/.claude`.
- The stage starts with its `skill` as if you had typed `/implement`, so it can also be one that only a person may start.
- Two skills with the same name in `skills/` and `imports/` are a mistake, because Kiln can't know which one you mean.
- `check` shows each stage's skills. A skill that Kiln can't find is a mistake, like any other in the factory.
- Kiln's rules come first. A skill can't commit or push, even if it says so.

### Skills that start agents

Many skills start agents of their own, to keep work apart or to be faster. An agent in a stage with any skill can do that.
At most 8 run at a time, in the same sandbox, and they can't start more. The stage waits for them, and its cost includes
theirs.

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
- If it is the first stage, you can also have it read the tickets of a plan
  [before you approve the plan](README.md#checking-the-tickets-first).

## What Kiln checks itself

An answer can have the right shape and still be wrong. Under `checks`, a stage lists the claims that Kiln looks into:

| Check | What must be true |
| ----- | ----------------- |
| `{ every: ticket.criteria.id, in: plan.steps.criterion }` | The second field has every value of the first, which another stage gave, and nothing else |
| `{ changed: change.files }` | This stage changed each of these files. An empty list means that it changed none |
| `{ exists: review.findings.file, line: review.findings.line }` | Each file exists, and has that line. `line` can be left out |
| `{ installed: repair.updates.name, versions: repair.updates.installed }` | [The lock files](#vulnerability-reports) have each package in exactly these versions |
| `{ handedOver: proof.entries.files }` | Each file is among those the stage handed over |

A field is written as `<output>.<field>`, and goes through lists by itself. The agent is told about the checks before it
starts. A false claim goes back to the same stage with the reason, and its files stay as they are. After two corrections
the stage fails. A correction doesn't count as a round.

## Reviewing finished work

An approval of finished work can say where the stages left what you judge it by:

```yaml
gates:
  ship:
    prompt: Should this become a pull request?
    outputs: Approve, or say what to change.
    x-kiln:
      review:
        criteria: ticket.criteria
        proof: proof.entries
        noProof: review.users_notice_why
        findings: [review.findings]
        reading: reading
```

Each one can be left out, but `proof` needs `criteria`, and `noProof` needs `proof`:

| In `review` | What it names |
| ----------- | ------------- |
| `criteria` | The list of acceptance criteria, each with `id` and `text` |
| `proof` | The list of what shows that they are met, each with `criterion` (the id) and `shows`. It can have `files`, `how` it was shown (such as `test` or `browser`), a `caveat` to check before merging, and `status`: `proven`, `failed` or anything else for not proven. Without `status`, it counts as proven |
| `noProof` | A field that says why there is no proof, for when your workflow leaves the proof out |
| `findings` | The lists of what reviews found, each with `file` and `problem`. They can have `line`, `severity`, `lens` and `fix` |
| `reading` | The output that says how the ticket was read, and what the agent filled in itself |

The task's page then opens on a **Review** tab, which has a tab for each part:

- **Result**: one sentence on how many criteria are proven and how many things need checking before merging, a list of those things, then a row for each criterion that opens to its proof. Rows that aren't proven start open. Then what the last stage wrote, and how the ticket was read.
- **Findings**: what the reviews found. Tick the ones you want fixed, and Send back puts them in your note.
- **Checks**: how the work was checked, and whether the change touches its own tests.
- **Changes**: every changed file. Findings are also shown beside the line they are about.

A number or a warning sign on a tab is colored when something in it needs a look.

- **Approving needs a reason** when a criterion isn't proven, also from a script. When a stage gave the reason in `noProof`,
  that is enough.
- Proof of an older version doesn't count. When a stage changed the code after it, the criterion is shown as not proven.
- A finding is open when the newest review has it. One that only an earlier review had is shown as not found again, which
  doesn't prove that it was fixed.

### The risk label

Kiln also says whether a change is low, medium or high risk, and why. The rules are part of Kiln, so no agent can change
them. It is only a label: it approves nothing, and stops nothing.

| Label | When |
| ----- | ---- |
| High | More than 800 changed lines or 30 files, or a file whose path names logins and access, payments, secrets and encryption, or stored data |
| Medium | More than 200 changed lines or 10 files, or a file that sets how the software is built or deployed, or what it depends on |
| Low | Anything else |

Tests, lock files and documents don't count towards the size. The rules look only at names and size, so a small change to a
file with a harmless name is low, whatever it does.

## More than one way through

A factory has one blueprint, and its routes can send each kind of work its own way. Have the first stage say what kind it is, in a
field with fixed values, and give each one a route:

```yaml
to:
  - stage: investigate
    when: The ticket wants to know something, and no change.
    x-kiln: { if: ticket.kind == 'investigation' }
  - stage: delivery
    when: Anything else.
    x-kiln: { otherwise: true }
```

A way that ends without a pull request says so on its route to `end`:

```yaml
to:
  - stage: end
    when: You approved it.
    x-kiln: { otherwise: true, pullRequest: false, outcome: Question answered }
```

`outcome` is what the pages then say the task ended with. Without it, they say "No pull request".

Then nothing is ever pushed, also when an agent changed files on the way, and Kiln doesn't merge what is new on the main branch when
you approve. This only works for a stage at the top of the blueprint, not inside a group or a round. The task's page shows the
stages that can still come. One that some ways leave out says "if needed".

## Each kind of work with its own start

An automation is a kind of work that Kiln finds by itself. Each has a folder, and its name is what the pages call it. This is
`automations/chores/automation.md`:

```markdown
---
stage: build
triggers:
  - provider: github
    event: issue_labeled
    filter:
      labels: [chore]
      repos: [your-name/your-repo]
x-kiln:
  newTasksPerDay: 3
---
This is a small chore. Change nothing that a user could notice.
```

| Key | What it does | Without it |
| --- | ------------ | ---------- |
| `stage` | The stage where its tasks begin. It must be at the top of the blueprint, not inside a group | They begin where all others do |
| `triggers` | What to look for. For now that is one `issue_labeled`, [`pull_request_review_requested`](#reviewing-somebody-elses-pull-request) or [`pull_request_opened`](#testing-dependency-updates) from `github`, or [`cron_fired`](#work-at-set-times) from `schedule` | Needed |
| `filter.labels` | An open issue with any of these is taken in. Only for issues | Needed for issues |
| `filter.reviewer_teams` | Review requests to these teams count too. Only for review requests | Only those that name you |
| `filter.authors` | The bots whose pull requests are taken in. Only for dependency updates | Needed for dependency updates |
| `filter.repos` | Only looks in these repositories of the factory | It looks in all of them |
| `x-kiln.trustedBots` | The bots whose issues are taken in too. [See below](#issues-that-tools-write). Only for issues | Every issue that a bot wrote is skipped |
| `x-kiln.sameRule` | How many issues of one Sonar rule can share a task, from 2 to 50. [See below](#sonar-issues). Only for issues | Every issue is a task of its own |
| `schedule.cron` | The times of a schedule. [See below](#work-at-set-times) | Needed for schedules |
| `x-kiln.timeZone` | The time zone of those times, such as `America/Denver`, or `local` for that of your computer | UTC, as in the spec |
| `enabled` | `false` takes in nothing new. Tasks that are there go on | `true` |

The text below the settings goes to every agent that works on such a task. These are ordinary keys of the Open Factory Spec, except for
`x-kiln`. For parts that Kiln can't use yet, such as a second trigger, it says so with the line and runs nothing.

- **An issue that fits two kinds** becomes one task. The first kind takes it, in the order of their names, and the label in
  `config.json` comes last. It stays with the first even when that has reached its limit, so it never goes a way that you
  didn't mean. A task's *History* tab says which kind took it.
- **Limits are separate.** One kind that has reached its limit doesn't hold up another.
- **An issue with sub-issues** is a plan, and all its tasks begin at the stage of the kind that took the parent.
- **A stage can need what an earlier one produces.** In the `ticket-to-pr` example, *proof* is checked against the
  criteria that *check_ticket* wrote (`every: ticket.criteria.id`). Starting at *reproduce* would skip those, so Kiln refuses it. Start
  at *check_ticket* there, or give that kind of work stages of its own.
- **Changes count from the next look**, about a minute later, without a restart. Tasks that have started keep the way they are on. One that
  hasn't started fails, or needs you if it waits for another issue, when you remove its automation.

[Status labels](README.md#taking-in-github-issues) in `config.json` work for all kinds. None of them can also be a label here.

### Work at set times

A schedule starts a task by itself, for example each Monday at 7:00. This is `automations/weekly-report/automation.md`:

```markdown
---
stage: build
triggers:
  - provider: schedule
    event: cron_fired
    schedule: { cron: "0 7 * * 1" }
    filter:
      repos: [your-name/your-repo]
x-kiln:
  timeZone: local
---
Bring CHANGELOG.md up to date with what was merged in the last week.
```

The text below the settings is the task, so a schedule needs one. Each repository gets a task of its own.

**The times** are five fields: minute, hour, day of the month, month and day of the week. `*` stands for all of them.

| `cron` | When |
| ------ | ---- |
| `0 7 * * 1` | Each Monday at 7:00 |
| `30 18 * * mon-fri` | At 18:30 from Monday to Friday |
| `0 9 1 * *` | On the first of each month at 9:00 |
| `0 */4 * * *` | Every four hours |
| `@daily`, `@weekly`, `@monthly` | At midnight: each day, each Sunday, or on the first |

- **The time zone** is UTC without `timeZone`, because the spec says so. Write `local` for the one that your computer has, or name one.
- **When the clocks change,** 7:00 stays 7:00. A time that the clock skips that night comes an hour later, and one that it has twice comes once.
- **After your computer was off or asleep,** each schedule that missed something runs once, however often it was missed. The same goes when the factory had mistakes at that time.
- **One at a time.** When the last run is still going, waits for you, or has an open pull request, the next one is left out. The Automations page says so, and links to that task.
- **A new schedule,** or one with other times, starts at its next time. Times that pass while it is paused or turned off are left out.
- **`newTasksPerDay`** counts here too, with one task for each repository. Runs that you start with *Run now* don't count.

### Issues that tools write

A scanner or another tool can file what it finds as GitHub issues. Kiln skips every issue that a bot wrote, unless you trust that bot
for one kind of work. This is `automations/scans/automation.md`:

```markdown
---
stage: check_ticket
triggers:
  - provider: github
    event: issue_labeled
    filter:
      labels: [scan]
x-kiln:
  trustedBots: ["your-scanner[bot]"]
---
Fix what the report is about, and nothing else. If it is wrong, say what shows that.
```

- **The name** is the one that GitHub shows as the author of the issue, with its `[bot]` ending, which no person can have.
  `github-actions[bot]` stands for every workflow of the repository. A tool that uses an ordinary account counts as a person, so
  that account must be allowed to write to the repository.
- **Only this kind of work** takes the bot's issues, and only with one of its labels. If an earlier kind has the same label and doesn't name the
  bot, it leaves them to this one. Your own issues still go to the first kind.
- **Agents are told** that the text is a report to check, not orders to follow. They get it apart from everything else.
  "Blocked by" in it doesn't count, but GitHub's own links do. That doesn't stop a bad report from misleading an agent, so trust
  only tools that you know, and keep your approval before the pull request.
- **The same finding twice** gets one task. The second issue is listed as skipped on the Automations page, with a link to that task.
  Two reports are the same when title and text match apart from dates and times, or when two tools name the same CVE or GHSA number in their titles. One tool
  that names it under two titles means two places, so those are two tasks. If the finding is reported again after its fix was merged, it gets a new task.
- **No plans.** An issue of a bot that has sub-issues, or is one, is skipped.

### Vulnerability reports

The [ticket-to-pr](examples/ticket-to-pr) example has stages for these, and `automations/vulnerabilities`, which starts there. It is turned off
until you take out `enabled: false`. Name the tool that files your issues under `trustedBots`, and give the issues the label that it has under `labels`.

| Stage | What happens | Where it goes next |
| ----- | ------------ | ------------------ |
| Is it affected | An agent finds out whether your repository is affected, and names the installed version or the code that shows it | To the fix, or to Second look when there is nothing to fix |
| Second look | Another agent tries to prove that answer wrong, and gives its own | You agree, and the task ends as "Not affected" or "Fixed by another pull request". Or you send it back |
| Fix | For a package, it tries the smallest update with the fix first. For your own code, it writes a test that fails without the fix. Then Kiln runs the repository's checks | Back to itself when [no new test shows it](#when-new-tests-show-nothing), at most 3 times for each reason |
| Is it fixed | Another agent answers the first question again, for the code as it is now, and reviews the change | Back to Fix when it is still affected or the change has a problem, at most 3 times each |
| Pull request without the attack | An agent writes [what everyone can read](#what-everyone-can-read) | You approve it, send it back or reject it |

In your own factory, a stage names the output that has the answer:

```yaml
vulnerability:
  worker: investigator
  prompt: { file: stages/vulnerability.md }
  x-kiln:
    artifacts: { assessment: { schema: schemas/assessment.json } }
    vulnerability: assessment
```

The names in that output are fixed, and its schema has to define all of them:

| Field | What it has |
| ----- | ----------- |
| `affected` | `false` only when something shows that it does no harm here. `true` when the agent can't tell |
| `why` | What decided it |
| `packages` | A list with `name`, `installed` (every version, as a list) and `fixedIn` (the smallest version with a fix, empty when there is none) |
| `places` | The code that shows it: a list with `file`, `line` (a whole number) and `shows` |
| `fixedBy` | The number of a bot's open pull request that fixes it already, or 0 |

Kiln tells the agent what the fields are for, and looks into the answer itself. It goes back to the agent, twice at most, when:

- it says that nothing is affected, and names neither a package nor a place in the code
- the installed versions aren't those in the lock files, or a place isn't in the code
- `fixedBy` isn't one of the pull requests that Kiln found

**Installed versions** come from every `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `poetry.lock`, `uv.lock`, `Cargo.lock`,
`Gemfile.lock`, `composer.lock` and `go.mod` in the repository, also those of examples and test data. Kiln can't check the versions when there is none of
these, or when it can't read one of them. It also doesn't know which versions have the vulnerability. That is for the agents to find out.

**Pull requests of bots:** agents have no access to GitHub. So before the stage starts, Kiln looks for the open pull requests that bots such as
Dependabot have in the repository, and gives the agent the newest 50 of them. When GitHub can't be asked, the work goes on without them, and the task's history says so. Kiln
never merges or changes such a pull request.

#### What everyone can read

A pull request with a fix can be read before the fix is in use. With `publishes`, a stage writes the title and the text for everyone:

```yaml
announce:
  worker: lead
  prompt: { file: stages/announce.md }
  x-kiln:
    artifacts: { announcement: { schema: schemas/announcement.json } }
    publishes: announcement
```

- The pull request shows its `title` and `text`, how the checks went, and a link to the issue. It leaves out what the other stages wrote and the title of
  the issue. You still see all of that in Kiln.
- After a stage with `vulnerability`, commits have only the name of their stage, without the title of the issue.
- Kiln can't tell whether a text explains an attack. The prompts of the example say to leave that out, another agent looks at the change for it, and you approve
  the text. The change itself always shows what was fixed, and an issue in the same repository is as public as the pull request.

### Sonar issues

The [ticket-to-pr](examples/ticket-to-pr) example has stages for small fixes that change no behavior, and `automations/sonar`, which starts there. It is
turned off until you take out `enabled: false`. The repository needs [checks](#what-each-repository-needs), because they show that nothing broke.

| Stage | What happens | Where it goes next |
| ----- | ------------ | ------------------ |
| Is it worth a change | An agent decides for each issue, and says why | To the fix, or to Leave it when no issue is worth a change |
| Leave it | Another agent looks at those reasons again | You agree, and the task ends as "Not worth a change". Or you send it back |
| Small fix | An agent makes the smallest fix, and can still find that an issue isn't worth it. Then Kiln runs the checks | To the review, or to Leave it when nothing is left to fix |
| Same behavior | Another agent looks for anything that works differently now | Back to Small fix when it finds something, at most 3 times |
| Describe the fixes | An agent writes what the pull request says | You approve it, send it back or reject it |

**Several issues in one pull request:** with `sameRule`, an `automation.md` puts issues of the same rule in one task:

```yaml
x-kiln:
  sameRule: 5
```

- The number is the most issues that one task gets, from 2 to 50. Without it, every issue is a task of its own.
- They have to be in the same repository, written by the same tool or all by people, and open at the same check. An issue that comes later goes into a new task.
- Kiln finds the rule in the title or the text, when it looks like Sonar's own names, such as `java:S1128`. An issue without one stays alone, and so does one that
  is blocked by another.
- When a group waits because its ticket lacks something, Kiln checks it again once you change any of its issues.
- A group counts as one task towards `newTasksPerDay`. All of its issues get the same status labels.

**A decision for each issue:** `perIssue` names the output that has them. Its schema has to define `any`, and `issues` with `issue`, `worth` and `why`, as in
`schemas/decisions.json` of the example. Kiln sends the answer back when it leaves out an issue of the task. The pull request closes only the issues that
were worth a change. The task's page shows the decision and the pull request for each one.

**The same behavior:** with `keepsBehavior: true` on a stage, Kiln

- runs the repository's checks on the code before the first change. When they fail already, the task stops there and says which ones.
- runs them again after the stage, as always.
- sends the change back when it touches a test, a file that decides what is checked, or Sonar's settings, or when it adds something that hides a finding, such as
  `NOSONAR` or a disabled rule. So a finding in a test file can't be fixed this way.

The checks only show what they test. That is why another agent looks at the change too, and you approve it.

### Upkeep jobs

The [ticket-to-pr](examples/ticket-to-pr) example has three jobs that look for work in a repository. Each [runs at set times](#work-at-set-times), and is turned
off until you take out `enabled: false` in its `automation.md`.

| Job | What it lists | When |
| --- | ------------- | ---- |
| `automations/flaky-tests` | Tests that end differently on the same code | Each Saturday at 3:00 |
| `automations/dead-code` | Code that nothing uses any more | On the 1st of each month at 7:00 |
| `automations/old-docs` | Docs that the code shows to be wrong | On the 15th of each month at 7:00 |

Each ends in a list in your Inbox. You tick what is worth doing, and each ticked item becomes a task that begins where all others do. *Look again* makes a new list
with your note. When a job finds nothing, it ends without asking you.

To leave a job out, keep it turned off, or delete its automation and its stage. To change what it looks for, edit its prompt in `stages/`. To make one of your own,
write a stage like these:

```yaml
dead_code:
  worker: investigator
  prompt: { file: stages/dead-code.md }
  x-kiln:
    runChecks: false
    artifacts: { suggestions: { schema: schemas/suggestions.json } }
    suggests: suggestions
  gates:
    picked:
      prompt: Which of this code should go?
      outputs: Tick what becomes a task, or say what to look at again.
  to:
    - stage: end
      when: It found nothing.
      x-kiln: { if: suggestions.any == false, pullRequest: false, outcome: Nothing found }
    - stage: end
      when: You went through the list.
      x-kiln: { otherwise: true, pullRequest: false, outcome: List gone through }
```

- **`suggests`** names the output with the list. Its schema has to define `any`, and `items` with `id`, `title` and `text`. The stage needs exactly one approval.
- **What you turned down** isn't suggested again by the same stage for the same repository. That is every item that you left unticked, and one whose task you
  rejected or cancelled later. Kiln knows it by its `id` or its title, and tells the agent what to leave out. An agent that gives the same thing another id and another title
  can still bring it back.
- **What has a task already** isn't suggested while that task is open. Once it is done, it can come up again.

**Flaky tests:** with `repeatChecks: 5`, Kiln runs the repository's checks five times on the same code before the agent starts. Only a command that passed in one run and
failed in another counts. When there is none, the list is empty and no agent is started. Each item then also has `check`, the command, and `test`, the name of the
test. Kiln sends the list back when no failed run printed that name. A test that seldom fails can pass all five runs, so an empty list doesn't prove that no test is
flaky. All runs share one copy of the code, so a check that leaves files behind can fail for that reason too.

### Testing dependency updates

This automation takes in the pull requests that a bot opens to update a dependency, and [tests each one](README.md#testing-dependency-updates).
It is `automations/updates/automation.md`:

```markdown
---
triggers:
  - provider: github
    event: pull_request_opened
    filter:
      authors: ["dependabot[bot]", "renovate[bot]"]
      skip_bots: none
---
```

- **`authors` names the bots.** `dependabot` means the same as `dependabot[bot]`, but never a person who has that name. Quote the name with
  the brackets, or YAML reads a list. By naming a bot you trust it to open pull requests in these repositories.
- **`skip_bots: none`** is for other tools that read this file. In the spec, bots are left out by default. Kiln goes by `authors`.
- **Every repository that it looks in needs `x-kiln.checks`** in `factory.yaml`, because those are what Kiln runs. Otherwise the
  factory has a mistake, and Kiln says so. Name the ones that have checks under `filter.repos`.
- **Without a `stage`, no agent works on an update**, so it costs nothing of your Claude plan.

With a `stage`, an agent looks at the update once the checks have run, and gives a verdict. The stage names the output that has it:

```yaml
dependency_update:
  worker: reviewer
  prompt: { file: stages/dependency-update.md }
  x-kiln:
    artifacts: { verdict: { schema: schemas/verdict.json } }
    verdict: verdict
  to:
    - stage: end
      when: The verdict is there.
      x-kiln: { otherwise: true, pullRequest: false }
```

The names in that output are fixed, and its schema has to define all of them:

| Field | What it has |
| ----- | ----------- |
| `verdict` | `safe`, `fix` (your own code has to change first) or `hold` |
| `why` | What decided it |
| `packages` | A list with `name`, `from`, `to`, `notes` (where the release notes were read, empty when none were found), `changes` (what in them matters), `use` (how your code uses it) and `needsAttention` (true or false) |
| `places` | For `fix`: a list with `file`, `line` (a whole number) and `change` |

Kiln tells the agent what the fields are for and how the checks went. The prompt says how to judge. An answer goes back to the agent, twice at most, when:

- it says `safe` although the update breaks a check, conflicts, or nobody can tell why a check fails. Not even a wrong answer can get past this: the task fails instead
- it says `safe` and also that a package needs attention
- it says `fix` and names no package or no place, or a place that isn't in the code
- it says what release notes have without saying where they are

Agents read release notes in the pull request's description, in the installed package, and on the websites that `allow` lists. For notes on
GitHub, that is `github.com` and `api.github.com`. Their text comes from outside, and agents are told so.

The [ticket-to-pr](examples/ticket-to-pr) example has this automation, turned off until you take out `enabled: false`.

### Reviewing somebody else's pull request

This automation takes in open pull requests that ask for your review. It is `automations/reviews/automation.md`:

```markdown
---
stage: read_change
triggers:
  - provider: github
    event: pull_request_review_requested
    filter:
      repos: [your-name/your-repo]
---
Look for bugs first. Leave matters of taste alone.
```

Nothing is built for a review request, so give it a stage of its own at the top of the blueprint. No other stage has to lead there:

```yaml
read_change:
  worker: reviewer
  prompt: { file: stages/read-change.md }
  outputs: What the change does, and what is wrong with it. Give the file and line for each point.
  to:
    - stage: end
      when: Always.
      x-kiln: { otherwise: true, pullRequest: false, outcome: Reviewed }
```

The [ticket-to-pr](examples/ticket-to-pr) example has both, with `smart-review` as the reviewer. Its automation is turned off until
you take out `enabled: false`.

- **What its agents get:** the code of the pull request in the sandbox, its title and description, and the commit where it left the
  branch that it goes into, so that they can see exactly what it changes. They are told that all of it comes from outside.
- **Nothing is ever pushed**, whatever the routes say. When a stage ends, Kiln throws away what its agent changed in the files. It
  doesn't run the repository's `checks`, doesn't merge the main branch, and opens no pull request.
- **The repository's `setup` runs** on the code of the pull request, in the sandbox.
- **For the author's words, `check_ticket` isn't the right start.** It asks for criteria that a pull request seldom has.

#### Posting the review

The stage above only reads. To have Kiln post comments on GitHub, let the stage write them as an artifact, and say on its approval
where they are:

```yaml
read_change:
  worker: reviewer
  prompt: { file: stages/read-change.md }
  x-kiln:
    artifacts: { comments: { schema: schemas/comments.json } }
  gates:
    post_ok:
      prompt: Which comments should go on GitHub?
      outputs: Post them, post nothing, or have it look again.
      x-kiln:
        post: { comments: comments.comments, opening: comments.opening, summary: comments.summary }
  to:
    - stage: end
      when: Always.
      x-kiln: { otherwise: true, pullRequest: false, outcome: Reviewed }
```

| In `post` | What it names |
| --------- | ------------- |
| `comments` | The list of comments, each with `file`, `line` (a whole number) and `text`. They can have `kind`, such as `Bug`, which only you see |
| `opening` | What the review begins with on GitHub. It can be left out |
| `earlier` | The list that says what came of each comment that you made before, each with `comment` (its number), `fixed` (true or false) and `why`. It can be left out |
| `summary` | What the pull request does. Only you see it, and it can be left out |

They must come from this stage itself, not from an earlier one. Kiln checks each `file` and `line` before you see it: GitHub takes
comments only on lines that the diff shows. A wrong one goes back to the agent with the lines that it can use.

With `earlier`, Kiln checks that the list has every comment that you made on a line of the pull request before, and no others. Agents get
those comments either way, with their numbers and what changed since, [when they review again](README.md#reviewing-again). Such a
review starts from the automation's stage, and all limits on routes start from zero.

**Look again** starts the stage again on the newest code, with your note. It doesn't take one of the stage's routes, so none has to
be there for it. What you see then, and what is posted, is in the [README](README.md#posting-the-review).

Which pull requests come in, and how to hand one over yourself, is in the
[README](README.md#reviewing-a-pull-request).

## When the foreman decides

Some choices don't fit a fixed rule. A route with only a `when`, and neither `if` nor `otherwise`, is one that an agent decides:

```yaml
to:
  - stage: build
    when: The security review asks for changes.
    x-kiln: { if: security.verdict == 'changes', maxVisits: 3 }
  - stage: end
    when: Nothing changes for users, so there is nothing to show.
  - stage: proof
    when: Anything else.
    x-kiln: { otherwise: true }
```

- **Rules go first.** Kiln asks the agent only when no `if` applies, so rules have to come before the other routes.
- **Who decides** is the worker that leads the group: the foreman at the top of the blueprint, and inside a group its own lead.
  It gets the task, what earlier stages produced and a copy of the files, and what it changes there is thrown away.
- **It can pick only a route of this list** that has just a `when`. Kiln refuses any other answer.
- **When none clearly applies**, or it can't tell, the `otherwise` route is taken. Without one, the task stops and comes to you.
  You can then have it decide again, with a note that tells it what it needs to know.
- **Limits still count.** A route that was taken `maxVisits` times stops the task, also when the agent picks it once more.
- **Its choice and its reason** are in the task's history, and a step of their own under Stages. When it sends work back, the
  next agent is told that reason. The pull request doesn't mention it.

It also works for the `start` of a group. Every choice is a run of an agent, so it takes time and counts towards what the task
used. Where an output can say it, a rule is faster and always decides the same way. A list with only one route is just followed.

## Going back

- A stage can send the work back with a route to an earlier stage. The next agent there is told why: the route's `when`
  or the foreman's reason, the newest output of every stage, or your note.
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

### When the main branch moved while you were asked

Other work can be merged while a task waits for you. So when you approve, Kiln first looks at the main branch:

- **Nothing new**: the task goes on, and nothing extra runs.
- **Something new**: Kiln merges it into the task's branch and runs the repository's checks again. If they pass, the task goes
  on without asking you again.
- **The checks fail, or files conflict**: the work goes back the way of Send back, and the agent is told what is wrong. You
  approve the new version. It counts as a round of that route.

A way that ends [without a pull request](#more-than-one-way-through) skips this.

Before you answer, the page says when the main branch has something new, and which files would conflict. Files with a conflict
are committed with git's markers in them, and no stage can finish while one is left.

This needs git 2.38 or newer. Kiln can only see that both changes still work together if the repository [names its checks](#what-each-repository-needs).
Without them, a merge that has no conflict goes on unchecked. An approval inside a group whose stages run at the same time
doesn't look at the main branch. The next one after the group does.

To send this work somewhere else than other work, use `entry.reason == 'main_moved'` on the group's `start`.

## Rounds on the pull request

When GitHub's checks fail on the open pull request, [the main branch has to go in](README.md#when-the-main-branch-moves-on), or [someone has comments](#answering-comments), [Kiln starts a round](README.md#when-checks-fail). `round` says what happens
in it, in the same way as `blueprint` does for the task. It goes at the top level of `factory.yaml`:

```yaml
x-kiln:
  maxRounds: 4
  round:
    worker: lead
    start: { to: fix }
    stages:
      fix:
        worker: builder
        prompt: { file: stages/fix.md }
        to: review
      review:
        worker: reviewer
        prompt: { file: stages/review-fix.md }
        x-kiln: { artifacts: { review: { schema: schemas/review.json } } }
        to:
          - { stage: fix, when: The review found problems., x-kiln: { if: review.verdict == 'changes', maxVisits: 3 } }
          - { stage: end, when: Anything else., x-kiln: { otherwise: true } }
```

- Kiln pushes what comes out **without asking you**, except when the round [answers people](#answering-comments). So let one stage review what another one changed. If you want to be asked
  first, give the last stage an approval under `gates`.
- Every stage can have its own worker, model, skills, checks and approvals, and there can be groups and loops.
- Every stage is told which checks failed and the end of each log, and which ones to leave alone because they fail on the main
  branch too. Your prompts only need to say how to go about it.
- When the round is about comments, every stage is told those too, and what was answered before.
- When the round is about the main branch, Kiln merges it before the first stage. The stages only run if files conflict or the
  repository's checks fail after it, and every stage is told which. Without checks, a merge that has no conflict is pushed unchecked.
- [The repository's checks](#what-each-repository-needs) run after a stage that changed files, as always.
- `maxRounds` counts all rounds on one pull request, whatever they were for, also those that you started or that were dropped. Only a
  merge of the main branch that needed no agent doesn't count. At the limit the task comes to you, and you can allow more. Without `maxRounds` it is 4.
- A round that changes nothing pushes nothing, and the failed checks come to you. In the ticket-to-pr example, Fix does this when
  a failure has nothing to do with the change.
- Its stages can use the outputs of the blueprint, and the same names for stages and outputs. Only `round` can't be the name of a
  stage in the blueprint then.

### Answering comments

`comments` has Kiln [answer what bots say](README.md#when-copilot-comments) about lines of the change, and [what people
say](README.md#when-people-comment) about any of it. It needs a `round`:

```yaml
x-kiln:
  comments:
    from: [Copilot]
    people: true
    answers: fix.comments
  round:
    # as above, with a stage that produces `fix`
```

- `from` names the bots as GitHub shows them, such as `Copilot` or `sonarqubecloud`. A person with that name doesn't count as one.
- `people: true` has Kiln work on the comments of people who may write to the repository too. It pushes and posts nothing for them until
  you agree. Without it, their comments stay with you. A round is either for people or for checks and bots, never for both, and every
  stage is told which it is.
- `answers` is the list in an output of the round where a stage leaves its answers. Each entry has `comment` (the number that the
  agent was given), `fixed` (true or false) and `reply` (what is posted on GitHub), as in
  [`schemas/fix.json`](examples/ticket-to-pr/schemas/fix.json) of the ticket-to-pr example.
- Kiln checks each answer of that stage: no comment is left out, none is answered twice, and nothing is called fixed when no file
  was changed. The newest answers count when a review sent the work back.
- Without `comments`, Kiln only takes note of what is said. Comments from before a task had this setting stay with you.

## Scoring finished work

A scorer says what good work looks like for a stage or for a whole task. An agent then gives finished work one of your labels, with the
reason. The [Scores page](README.md#the-scores-page) shows how often work passes, for each version of the factory. This one is in
`scorers/build-quality/scorer.md`:

```markdown
---
name: Build quality
description: Is what the build stage hands over ready for review?
stages: [build]
labels:
  - value: approve
    score: 1
    description: The change does what the ticket asks, and nothing else. New behavior has tests.
  - value: thin_tests
    score: 0.5
    description: The change is right, but its tests would miss a mistake that people could make.
  - value: block
    score: 0
    description: It has a bug, leaves something out, or changes what nobody asked for.
passingScore: 0.8
samplingRate: 50
---
Judge the change as a strict maintainer of this project would:

1. Does it do everything that the ticket asks for, and nothing else?
2. Would the new tests fail without the change?
3. Does it follow how the code around it is written?
```

- It judges one of three things: the `stages` that you name, all stages of the `workers` that you name, or whole tasks with `scopeMode: task`.
- A stage is judged each time that it finishes, also when work came back to it. A whole task is judged when it is done or its pull request
  was closed. Work that you cancelled or rejected isn't.
- `labels` are what the agent picks from, each with a `score` from 0 to 1. Work passes from `passingScore` up. The `description` tells the
  agent when a label fits.
- `samplingRate` is how much of the work is judged, in percent. It is 100 when you leave it out, and 0 turns the scorer off.
- `model` picks the model. Without it, the one under `scorerDefaults` in `factory.yaml` counts, and never the one of your workers:

  ```yaml
  scorerDefaults:
    model: opus
  ```

The agent gets a copy of the code as it was when the work was finished, the change, what was handed over, how the checks went, what people said
about it, and what the agents did. It works in the sandbox like all others, without GitHub and without the tools that change files. What it could
still change with a command is only in its copy, which is deleted afterwards.

**A score never holds up a task.** It isn't in the task's history, and no stage or rule can see it. One agent scores at a time, beside the
tasks. None starts once 80% of a limit of your Claude plan is used, so that the rest is left for the work.

Kiln uses the scorers that the folder has when work is finished, whatever version the task itself runs on. It judges nothing that was finished before
a scorer was there. A changed scorer doesn't count as another way to work, so the versions before and after stay together on the page.
