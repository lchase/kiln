# Kiln 2.0

In progress, and not published to npm. [Today's Kiln](../kiln) is the one to use.

```bash
npm install
npm run build -w @lchase/kiln-2
npm start -w @lchase/kiln-2
```

This serves http://127.0.0.1:4200. Pass `-- --port <number>` to use another port.

You add a ticket, and Kiln takes it through the stages of your workflow. An agent does the work of each stage, and Kiln
stops to ask you where you want a say. In the end it opens a draft pull request, and follows it until it is merged or closed.

| To find out | Read |
| ----------- | ---- |
| How to run a first task, and answer it | [Running a task](#running-a-task) |
| What each page shows | [The pages](#the-pages) |
| Every setting, command and folder | [Settings](#settings), [commands](#commands), [Kiln's home folder](#kilns-home-folder) |
| How to describe your workers, stages and approvals | [Factory folders](FACTORY.md) |
| How to give stages skills | [Skills](FACTORY.md#skills) |
| What agents can and can't do on your computer | [The sandbox](#the-sandbox) |
| Where work can come from | [GitHub issues](#taking-in-github-issues), [markdown files](#adding-a-markdown-file), one at a time or [a folder of them](#adding-a-folder-of-tickets) |

## Running a task

Agents work in a [sandbox](#the-sandbox), which needs a Mac with Apple Silicon. `node packages/kiln-2/dist/cli.js setup`
says what is missing on yours, with the commands to fix it. Until then, tasks stay in the queue and every page says why. Then
[add the languages and tools](#languages-and-tools) that your project needs.

> [!WARNING]
> This is new and has done few real tasks yet. Look closely at what it makes before you merge it.

1. Copy [`examples/simple`](examples/simple) somewhere and put your repository in its `factory.yaml`.
2. Create `~/.kiln2/config.json`, then start Kiln:

   ```json
   {
     "factory": "/path/to/factory",
     "tasksAtOnce": 3
   }
   ```

   Kiln fetches the repository from GitHub and works in its own copy, never in your checkout. To try it without GitHub, add
   `"repos": { "your-name/your-repo": "/path/to/your-repo" }`, and there will be no pull request. Set
   `"adapter": "mock"` to replay prepared answers from `test/fixtures/<stage>/work.json` in the repository, at no cost.
   From a stage's second round on it can use `<stage>-2`, and so on. Each answer is under its output's name, such as
   `[{"output": {"plan": {"steps": ["Do it"]}}}]`, or under `text` for a stage that defines none. A question is
   `[{"output": {"question": {"text": "Which format?", "options": ["CSV", "JSON"]}}}]`.

3. Open http://localhost:4200 and add a task. The list and the task's own page change while it runs. A script can do the
   same over HTTP:

   ```bash
   curl localhost:4200/api/tasks -H 'content-type: application/json' \
     -d '{"repo": "your-name/your-repo", "title": "Add a greeting", "text": "Create hello.txt that says hello."}'
   ```

4. The task stops at its approval, and nothing runs while it waits. Answer it in the Inbox or on the task's page, or from
   a script by naming the stage visit and the approval:

   ```bash
   curl localhost:4200/api/tasks/1/answer -H 'content-type: application/json' \
     -d '{"approval": "plan#1/plan_ok", "answer": "approve", "note": "Keep it short."}'
   ```

   If the main branch moved in the meantime, Kiln [merges it and checks the work again](FACTORY.md#when-the-main-branch-moved-while-you-were-asked)
   first. Otherwise the next stage starts at once, or as soon as a place is free when `tasksAtOnce` tasks are already running, and it is
   given your note. `revise` sends the work back, and `reject` ends the task. Both need a note that says why, and so does
   approving [finished work that isn't all proven](FACTORY.md#reviewing-finished-work). Only the first answer counts, and it is saved with your user name on this computer.

5. An agent that can't decide something stops with one question and two or three answers to pick from. Pick one or write
   your own. Nothing runs until then, and the same stage goes on from the files it already changed. A question uses up no
   round. A script names the stage visit that asked:

   ```bash
   curl localhost:4200/api/tasks/1/reply -H 'content-type: application/json' \
     -d '{"question": "build#1", "answer": "Keep the old format."}'
   ```

6. A task that fails or gets stuck comes to the Inbox too, with the reason and what was tried. Have the stage done again,
   allow more rounds when it is stuck at a limit, or end the task. The next agent reads your note. A script needs the
   task's current `position`, so it can't act on something that has changed since:

   ```bash
   curl localhost:4200/api/tasks/1/retry -H 'content-type: application/json' \
     -d '{"position": 12, "note": "The tests need Node 22.", "rounds": 2}'
   ```

   Without `rounds`, the stage is done again. An agent that failed may have left changes behind, and the
   next one is told to look at them first. To end a task from a script, send `{}` to `/api/tasks/1/cancel`.

7. Once every stage is done, Kiln [opens a draft pull request](#the-pull-request) and the task is in review. Merge the pull
   request on GitHub to finish the task. An investigation has no pull request: it is done once you approve its report.

You can stop and start Kiln at any time. Agents at work carry on without it, and it picks everything up again when it
starts. It also compares its tasks with what is running once a minute, in case it missed something. A stage whose
process died, for example because the computer restarted, fails its task with that reason, and you can go on from there.

### When a limit of your Claude plan is reached

A Claude plan has a limit for every 5 hours and one for every week. When an agent runs into one, its task is paused.
That isn't a failure: every finished stage is kept, and so is what the agent already changed. Each page says which limit
it was and when it resets.

- **After the reset**, Kiln goes on by itself within a minute, also when it was restarted in between. The same stage
  starts again, and its agent is told to go on from what is in the folder. If Kiln was off at that time, it goes on when
  you start it.
- **Until then** no agent starts, for any task. New tasks wait in the queue. What needs no agent still goes on, such as
  opening the pull request that you approved.
- **To go on sooner**, for example because you bought more usage, pick *Go on now*. A script sends `{}` to
  `/api/limits/go-on`.

A limit for only one model, such as the weekly one for Opus, pauses everything too. Kiln goes by what Claude Code
reports. When that doesn't say when the limit resets, Kiln tries again every 15 minutes.

The Tasks page shows how full each limit is and when it resets, once an agent has reported it. That is as new as the
last answer an agent got, looked up once a minute, so your own use of Claude in between can be missing. `/api/limits`
gives the same to a script. With an API key there are no such limits, and nothing of this is shown.

The bar beside a limit turns yellow once 75% of it is used, and red from 90%. The bars of the
[daily limits](#taking-in-github-issues) do the same.

## The pages

- **Inbox** has everything that waits for you: approvals, questions from agents, tickets that lack something, suggested changes to your factory, drafts that
  [are ready for review](#when-a-draft-is-ready), pull requests that you can merge, tasks that failed or are stuck, and plans whose
  [order isn't clear](#when-the-order-of-a-plan-isnt-clear). The number beside it says how many there are.
- **Tasks** lists the tasks that aren't finished, those that need you first and those in review last. For a pull
  request it says [who acts next](#who-acts-next). Below them are the
  finished ones, each with its pull request or how else it ended. With more than one kind of work, you can look at just one. It also shows what each has cost so far, and how many of the issues that Kiln may take in
  within 24 hours it has [already taken](#taking-in-github-issues), and how full the
  [limits of your Claude plan](#when-a-limit-of-your-claude-plan-is-reached) are. While Kiln runs a repository's checks, the
  task's row names the command, its place in the list and how long it has run. You add a task here. *Board* shows the same
  tasks [as cards](#the-board).
- **A task's own page** has what needs you at the top, and these tabs below it. While Kiln runs [the
  repository's checks](FACTORY.md#what-each-repository-needs), a line above the tabs shows the command, such as "Check 2 of 3",
  with a clock. It says so when the command runs on the old code, to try the new tests there:
  - *Result*: once files were changed, what you need to judge the work: the proof for each criterion, what reviews found,
    the checks and [how risky it looks](FACTORY.md#the-risk-label). Once there is a pull request, its *On GitHub* part has
    [what it still needs](#who-acts-next), the rounds, the comments and GitHub's checks. At the bottom, folded, is the ticket
    that the agents work from. For a [review](#reviewing-a-pull-request) it is called *Description*, and has what the author
    of the pull request wrote. A finished task opens here, and so does one whose
    [finished work](FACTORY.md#reviewing-finished-work) waits for your approval or whose pull request is open.
  - *Changes*: every changed file, with what reviews found on its lines.
  - *Stages*: each stage so far and the ones to come, and each time that
    [the foreman chose](FACTORY.md#when-the-foreman-decides) where the work goes. While one runs, you see [what its agent is
    doing](#watching-an-agent). Pick one to read what it produced, open its files and see how
    the repository's checks went, and whether [the new tests fail without the change](FACTORY.md#when-new-tests-show-nothing),
    as they should. An approval also names tests that the change
    [removed or skipped](FACTORY.md#when-the-change-touches-the-tests). A task that is at work, or asks you something, opens here.
  - *History*: everything that happened, with who did it and when. Below it are the run's details: the models and tool
    versions that each stage really ran with, how many agents it started itself, the branch, and the version of the factory.
- **A plan's page** shows the tickets of a [folder](#adding-a-folder-of-tickets), what each waits for, and which files were left out.
- **Workflow** draws [what tasks go through](#the-workflow-page), and where each task is now.
- **Results** has [what the work really cost](#the-results-page), how much of it was merged, how often it needed you, and [what went wrong](#what-went-wrong).
- **Scores** has [how good finished work is](#the-scores-page), by what you wrote down as good work.
- **Task sets** has [finished tasks that you keep](#sets-of-past-tasks), to do them again.
- **Automations** has each [kind of work that Kiln finds by itself](#taking-in-github-issues): when it last looked, how much of the daily
  limit is used, and what it skipped and why. You can pause one there.

### Watching an agent

While a stage runs, its page shows what the agent says, the files it reads and changes, and the commands it runs, a few
seconds after they happen. Open a command to see the end of what it printed. "helper" marks what was done by an agent that
this one started itself. When nothing new has come for a minute, the page says for how long. That is normal during a long
command, but it can also mean that the agent hangs. **Cancel task** stops it.

Once the stage has ended, the same list is under "What the agent did". It holds the newest 500 lines. The whole record
is in `tasks/<number>/runs/` in [Kiln's home folder](#kilns-home-folder). Passwords and tokens are taken out of what the
page shows, but not out of that record.

### The board

*List* and *Board* at the top of the Tasks page show the same tasks in two ways. The page opens with the one that you picked last in
this browser. On the board, each task is a card in one of five columns:

| Column | What is in it |
| ------ | ------------- |
| Needs you | The same as in your Inbox, the longest wait first. This includes plans |
| Not started | Tasks that are queued, paused or blocked, with what starts next on top, and plans that you put aside |
| Running | Tasks that an agent works on, or that wait for their next stage |
| In review | Tasks with an open pull request, with [who acts next](#who-acts-next). While GitHub's checks run, it counts them |
| Finished | The five that ended last. A button shows the others |

- **The colored part of a card** says where the task is. Orange waits for you, and red is stuck, failed, or an update to hold. The color of the *Running*
  heading means that an agent or Kiln is at work. Green can be merged, and yellow is a pull request that is yours to look at. Without a color, nothing
  is asked of you. These are the colors of the dark theme.
- **A dependency update** that waits for you shows [its verdict](#the-verdict) and the reason, each on its own card, also the safe ones.
- **A plan's name on a card** picks out its tasks and dims all others. The line above the board then says how far the plan is, and links to
  it. Press the name again, or *Clear*, to go back.
- **Kiln moves the cards**, so you can't drag them.
- **On a phone**, swipe sideways to get to the next column.

### The Workflow page

It draws the stages of your [factory](FACTORY.md), first to last from top to bottom. You can only look at it: a change is made in the
factory's files, and shows when you load the page again.

- **An arrow** is a way that work can take. Lines on the right skip stages, and lines on the left go back. A solid line follows a
  fixed rule. A dashed one is for [the foreman to decide](FACTORY.md#when-the-foreman-decides).
- **A box around stages** is a group, with its own start and end. In one that says "all at the same time", nothing waits for the others.
- **Pick a stage**, and its arrows stand out. Beside the drawing you read who works on it with which model and skills, what it must hand over,
  what Kiln checks itself, what it asks you, and where the work goes next with the rule for each way. "What its agents are
  told" opens its instructions. On a phone this comes up from below.
- **Kind of work** at the top is there when your factory has [more than one place to begin](FACTORY.md#each-kind-of-work-with-its-own-start), or
  [rounds on the pull request](FACTORY.md#rounds-on-the-pull-request). Each kind shows only the stages that it can get to.
- **A task's number** is at the stage where the task is, in orange when it waits for you and in red when it is stuck or failed. With
  several tasks there, you see how many, and picking the stage lists them. Tasks that haven't started are at the start, and those
  with an open pull request at the end.

The page draws the version that new tasks run on. A task keeps the version that it started with. When it is at a stage that is gone now, its name is
below the drawing.

### The Results page

It answers whether Kiln's work is worth it, from [the record of each task that has ended](#what-a-task-took). You choose how far back it
looks, and with more than one repository or kind of work, you can look at just one. Pick a number to see the tasks behind it. Next to
each number is the same one for as long a time before. The charts have two colors: blue (green in Gruvbox) for the usual part, and orange for the part
worth a look. Point at a column, tap it, or go through them with the arrow keys to read its numbers.

- **Cost of a merged change** is what all changes cost together, divided by those that were merged. So the work that came to nothing is
  in it too, and the line below says how much that was. The chart has what the changes cost by the day they ended, or by week for a longer time. These are the prices that Claude Code reports. With a Claude plan
  you don't pay them, but they still compare one task with another.
- **Merged** says how many changes were merged, of all that ended, with a chart of the same days.
- **You stepped in** is how often you did something for a change, on average, and how many changes needed more than approvals.
  The bars add up each kind for all of them.
- **From ticket to merge** starts when Kiln got the ticket. It is the one in the middle, so a single task that took a week doesn't move it.
  The bars are the six that took longest, and how much of that they waited for you.
- **Undone later** is how many merged changes [didn't last](#work-that-is-undone-later).

*Other work* has what isn't meant to end with a merge: reviews, dependency updates, and kinds of work that
[end without a pull request](FACTORY.md#more-than-one-way-through), such as an investigation. Those never count as changes that failed. But Kiln can't
tell what you cancelled or rejected halfway was going to be, so that counts as a change, except for reviews and updates.

A task that ended before it started isn't counted, and a failed one counts once you end it. What the
[checks of a plan's tickets](#checking-the-tickets-first) cost isn't in here, because they belong to no task. A script gets all of it from `/api/results`.

### Work that is undone later

A merge isn't yet proof that the work was good. So Kiln fetches the repository again every six hours, and looks for 30 days after a merge whether the change was

- **reverted**: a commit on the main branch reverts it, made with GitHub's *Revert* button or with `git revert`. When the revert is reverted too, the change counts as there again.
- **mostly rewritten**: after those 30 days, more than half of the lines that it added are gone. A line that was moved to another file or formatted in another way
  is still there. Lock files and lines with fewer than eight letters or digits don't count, and a change that added almost nothing is never called rewritten.

The task's page then says so, with the commit. If it wasn't Kiln's fault, for example because the plan changed, say so there, and the numbers leave it out.

Kiln reads all of this from its own copy of the repository, and only for repositories that are in your factory now. Work that was merged earlier is looked at too,
as things were 30 days after its merge. A revert whose message was rewritten isn't found, but its lines will be gone.

### What went wrong

*What went wrong* on the Results page lists every time that work didn't go through at once, in tasks that have ended. It is made from what Kiln recorded, without an agent,
so it costs nothing, and tasks from before are in it too. You can look at one repository, one stage, or one of these:

| What | When |
| ---- | ---- |
| Sent back by a stage | Review, Proof or another stage of yours sent the work back. What it found is below, when the stage hands over a list whose entries have a `problem`, or a `status` with what it `shows` |
| Sent back by you | You pressed *Send back*, with your words |
| Checks failed | The [repository's checks](FACTORY.md#what-each-repository-needs) failed on what a stage made |
| Answer wasn't true | An agent named a file that isn't there, for example, and had to [correct it](FACTORY.md#what-kiln-checks-itself) |
| Checks failed on GitHub | They led to a [round on the pull request](#when-checks-fail) |
| Comments on the pull request | They led to a round too, and to a change. Comments that Kiln only answered aren't counted |
| Had to ask you | An agent asked something, or the ticket lacked something |
| Stuck or failed | The task couldn't go on without you |
| Came to nothing | You rejected the work, its pull request was closed without a merge, or it was [undone later](#work-that-is-undone-later) |
| Low score | A [scorer](#the-scores-page) didn't let the work pass, or you said that it shouldn't have |

Each says what the work after it cost, until the task was as far as before. When something else goes wrong on the way, the cost counts for that one, so nothing counts twice.
Work that came to nothing has the rest of what its task cost. Conflicts with the main branch, and what another change there broke, aren't in the list, because the work isn't the reason.

A script gets the list from `/api/setbacks`.

### Recurring problems

The list says what went wrong each time. *Recurring problems* on the Results page says what goes wrong again and again: "Nobody tests the empty list", for example, with how often
it came up, in which tasks, and what it cost, the most expensive first.

An agent groups them when you press *Group new findings*. It reads what [went wrong](#what-went-wrong), and puts together what one change to your factory or to the repository
would have prevented, also when it is worded differently. When a review found three things, each counts for itself, with its part of the cost.

- **Names stay.** The next time, the agent gets only what is new. It joins a problem that is already there, or gets a new one.
- **What the agent got wrong, you put right.** Open a problem and tick what doesn't belong there, to give it a problem of its own or put it in another one. You can also give it another name.
  Kiln never moves what is already in a problem, and tells the next agent what you kept apart.
- **Some things are fine as they are.** Press *This is no problem*, and it moves out of the way. So does what is like it later.
- **A few times can be chance.** A problem counts once it came up in three different tasks. Before that, it is under *Too seldom to tell*. When there are too few tasks for any, the page says so.
- **Old ones move out of the way** when they didn't come up for 28 days and in the last ten tasks that ended. They come back when they do.

Grouping never starts by itself. It uses the model opus and part of your Claude limit, and the page says what the last time cost. One agent takes up to 80 findings, so the first time can need several.
It runs in the [sandbox](#the-sandbox) like all others, can't change files and gets no code, only the texts in the list. While your Claude limit is used up it waits, and after a restart of Kiln it goes on.

A script gets the problems from `/api/problems`, and what belongs to one, with the newest suggestion, from `/api/problems/<number>`.

#### Suggesting a change

Once a problem came up in three tasks, its page has the button *Suggest a change*. An agent reads the examples and your factory, and writes a change in a copy. You see the changed lines and why, and
can edit the text. Your factory folder stays as it is.

Kiln checks each suggestion itself, whatever the agent was told, and your own edits to it as well:

| It may change | It may never change |
| ------------- | ------------------- |
| The prompts of stages | Checks, approvals, limits and what a stage hands over |
| The text and the model of a worker, and the model for all workers | Repositories, their setup and which websites they reach |
| The texts (`.md`) of your own skills | Scorers, automations, scripts, the settings of a skill, and skills from other repositories |

- A new text is a rule for all tasks. Kiln refuses one that names one of the tasks with the problem, its number or its repository.
- When Kiln refuses a change, another agent tries again and is told why, up to three times in all. Then you see the reason.
- About a third of the tasks with the problem are kept from the agent. Whether a change helps can only be tested on tasks that it doesn't know.
- When a change is about the stage that finds the problem, such as Review, the page warns you. If that stage looks less closely, the problem shows less often without being solved.
- When the cause is in the repository, such as a test that fails now and then, another factory wouldn't help. Kiln says so, with a ticket that you can edit and make a task.

It uses the model opus and part of your Claude limit, and the page says what it cost.

#### Testing a suggestion

*Test it on past tasks* has your factory do finished tasks again, with and without the change. It is a [comparison of two factories](#comparing-two-factories) that also counts how often the
problem came up, so its limits, the first run alone and *Run more* work the same.

- **Kiln picks up to three tasks that had the problem**, first those that were kept from the agent, and up to three that went without it. The second kind shows whether the change does harm
  elsewhere. Kiln prefers the same repository and kind of work, and those where little went wrong. You can pick others. Only tasks with a merged pull request can be done again, and the page
  says how many are missing.
- **Nothing starts before you press the button.** Until then, you see how many runs it will be and what they will probably cost. The two agents that look at each result come on top.
- **One agent judges each result, and another one looks for the problem.** The second one gets the code, what the run changed, and what went wrong on the way, such as what Review found. So the problem
  also counts when it was put right later. Neither is told which factory it was, or that there are two.
- **A failed run counts as not good, but not for the problem**, because there is no result to look at. The same goes for a run that changed nothing.
- **The page says plainly when the test shows nothing**: when the difference may be chance, or when the problem didn't come up in any run.

The tasks stay in a set called *Test:* and the name of the problem.

#### Deciding about a suggestion

A suggestion is in the Inbox and on the page of its problem, with the reason for it, the changed lines and what its tests say. While a test runs, it leaves the Inbox. You can

- **take it over**, tested or not. Kiln puts the lines in your factory folder, and new tasks start on them. It never commits, so when your folder is in git, do that yourself;
- **turn it down**, with a reason. The agents that write later suggestions read it, also those against other problems. Kiln refuses the same lines against the same problem, even when an agent tries again;
- **test it** first, or once more.

Changed your factory since the suggestion was written? Then Kiln fits the change into it and shows the lines as they would be now. When you and the suggestion changed the same place, or both together would
be a mistake, it says so and leaves your folder alone. The tests ran on your factory as it was before. Deciding stops a test that still runs.

#### Whether a change helped

A test is not real work. So for each change that you took over, Kiln counts in how many of your own tasks the problem came up before and since. You find it on the page of the problem, and for all changes under
*What you changed against them* on the page *Recurring problems*, also for those that made no difference.

- **Since** are the tasks that started after you took it over, until you take it out again or take over another change against the same problem. **Before** are up to 50 tasks that started earlier.
- Only work of the kinds that had the problem counts. Reviews of other people's pull requests don't, for example, when it only comes up in what Kiln builds.
- It says how many tasks each number comes from. It only says that a change helps when that is hardly chance, which often takes ten tasks or more.
- A task in which something went wrong only counts once that is grouped, so press *Group new findings* now and then. The page says how many are waiting for that.
- Something else can be the reason, such as a newer model, easier tasks or another change of yours at the same time.

*Take it out again* shows the lines first, and then takes only this change out of your factory folder. What you changed there since stays. When you changed the same place, Kiln says so and leaves your folder alone.

### Comparing versions of your factory

Did the change to your factory do any good? *Compare versions of the factory* on the Results page has the same numbers for each version. Kiln
makes a new version whenever a file of [your factory](FACTORY.md) changes, and keeps a copy of each in `factories/` in its home folder. A task stays on the version
that it started with.

- Each version has the date of its first task, and what changed since the one before, such as "Review: opus instead of sonnet". You can
  give it a name, which is easier to remember than its code.
- Each number says how many tasks it comes from. With only a few, a difference can be chance, or one hard ticket.
- Adding a repository, changing its setup or changing [a scorer](FACTORY.md#scoring-finished-work) doesn't change how agents work. So versions that differ only in that, or only in the comments of
  `factory.yaml`, count as one. Untick the box to see them apart.
- A newer Claude Code or a newer version of a model can change the results too. When one came along under the same version, the page says so,
  with the date and the number of tasks.
- *Compare with* shows two versions side by side, and the changed lines file by file. There you can pick any other two.

A script gets the versions from `/api/versions`.

### The Scores page

It shows how good finished work is, by the [scorers in your factory folder](FACTORY.md#scoring-finished-work). Without any, no work is scored.

- **For each scorer** you see how much of the work passed, for the last four versions of the factory. Versions that work in the same way count as one, as
  [on the page that compares them](#comparing-versions-of-your-factory). It says whether the difference between the newest two may be chance.
- **What it cost** is there too, in all and for each score. It isn't in the numbers on the Results page, because it isn't part of a task. To spend less, lower
  `samplingRate` or take a cheaper `model`.
- **You have the last word.** Pick the label that fits under *You say*. Yours then counts instead of the agent's. When you pick the same one, you agree. The page
  shows how often you did, so check a few before you trust a scorer. *Show* has the ones that you haven't checked.
- **After you change a scorer**, its older scores are left out of the numbers, because they went by something else. They stay in the list below.

A score that can't be made is tried once more, and then says why. A script gets all of them from `/api/scores`.

### Sets of past tasks

To find out whether another model or another prompt does better, it has to do the same work as before. So you can keep finished tasks in a set, under
a name of yours, and [run them again](#running-a-past-task-again). Press *Add to a set* on the page of a finished task, or *Add tasks* on the page
of a set, under *Task sets*. For each task Kiln keeps

- the ticket, as the agents had it at the end, with what you added to it on the way;
- your answers to what agents asked before there was a pull request, so another run doesn't stop for the same questions. Later answers are left out,
  because they can tell what the finished change looks like;
- the commit that it started from, and the change that you merged. They stay in Kiln's own copy of the repository, so the branch on GitHub can be deleted.

Only work whose pull request was merged can be in a set, because another run is compared with what you merged. When a task can't be run any more, for example
because your factory no longer has its repository, the set says why. It also says so when the work was [undone later](#work-that-is-undone-later), since that is seldom a good example.

Deleting a set, or taking a task out of it, changes nothing about the tasks themselves. A script gets all sets from `/api/sets`.

### Running a past task again

Press *Run again* beside a task of a set. It goes through the whole workflow once more, from the commit that it started from then. You choose on which factory:

- yours as it is now,
- an earlier [version](#comparing-versions-of-your-factory) of it. Kiln's copy has the skills that it imported, so it also works when they can't be fetched any more.
- another folder. Copy your factory folder, change in the copy what you want to try, and give its path.

A rerun is no task of yours. It is listed under *Task sets*, has a page like any task, and ends with a change that you can look at there.

- **Nothing of it leaves your computer**, apart from what agents send to Claude and to the websites you allow. Kiln pushes nothing, opens no pull request, and writes nothing to the
  issue, the Jira ticket or the ticket's file. That is also so after Kiln was stopped in the middle.
- **Agents can't see how it ended.** The copy of the repository that they get has no commit newer than the starting one, and no other branches. They can't reach GitHub either, also when
  your factory allows it, because the merged change can be read there.
- **It doesn't wait for you.** Agents get the answers that you gave the first time. When one asks something else, Kiln tells it to decide itself, and the list shows how often
  that happened. Kiln approves whatever a stage asks approval for.
- **It fails instead of getting stuck.** Where a task of yours would ask you for help, a rerun ends and says why.
- **It counts nowhere else**: not towards your daily limits, not in the Inbox, not in the [results](#the-results-page). It does use your Claude plan.
- **Your own tasks go first.** Reruns count towards `tasksAtOnce`, but leave one place free, unless there is only one. When you have more work than places, they wait.

If you allow agents to install packages from a website, one could in theory find a newer release of your own package there. Kiln doesn't prevent that.

Every rerun keeps its own copy of the repository's commits, so that you can still open its change later. Kiln doesn't delete reruns yet. A script gets them from `/api/reruns`.

### Comparing two factories

To find out whether a cheaper model or another prompt is good enough, have two factories do the same tasks. Open a set and press *Compare two factories*. Name both, in the same
way as for [one rerun](#running-a-past-task-again). Kiln then shows how the second differs from the first, and what the runs will probably cost, going by what the tasks cost when they
were yours. Nothing starts before you say how often each task runs on each factory. Three times is a good start, because the same task can go well once and badly the next time.

- **The first task runs alone**, once on each factory. When one of these runs fails, for example because the set-up doesn't work any more, the comparison stops and says why, before
  all the others start. *Go on* runs them anyway.
- **It stops at your limits**: when half of your weekly Claude limit is used, or the share that you choose, and at an amount in dollars per day if you set one. Your own tasks count
  towards the weekly limit too. It goes on by itself once there is room again. Runs at work go on to their end. Without a Claude plan, with an API key, only the amount per day works.
- **It keeps what is finished.** After a restart, a limit, or *Stop* and *Go on*, no finished run is done again. Both factories stay as they were at the start, whatever you change in
  their folders, and so does the list of tasks.
- **Your own tasks go first**, as with every rerun.

**When is a run good?** First its own stages have to agree. A run that failed, changed nothing, or left acceptance criteria unproven isn't good enough. Then an agent (always opus, whatever the
factories use) reads the ticket, the result, and the change that you merged. It says whether the result could be merged as it is, and why. It isn't told which factory made the result, or that
there are two. Another way than yours is fine when it does what the ticket asks. It works in the sandbox like all agents, on a copy that is thrown away afterwards. What the judging costs counts towards your limits,
but not towards the cost of a run. When the agent fails twice, the run stays without a judgment, and the page says so.

**Which one did better?** The page of a comparison shows for both factories how many runs were good, and what a run cost and how long it took in the middle. Failed runs count too, and
runs that you cancelled don't.

- **It says when a difference may be chance.** Kiln compares only runs of the same task with each other. It then asks how often a difference this big would turn up if it didn't matter
  which factory a run was on. Up to 1 time in 20, the page says that it is hardly chance. Otherwise it says how many more runs would show it, if the difference stays as it is. *Run more* does them.
  Even so, about 1 in 20 comparisons of equally good factories will look clear. A set of similar tasks also says little about other work.
- **Every task has a row.** One that always ends the same way on both is marked, because it tells nothing about which one is better. Click a result to see all runs of the task with the reasons,
  and what a run on each factory changed, side by side.
- **A cheaper factory** is only called better when its results don't look worse.

***Use this factory* takes one of them over.** Kiln first shows what would change in your factory folder. It then puts the files there, so new tasks start on them. Files that Kiln doesn't
read stay. It refuses when your folder changed after you looked, and puts everything back when the result wouldn't be the same factory. Kiln never commits, so when your folder is in git, do that yourself.
The factory that you had stays under [versions](#comparing-versions-of-your-factory).

A script gets all runs from `/api/comparisons`.

## Settings

They are in `config.json` in [Kiln's home folder](#kilns-home-folder). Restart Kiln after a change. A name that it doesn't
know is an error, so a typing mistake can't go unnoticed.

| Setting | What it does | Without it |
| ------- | ------------ | ---------- |
| `factory` | Your [factory folder](FACTORY.md). A relative path starts at Kiln's home folder | Kiln starts, but takes no tasks |
| `tasksAtOnce` | How many tasks may run at the same time | 3 |
| `repos` | Where to fetch a repository from, by `owner/name`: a URL or a folder | GitHub |
| `sandbox.checkpoint` | The system that agents [start from](#the-sandbox) | `kiln-agent` |
| `sandbox.allow` | The websites that agents may reach besides Claude | None |
| `sandbox.dnsResolver` | The IPv4 address of the DNS server that agents use. Set your VPN's when an allowed website resolves only through it. Agents then can't resolve names when you are off that VPN | shuru's own, 8.8.8.8 |
| `sandbox.diskSizeMb` | The disk of each virtual machine in MB, at least the size that your checkpoint was made with (`shuru checkpoint update ... --disk-size`). Needed when tools such as a JDK and Maven make the image too big for shuru's 4096 | 4096 |
| `sandbox.memoryMb` | The memory of each virtual machine in MB, at least 512. Raise it when a build or a test run in the sandbox dies with `JavaScript heap out of memory` (exit code 134). Every running task takes this much of your computer's memory | 2048 |
| `sandbox.cpus` | The CPU cores of each virtual machine | 2 |
| `sources.github.label` | The label that marks an [issue](#taking-in-github-issues) as ready | Only the factory's [automations](FACTORY.md#each-kind-of-work-with-its-own-start) take in issues |
| `sources.github.newTasksPerDay` | The most issues to take in within 24 hours | 10 |
| `sources.github.startPlansUpTo` | The most sub-issues of a plan that [starts without your approval](#plans-that-start-by-themselves) | Every plan asks |
| `sources.folders.startPlansUpTo` | The same for the tickets of a folder that you add | Every plan asks |
| `sources.github.statusLabels` | The labels that show a task's status on its issue | Kiln writes nothing to issues |
| `adapter` | `mock` replays prepared answers, at no cost | `claude-code` |

Kiln also reads these from its environment:

| Variable | What it is for |
| -------- | -------------- |
| `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` | Pays for the agents. `claude setup-token` prints the first. It is needed even when you are signed in to Claude Code |
| `GH_TOKEN` or `GITHUB_TOKEN` | Kiln's access to GitHub. Without one, it uses the login of the GitHub CLI |
| `KILN2_HOME` | Another home folder than `~/.kiln2` |

What a stage may use, such as its model and skills, is in the factory and not here. So is
[what each repository needs](FACTORY.md#what-each-repository-needs).

## Commands

Start each with `node packages/kiln-2/dist/cli.js`:

| Command | What it does |
| ------- | ------------ |
| `serve [--port <number>]` | Runs Kiln and its pages. `npm start` does the same |
| `setup` | Says what is missing on this computer for the sandbox, and how to fix it |
| `check <factory folder>` | Lists a factory's workers, stages, skills and paths, and reports mistakes with their file and line |
| `add <file.md> [--repo <owner/name>]` | Makes a task from a [markdown file](#adding-a-markdown-file), in the Kiln that is running |
| `add <link>` | Has Kiln [review a pull request](#reviewing-a-pull-request), whoever wrote it |
| `add <folder> [--repo <owner/name>]` | Makes a plan from a [folder of tickets](#adding-a-folder-of-tickets), in the Kiln that is running |

## Kiln's home folder

`~/.kiln2` has everything that Kiln keeps:

| In it | What it is |
| ----- | ---------- |
| `config.json` | Your [settings](#settings). The only file here that you write |
| `kiln.db` | All tasks and their history, your plans, and your [sets of past tasks](#sets-of-past-tasks) |
| `factories/` | A copy of each version of your factory, so that a task can finish on the one it started with |
| `imports/` | Skills from other repositories, by commit |
| `repos/` | Kiln's own copies of your repositories, with the code of the tasks in your sets |
| `reruns/` | The past tasks that [ran again](#running-a-past-task-again), with a `kiln.db` and folders of their own |
| `scores/` | What an agent needs to [score finished work](#the-scores-page), only while it does |
| `tasks/<id>/` | One task: its git worktree, its runs, the files that its stages handed over, and copies of its plan's other repositories to read |

Secrets are removed from what goes into the history. Kiln doesn't delete old tasks yet.

## The sandbox

Every stage runs in its own small virtual machine, made by [shuru](https://github.com/superhq-ai/shuru) and thrown away
afterwards. An agent in there:

- Can change the files of its own task, and nothing else on your computer. Your home folder isn't there.
- Can read Kiln's copy of the repository, which holds its history and the branches of other tasks for it.
- Can reach Claude, and only the websites you allow.
- Never sees your Claude token, only a stand-in that works for Claude's own address.
- Can't commit. Kiln does that after each stage, from outside, in your name. It leaves out your git settings, hooks and
  filters, because files from an agent could start them. Files in Git LFS stay pointers for that reason. A stage that
  leaves another git repository in the folder fails.

The system that agents start from has git, but no programming languages and no browser. Most projects need
[an image of your own](#languages-and-tools) with more.

`allow` takes exact names, so `example.com` doesn't include `www.example.com`. Restart Kiln after a change.

### Languages and tools

Agents can only use what is in the image they start from, which shuru calls a checkpoint. This makes one named
`kiln-tools`, with Node.js, Python, Chromium and ffmpeg. Leave out what you don't need, and add what your project does, such
as a JDK. `kiln2 setup` has to find nothing missing first, because this builds on its `kiln-agent`:

```bash
shuru checkpoint update kiln-tools --from kiln-agent --allow-net -- sh -c '
  set -e
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
    python3 python3-pip python3-venv chromium fonts-liberation ffmpeg
  curl -fsSL https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-arm64.tar.xz -o /tmp/node.tar.xz
  tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
  rm /tmp/node.tar.xz
  node --version; python3 --version; chromium --version; ffmpeg -version | head -1
'
```

It ends with the four versions. `update` also makes an image that isn't there yet, and keeps the old one when a command
fails. Run it again to get newer versions or to add a tool.

| In it | What agents need it for |
| ----- | ----------------------- |
| Node.js | Projects with npm. Put the version that your project uses in the address, twice |
| Python | Projects with Python, and the small scripts that agents write to check something |
| Chromium | Screenshots and browser tests. Agents drive it with `playwright-core`, which they get from npm |
| ffmpeg | Joining screenshots into a recording. Playwright's own video needs one more download, which the sandbox blocks |

Check that an agent can use the browser. The last line should show the picture and its size:

```bash
shuru run --from kiln-tools --user agent -- sh -c \
  'HOME=/home/agent chromium --headless=new --no-sandbox --screenshot=/tmp/a.png "data:text/html,hello" && ls -l /tmp/a.png'
```

Then name the image in `config.json`, with the websites that your tools download from, and restart Kiln:

```json
"sandbox": { "checkpoint": "kiln-tools", "allow": ["registry.npmjs.org"] }
```

Python packages come from `pypi.org` and `files.pythonhosted.org`. The packages of a project itself don't belong in the image.
Install them with its `setup` commands. Those, and an image or websites for one repository only, are under
[What each repository needs](FACTORY.md#what-each-repository-needs).

## The pull request

When a task has been through its whole workflow, Kiln pushes its branch and opens a draft pull request on GitHub. Nothing
is pushed before you approve: an approval has to come after the last change to a file. So the last stage that changes
files, or one after it, needs an approval, as in both examples. Without one, or when nothing was changed, the task ends
without a pull request and says why. A factory can also have [a way through that ends without one](FACTORY.md#more-than-one-way-through),
as an investigation does in the ticket-to-pr example.

- Kiln uses its own access to GitHub, the same as for [issues](#taking-in-github-issues). It needs write access to
  contents and pull requests, and also to workflows if tasks change those. Agents never get it.
- The description starts with what the last stage wrote, so a last stage can be there to write it. What the other stages
  produced can be opened below it. A list of things with several facts each, such as findings, gets one bullet per thing.
- A pull request for a GitHub issue closes it when it is merged. Issues and people that an agent names are not linked, so
  that nobody is notified and no other issue is closed.
- If GitHub refuses the branch or can't be reached, the task fails with the reason, and you can try again. However often
  Kiln tries or stops halfway, there is only one pull request.
- The branch is `kiln2/<id>`, or `kiln2/<id>-2` when GitHub has another one with that name. Kiln never changes a branch
  that is already there.
- Where GitHub offers no drafts, such as in private repositories on its free plan, it is an ordinary pull request.
- A repository that `repos` in `config.json` takes from a folder gets no pull request.

### Until it is merged

The task is then in review. It takes up none of the `tasksAtOnce` places, so other tasks go on. About once a minute Kiln looks
at the pull request on GitHub, and puts what is new in the task's History:

| On GitHub | In Kiln |
| --------- | ------- |
| It is merged | The task is done |
| It is closed without a merge | The task ends as cancelled, with that reason. Kiln doesn't notice when you open it again |
| Someone pushes to its branch | Kiln goes on from their commit, also when they rewrote the branch, and never overwrites it |
| Its checks have all ended | How each one went. When one failed, [Kiln fixes it](#when-checks-fail) |
| Someone reviews or comments, a bot too | Who it was and what they wrote. Kiln answers [Copilot](#when-copilot-comments) by itself, and [people](#when-people-comment) once you agree |
| A thread is marked as resolved | It no longer waits for anyone |

- Kiln can be off, or GitHub down, for as long as you like. The next look finds everything that happened, and nothing is
  noted twice. The task's page says when a look didn't work, and why.
- A look at a pull request with nothing new doesn't count against the number of requests that GitHub allows in an hour. When
  less than a fifth of that number is left, Kiln looks every ten minutes. Only while there are threads that nobody has resolved,
  each look takes one request from another limit, the one of GitHub's GraphQL interface.
- Your GitHub token also has to be able to read checks, commit statuses and the logs of GitHub Actions. The login of the GitHub
  CLI can.
- *Cancel task* makes Kiln stop following. The pull request stays open.
- Tasks that ended with a pull request in an older Kiln are followed too. They show as in review until the first look.

### Who acts next

The task's page, the *On GitHub* part of its *Result* tab and the list of tasks say who has to do something before the pull request can go on:

| Next | When |
| ---- | ---- |
| Checks | GitHub's checks on the newest commit haven't all ended |
| Kiln | It works on a [round](#when-checks-fail), has to [bring in the main branch](#when-the-main-branch-moves-on), or comments of [Copilot](#when-copilot-comments) or [people](#when-people-comment) wait for it |
| You | Kiln needs your help, or you took over. A check failed that Kiln leaves alone. Someone asked for changes, or a thread waits for an answer. It is still [a draft](#when-a-draft-is-ready). It conflicts with the main branch and Kiln isn't on it. Or everything is done, and you can merge it |
| Reviewer | Nobody has approved it yet, or someone asked for changes and hasn't looked again since your new commit or Kiln's answer |

The tab lists everything that is left before you can merge, and not only what comes next. Each failed check and each thread links
to its place on GitHub. A thread is in one of these states:

- **Waits for you**: someone else has the last word in it.
- **Waits for Kiln**: Kiln is going to work on it. For people, it shows you its answer first.
- **Wrote again**: a reviewer didn't leave it at Kiln's answer, so it is [yours](#when-people-comment).
- **Resolved**: someone, or Kiln, marked it as resolved on GitHub.
- **New commit since**: the pull request got a commit after the last comment. The commit may be about something else.
- **Answered**: the account that opened the pull request has the last word. That is yours.
- **No answer needed**: there is only an approval, or what a bot reports about the pull request as a whole.

Comments on the pull request as a whole are one thread. Kiln doesn't know yet which reviewers GitHub demands. If GitHub starts no check on a commit within
five minutes, Kiln takes it that there are none.

### When checks fail

Once all of GitHub's checks on the newest commit have ended, Kiln starts a **round** for all that failed, together:

1. It reads the end of each log and gives it to an agent, which fixes the cause.
2. The repository's own checks run in the sandbox, and another agent reviews the fix.
3. Kiln pushes the fix to the pull request, without asking you. Then GitHub's checks run again.

[The factory says which stages a round has](FACTORY.md#rounds-on-the-pull-request), and which skills and models they use. Without
that part, Kiln only takes note of the checks. A task keeps the factory it started with, so a task from before you added it gets
no rounds.

| What Kiln finds | What it does |
| --------------- | ------------ |
| A check also fails on the main branch | Leaves it alone. The task's page says so |
| Kiln can't find out why a check failed, such as one that was cancelled or gives no log | Comes to your Inbox with its link, unless there is another failure to fix first |
| A round changed nothing | Comes to your Inbox with the checks that still fail |
| Every check that fails did so in the same way before an earlier round | Comes to your Inbox, because another round may not help |
| Checks still fail after 4 rounds, or as many as [the factory allows](FACTORY.md#rounds-on-the-pull-request) | Comes to your Inbox |
| A round removes or skips tests, or changes how they run | Pushes it, and shows a warning with the lines on the task's page |
| You push to the branch during a round | Drops the round and goes on from your commit. Kiln never overwrites a commit that it doesn't know |
| The pull request is merged or closed during a round | Stops the round and ends the task |

To compare two failures, Kiln leaves out what changes on every run: times, commits, line numbers and how many tests passed. A
check without a log can't be compared, so only the limit stops its rounds.

In the Inbox you see each round's reason, change and result. You can:

- **Start a round** all the same. Say in the note what you know. At the limit, you choose how many more rounds the pull request gets.
- **Take over**, and work on the pull request yourself. Kiln drops a round that is running, and leaves the branch and the comments
  alone. It still notes what happens on GitHub, and finishes the task when you merge. *Hand back to Kiln* on the task's page has
  it go on from your last commit. You can take over at any time while the pull request is open, not only when Kiln asks.
- **End the task**. The pull request stays open.

If you run the check again on GitHub and it passes, the task goes back to review by itself. A script takes over with an empty
`{}` sent to `/api/tasks/1/take-over`, and hands back with `/api/tasks/1/hand-back`.

- A log can hold text from anyone, so agents are told to use it only to find out what failed. They still have no access to GitHub.
  Passwords and tokens are taken out first, as everywhere in Kiln.
- For the checks of other apps, such as code scanners, Kiln reads their report on GitHub instead of a log.
- A round takes up one of the `tasksAtOnce` places while it runs. The task's source still sees it as in review.

### When the main branch moves on

Other work gets merged while a pull request is open. Kiln merges the main branch into yours in two cases:

- **They conflict.** Kiln does this at once, because GitHub runs no checks until the conflict is solved.
- **The repository wants the newest main branch in it before a merge**, and GitHub says that yours is behind. Kiln waits until
  nothing else is left: the checks have passed, no comment is open, and everyone who has to approve did. Main can move many
  times before that, and each push can cost you an approval.

In any other case Kiln pushes nothing when main moves, so no review is dismissed for nothing.

This is a [round](#when-checks-fail) that starts with the merge. If nothing conflicts and the repository's checks pass, Kiln
pushes the merge and no agent runs. If files conflict or a check fails, the round's agents work on it, and Kiln pushes what comes
out. It doesn't ask you first. The task's page shows which files conflicted.

| What happens | What Kiln does |
| ------------ | -------------- |
| The merge needed no agent | Doesn't count it towards the limit of rounds |
| The limit is reached | Comes to your Inbox. Allow more rounds, or merge the main branch yourself |
| You take over, or someone pushes meanwhile | Drops its merge, and starts from the newest commit if it is still needed |
| GitHub says it conflicts, but there is nothing new to merge | Pushes nothing, says so on the task's page, and waits for GitHub to change its mind |

Kiln only adds commits. It never rebases or force-pushes, so nobody's copy of the branch breaks. It leaves a pull request alone
whose base is another branch than the repository's main one, and one that [you took over](#when-checks-fail). A factory without a
`round` doesn't do any of this. The *On GitHub* part of the *Result* tab then says that it is up to you.

### When a draft is ready

Kiln opens its pull requests as drafts, so nobody is asked to review one too early. Once GitHub's checks on the newest commit have
all passed and no comment waits for an answer, Kiln asks you in the Inbox whether the draft is ready for review. The question shows
how the checks went, the rounds, and what Kiln answered to [Copilot](#when-copilot-comments).

- **Mark as ready** takes the draft mark away on GitHub, which asks people to review it. Your GitHub token needs write access to
  pull requests for that.
- **Not yet** keeps it a draft. Kiln asks again once there is another commit and its checks have passed.
- The question goes away by itself when you mark it as ready on GitHub, a check runs again or fails, or someone comments.
- A draft with a check that fails is never offered, also when that check fails on the main branch too. You can still mark it on
  GitHub.

Once people have approved it, all checks have passed and no thread waits for an answer, the Inbox says that you can merge it. You
do that on GitHub. A script answers with `{ "ready": true }` or `{ "ready": false }` sent to `/api/tasks/1/ready`.

### When Copilot comments

Kiln answers what Copilot says about lines of the change by itself. The [factory names the bots](FACTORY.md#answering-comments) that
it does this for, and you can add others. Once Copilot's review is there and all checks have ended, one [round](#when-checks-fail)
takes all of its comments together, along with the checks that failed:

1. An agent looks into each comment. It fixes what is right, and declines what is wrong or asks for more than the ticket does.
   Kiln sends the work back when a comment is left out, or is called fixed although no file was changed.
2. As in every round, the repository's checks run and another agent reviews the fixes and the answers. Then Kiln pushes.
3. Kiln replies in each thread with the commit or the reason, and marks the thread as resolved.

The replies are posted from your account, and each one says that it comes from Kiln. You can read them all under *On GitHub* on the
*Result* tab, with the round that gave them.

| What Kiln finds | What it does |
| --------------- | ------------ |
| Every comment is declined | Replies with the reasons, and pushes nothing. The other agent has nothing to review then |
| Copilot says the same about the same file again after Kiln declined it | Gives the same answer, without another round |
| Copilot says the same again after Kiln fixed it, or something new | Starts another round |
| You wrote in the thread, or resolved it | Leaves it alone |
| You took over | Answers nothing until you hand the pull request back |
| The limit of rounds is reached with comments left | Comes to your Inbox. Resolve them on GitHub and it goes on, or allow more rounds |
| GitHub refuses a reply | Says so on the task's page, and tries again about once a minute. A reply is never posted twice |

What Copilot writes about the pull request as a whole gets no answer. Once a person writes in its thread, the thread counts as
[theirs](#when-people-comment). Your GitHub token needs write access to pull requests, as it
does for opening them. Whether Copilot looks again after a push is a setting of the repository on GitHub.

### When people comment

Kiln also works on what people say about the pull request, but nothing reaches GitHub before you have seen it. The factory [switches
this on](FACTORY.md#answering-comments) with `people: true`. Only comments from people who may write to the repository start work.
Kiln takes note of all others, and leaves them to you.

1. Kiln waits until all checks have ended and nobody has written for five minutes, so that one [round](#when-checks-fail) takes
   everything. Checks that failed and comments of Copilot go first, in a round of their own that doesn't wait for you.
2. An agent looks into each comment. It makes the change when that is right. For a question, or when it doesn't agree, it changes
   nothing and only drafts an answer. The checks and the review in Kiln follow, as in every round.
3. The Inbox asks **Should this go out to your reviewers?** It shows each comment, whether something was changed for it, the reply
   and the changed lines.
4. When you agree, Kiln pushes the fix and posts the replies right after it. So no reply names a commit that isn't there.

In the Inbox you can:

- **Change a reply** before it goes out. It is posted from your account, and says that it comes from Kiln.
- Tick **I answer this one myself**. Kiln then posts nothing there, and the comment stays with you. The fix is pushed all the same.
- **Send back** with a note, and the round is done again. That doesn't count as another round.
- **Take over** on the task's page, which drops the round and its fix.

| What happens | What Kiln does |
| ------------ | -------------- |
| The reviewer writes again in a thread after Kiln's answer | Nothing. It doesn't argue, so the thread comes to your Inbox until you reply or it is resolved |
| Someone pushes while the round waits for you | Drops the round and starts a new one from their commit |
| You already answered a comment on GitHub | Leaves it alone |
| A comment or review is about the pull request as a whole | Answers it in a new comment that quotes it, because GitHub has no threads there. Another one like that is something new, and starts another round |
| Someone approves with a few words | Takes note of it, and nothing else |

Kiln never marks a person's thread as resolved. That is for the reviewer to do. All rounds count towards the same limit. A script answers with
`{ "asked": 57, "answer": "approve", "replies": [{ "comment": 11, "reply": "Done." }] }` sent to `/api/tasks/1/round`, where `asked`
is the position of the question in the task's history. Comments without a reply there stay with you. To send it back, use
`"answer": "revise"` and a `note`.

## Taking in GitHub issues

Kiln can take in open issues that have a label of your choice. Add this to `config.json`, then restart Kiln:

```json
"sources": { "github": { "label": "your-label", "newTasksPerDay": 10 } }
```

About once a minute it looks in every repository of the factory, and adds each issue once, oldest first. It needs to read
the issues and who may write to the repository. For that it uses `GH_TOKEN` or `GITHUB_TOKEN`, or else the login of the
GitHub CLI (`gh auth login`).

That is one kind of work, and it goes through the whole blueprint. To give bugs, chores or anything else a label, a stage to start at
and a daily limit of their own, add [automations](FACTORY.md#each-kind-of-work-with-its-own-start) to the factory. You can use them with
this label or without it, and leave `label` out if you only want them.

It writes nothing to GitHub unless you also name labels that show how a task is going:

```json
"sources": {
  "github": {
    "label": "your-label",
    "statusLabels": { "started": "in progress", "needsYou": "needs me", "inReview": "in review", "done": "done" }
  }
}
```

An issue then has the label for its task's newest status, and Kiln touches no other label. Leave out the ones you don't
want. `needsYou` also covers a task that failed or is stuck, and a cancelled or rejected task takes its label away.
`inReview` is for a task with an open pull request. `done` is for one whose pull request was merged, or that ended without one. This needs write access to issues. When GitHub is down, tasks carry on and
the newest status is sent later.

The Tasks page shows how much of `newTasksPerDay` is used by each kind of work, such as *3 of 10*, and once it is reached, when the next issue can
come in. Each one counts for 24 hours from when it was added, so there is no fixed time of day when the count starts again. Only
issues that Kiln took in itself count, not tasks that you add. To change the limit, edit `config.json` and restart Kiln. An
automation has its limit in its own file, which needs no restart.

The Automations page shows whether that works, how many issues wait because `newTasksPerDay` is reached, and which ones were
skipped, why, and what you can do about it:

- The author can't write to the repository. An issue tells an agent what to do, so it must come from someone who could
  change the code anyway. Issues that a bot wrote are skipped too, unless an automation
  [names that bot](FACTORY.md#issues-that-tools-write).
- A tool reported the same finding before. The reason links to the task that is about it.
- It says "Blocked by #12", and there is no such issue.
- It is part of issues that wait for each other. The reason names the whole loop.

Kiln looks at these again every few minutes. An issue that is blocked by another one is not skipped. It
[waits in Kiln](#when-a-task-waits-for-another-one).

**Pause** on that page stops one kind of work until you resume it, also when Kiln restarts. No new issue becomes a task, and tasks that
haven't started wait. Those that have started go on, and so do the tickets of a plan that you approved, which has a pause of its own.
The issues stay with their kind, so none of them goes to another one meanwhile.

An issue gets one task, ever. Closing it, or taking the label off and putting it back, doesn't start another.

To add a source, implement `Source` in [`src/sources/source.ts`](src/sources/source.ts), and turn it on in
`src/sources/index.ts`. `test/sources/intake.test.ts` runs the same tests on every source.

## Reviewing a pull request

Kiln can also read a pull request that somebody else wrote. Its agents write the comments, you decide which
of them go on GitHub, and Kiln posts those as one review. Nothing is there before you agree.

First tell the factory how to review, with an [automation and a stage for it](FACTORY.md#reviewing-somebody-elses-pull-request).
Then about once a minute Kiln takes in the open pull requests of the factory's repositories that ask for your review **by name**. "You" is whoever
the GitHub login belongs to. Requests to a team count only when the automation names the team.

- A draft waits until it is ready.
- Your own pull requests, and those that Kiln opened, are left alone.
- One whose author can't write to the repository is skipped, because agents run its code. The Automations page says so.
- Your own work goes first. A review request starts when no other new task waits for a place.

You can also hand one over by its link, on the New task page or with a command. That works for any open pull request in a repository of
the factory: your own, a draft, or one from somebody who can't write there. It doesn't count towards the daily limit.

```sh
kiln2 add https://github.com/your-name/your-repo/pull/12
```

### Posting the review

The task's page and the Inbox show what the pull request does, and each comment under the code that it is about. You can rewrite a
comment, untick it, and change the words that the review begins with. Then there are three ways on:

- **Post as you** puts it all on GitHub at once, under your login. Below your words it says that the review comes from Kiln. Kiln only comments:
  it never approves a pull request, and never asks for changes.
- **Post nothing** ends the task. That is also how a review without findings ends, when you don't want to say so.
- **Look again** has Kiln review the newest code with your note. It is told which comments you dropped or rewrote.

When new commits came in while you read, the page says so, and Kiln posts only after you have seen that. The comments then stay on
the code that was read. When GitHub refuses the review, nothing was posted, and you can change it and try again.

Your GitHub token needs write access to pull requests for this, as it does for opening them. A review stage without
an [approval to post](FACTORY.md#posting-the-review) never posts anything, and its task ends with what it says.

### When it ends by itself

The task ends by itself when the pull request is merged or closed. One that Kiln took in also ends when it doesn't ask for your review any
more, because the request was withdrawn or you reviewed it on GitHub. Kiln never pushes to it, and never merges or closes it. Agents can't
push at all.

### Reviewing again

When the author asks for your review again on GitHub, Kiln goes on in the same task. New commits alone start nothing. Its link starts
another review too, once the last one has ended.

The agents are told what changed since the last review, and every comment that you made on the pull request before, with the answers to
it. That includes the ones that you wrote on GitHub yourself, also when this is Kiln's first look. They must not repeat any, and the
page shows for each comment on a line whether it was dealt with or is still open. What you left out last time isn't suggested again either.

When the history was rewritten, for example by a rebase, nothing shows what is new. Kiln then reviews all of it.

Another review follows the factory as it is now. It doesn't count towards the daily limit, and a paused kind of work starts none.

## Testing dependency updates

Kiln can test the pull requests that a bot such as Dependabot or Renovate opens. It runs the repository's own checks with the
update, and shows what the update itself breaks. Turn it on with an
[automation that names the bot](FACTORY.md#testing-dependency-updates).

1. Kiln merges the update with the newest code of the branch that it goes into, in its own copy. It then runs the repository's `setup` and `checks`.
2. When something fails, Kiln runs the same without the update.

| The task's page says | What it means |
| -------------------- | ------------- |
| Passes | It passes with the update. |
| Broken by the update | It fails with the update, and passes without it. |
| Fails without it too | It was broken already, so the update isn't blamed. |
| Can't tell why it fails | It fails with the update. Without it, the repository's setup fails, so there is nothing to compare with. |

- **Everything runs in the sandbox**, with only the websites that you allowed for the repository. That includes the install scripts
  of the new version.
- **New commits** start the checks again in the same task. When they come while the checks run, those stop first. An update that you ended
  yourself stays ended.
- **When the bot replaces an update** with a newer one, it closes the old pull request. That ends the old task, and the new pull request gets its own.
- **An update that conflicts** is compared with the older code that it was made for, and the page says so.
- **A check that sometimes fails** can be blamed on the update. The page shows what it printed both times.
- A draft waits until it is ready.

Kiln only reports. It never merges, closes or pushes to these pull requests, and writes nothing on GitHub. The checks need no agent, so they
go on while a limit of your Claude plan is reached. Testing again doesn't count towards the daily limit.

### The verdict

When the automation has a [`stage`](FACTORY.md#testing-dependency-updates), an agent then reads the release notes and looks at how your code uses each
package. The task waits in your Inbox with one verdict for the whole pull request, however many packages it updates:

| Verdict | What it means | What you get |
| ------- | ------------- | ------------ |
| Safe to merge | It can be merged as it is. | All of these together are one entry in the Inbox. |
| Needs a fix | Your own code has to change first. | The places to change, and a prompt to copy for your own coding agent. |
| Hold | It shouldn't be merged now, or nobody can tell. | The reason. |

- **The checks have the last word.** An update that breaks a check is never called safe, whatever the agent says. The same goes for one that conflicts, and
  for one with a failing check that can't be explained.
- **Missing release notes** are shown as missing. Kiln refuses an answer that says what they have but not where they are. It can't tell whether an agent
  read them correctly.
- **You merge or close it on GitHub.** Kiln notices within about a minute, and the task leaves the Inbox.
- **Put aside** takes it out of the Inbox without that. New commits bring it back with a new verdict.

## Vulnerability reports

Kiln can take in the issues that your scanner files, and find out first whether your code is affected at all. The [ticket-to-pr](examples/ticket-to-pr) example has
[the stages for it](FACTORY.md#vulnerability-reports). It ends in one of three ways:

| How it ends | What you get |
| ----------- | ------------ |
| Not affected | The installed version or the code that shows it. A second agent has tried to prove it wrong, and the task ends only when you agree. |
| Fixed by another pull request | A link to the pull request in which a bot fixes it already, also once you agree. |
| A draft pull request | For a package, the smallest update that fixes it. For your own code, a fix with a test that fails without it. |

- **The task's page and the Inbox** show the answer, with the installed versions, the first version with the fix and the places in your code.
- **Installed versions are checked twice.** Kiln compares what an agent says with your lock files, before the fix and after it.
- **The pull request doesn't say how to attack the old version.** It has a title and a text of its own, which you approve first. What the agents found out stays in Kiln.

## Sonar issues

Kiln can fix the small issues that Sonar finds, once they are GitHub issues. The [ticket-to-pr](examples/ticket-to-pr) example has
[the stages for it](FACTORY.md#sonar-issues).

- **One draft pull request can fix several issues,** when they are about the same rule in the same repository. You choose how many. The task's page shows for
  each issue whether it was fixed and in which pull request.
- **Your checks have to pass before and after.** When they fail already, Kiln changes nothing and says so. It refuses a fix that changes a test.
- **Hiding a finding isn't a fix.** Kiln refuses a change to Sonar's settings, a disabled rule and a `NOSONAR` comment.
- **Not every finding is worth a change.** An agent says why, and the task ends as "Not worth a change" only when you agree.

## Work at set times

A schedule starts a task by itself, for example each Monday at 7:00. You [write it in the factory](FACTORY.md#work-at-set-times), with its times, the stage
where it begins and what to do.

- **The Automations page** shows when each one runs next, in your time zone. *Run now* starts it at once, and changes nothing about its times.
- **Kiln has to be running.** If your computer was off or asleep, a schedule runs once when Kiln is back, not once for every time it missed.
- **It never runs twice at the same time.** When the last run isn't finished, the next one is left out, and the page says why.

## Upkeep jobs

Kiln can look for work by itself: flaky tests, code that nothing uses, and docs that are no longer true. The [ticket-to-pr](examples/ticket-to-pr) example has
[a job for each](FACTORY.md#upkeep-jobs), turned off until you want it.

- **Each job ends in a list.** You tick what is worth doing, and each ticked item becomes a task.
- **What you leave unticked** isn't suggested again.
- **A job that finds nothing** doesn't come to your Inbox.
- **Flaky tests are shown by runs, not by an opinion.** Kiln runs your checks five times on the same code. Only a check that ended differently counts.

## Adding a markdown file

A ticket in a markdown file, such as those Matt Pocock's `to-tickets` skill writes, becomes a task from the New task page
or from the command line while Kiln runs:

```bash
node packages/kiln-2/dist/cli.js add .scratch/export/issues/01-fix-export.md --repo your-name/your-repo
```

- The title comes from the front matter, else from the first `#` heading, else from the file's name. Agents get the whole
  file.
- The same file makes one task. Kiln knows it by its repository, name and title. When its ticket wasn't ready, change the
  file and add it again, and Kiln checks it again.
- A file that is "Blocked by" other files [waits for their tasks](#when-a-task-waits-for-another-one). It can name them by file
  name, title or number, such as `01`. Add the first ones first: a file is refused when Kiln has no task for what it names,
  because nothing would tell Kiln when that is done. `#12` and `owner/repo#12` stand for the task of a GitHub issue. "None" is fine.
- Numbers start again with every set of files, so `01` means a task that isn't over, or else the newest. Write the file name to be sure.

## Adding a folder of tickets

Tickets that belong together, such as those Matt Pocock's `to-tickets` skill writes for one feature, can go in as one *plan*:

```bash
node packages/kiln-2/dist/cli.js add .scratch/export --repo your-name/your-repo
```

You can also pick the folder on the New task page. Kiln reads the tickets and saves them, and nothing starts before
[you approve the plan](#approving-a-plan). The Tasks page lists your plans.

- Kiln reads the markdown files at the top of the folder, and those in a folder named `issues` or `tickets` inside it.
- A ticket has a number in front of its name, such as `01-set-up.md`, or a "Blocked by" line. Other files, and always `spec.md` and
  `prd.md`, are left out, and the page names them. The plan gets its name from the spec's title, or else from the folder.
- The files can be in any order. "Blocked by: 01" always means the file in the same folder, never one of an older set. For something
  outside it, write the name of the file, its title, or an issue such as `#12`. Kiln needs a task for it.
- A ticket can name several, with a remark for each: "Blocked by: 01 (date words, chips) and 03". Kiln takes nothing in the brackets
  for a blocker, unless they go on with "and" or a comma, as in "02 (and 01)".
- [The order must be clear](#when-the-order-of-a-plan-isnt-clear) before a plan can start.
- A ticket can be [for another repository](#tickets-for-several-repositories) than the one you chose.
- Add the folder again after you changed files. Kiln knows the plan by its tickets and takes over what they say now. A ticket is
  only ever in one plan. Once you approved a plan, Kiln [asks before
  it takes over changes](#when-a-plan-changes).

### Tickets for several repositories

One plan can change several repositories, such as an API and the web page that calls it. A ticket says which one it is for on a line of its own,
and otherwise it is for the one you chose with `--repo`:

```markdown
# Show partial refunds

**Repo:** your-name/web
**Blocked by:** 01
```

- The factory must list every one of these repositories. The name without its owner is enough when only one matches.
- Each task gets its branch and its pull request in its own repository. A ticket can wait for the merge of one in another repository.
- `#12` means an issue in the ticket's own repository. Write `your-name/api#12` for another one.
- The plan can't start with a ticket that names two repositories, or one that the factory doesn't list. The page says which. Split the first
  kind into one ticket for each repository, with the second blocked by the first.
- A ticket that you move to another repository while the plan runs is a new one, and the old one is taken out.
- An agent can read the other repositories of its plan, for example to see what a new endpoint answers. It can only change its own: the others are
  read-only in its sandbox. They are as they were on their main branch when the task began, so they have everything that it waited for. The task's
  **History** tab says which ones, and at which commit. A task whose plan has one repository sees no other. The check of tickets before the
  start doesn't see them either.
- A merge isn't a release: if the web page needs the API to be deployed first, [say so in its ticket](#when-a-ticket-needs-a-release).

A single file that you add can have such a line too. For GitHub, a sub-issue is for the repository that it is in.

### When a ticket needs a release

Some work can't start from a merge alone: it needs a package that is published, or a service that is deployed. Such a ticket says that on a line of
its own, next to what else blocks it:

```markdown
# Show partial refunds

**Repo:** your-name/web
**Blocked by:** 02
**Needs release of:** 01
```

- `Blocked by: release of 01` means the same. In a GitHub issue, write numbers such as `#12`.
- Once that ticket is merged, the plan asks in your Inbox whether its release is out. Kiln can't see releases, so it waits for as long as you don't say so.
  Only the tickets that need the release are held.
- One answer is enough for every ticket that needs this release, also in other plans that run.
- You can add the version, such as `1.4.0`. The agents of those tickets are told what was released, and the version when you gave one.
- The drawing on the plan's page shows such a wait as a dotted line, and the list of tickets says "Waits for the release of".
- You can't take the answer back, because agents may have started.

This is only for tickets of a plan. A single ticket waits for the merge and doesn't ask.

### Handing over a GitHub issue with sub-issues

An issue with your `label` that has sub-issues is a plan too. Kiln builds the sub-issues and never the issue itself.

- The sub-issues don't need the label. One that has it doesn't start on its own while its parent has it too.
- Put the label on last. Without any sub-issue yet, Kiln takes the issue for a single task.
- The order comes from GitHub's own "Blocked by" links, and from "Blocked by #12" in the text. A sub-issue with neither says nothing about
  order, so you are asked, as for a file.
- A sub-issue can be in another repository of the factory. It becomes a task there.
- The plan can't start with a sub-issue that Kiln must not build. The page names it and the reason: its repository isn't in the factory,
  its author can't write to the repository, or it has sub-issues of its own.
- Sub-issues that are closed already are left out.
- Kiln looks at the issues about once a minute. Before you approve the plan, it takes over any change. After that, it
  [asks you first](#when-a-plan-changes). When you close a sub-issue as completed before work on it began, that is a change too.
- With `statusLabels`, each sub-issue shows how its task is going, and the parent how the whole plan is going. Kiln never closes the parent.
- To take back a plan that hasn't started, take the label off the parent or close it. A plan that is over can be removed after that.

These tasks don't count towards `newTasksPerDay`, unless the plan [started by itself](#plans-that-start-by-themselves).

### When the order of a plan isn't clear

Kiln never guesses an order. Every ticket has to name what it waits for, or say "Blocked by: None". The whole plan comes to your Inbox when:

- A ticket has no word about it. If it waits for nothing, say so with **Waits for nothing**. Kiln keeps that answer until the file changes.
- A ticket names something that neither the folder nor Kiln has. If that is finished, take it out of the file.
- A ticket waits for a task outside the plan that was rejected or cancelled.
- Tickets wait for each other. The loop is named.

**Copy prompt** gives you a text for the Claude that writes your tickets, with every point to fix. After that, **Check again** reads the files
once more. That needs a plan that was added with `kiln2 add`, because a browser doesn't tell Kiln where a folder is. For a plan from the
New task page, add the folder again. A plan from GitHub follows by itself once the issues are changed.

### Approving a plan

A plan with a clear order asks in your Inbox whether it may start. Its page shows:

- **What runs when**: a drawing with one column for each step. Tickets in a column can run side by side, and a line leads from each ticket to
  the ones that wait for it. A dashed box is work outside the plan. On a phone, the list of tickets has the same steps.
- **For each ticket**, what it waits for and the words in its file that say so, or that you said it waits for nothing.

**Approve and start** makes a task from every ticket. Those that wait for nothing start at once, up to `tasksAtOnce`. The others are *Blocked*
and start as [any such task does](#when-a-task-waits-for-another-one). They don't count towards `newTasksPerDay`, because you started
them. A ticket that Kiln already has as a task keeps that task. You still approve each task's work and merge each pull request.

**Not now** takes the plan out of the Inbox. You can approve it later on its page.

If the plan changed after you opened its page, Kiln refuses the approval and asks you to look again.

#### Plans that start by themselves

You can let small, clear plans start without your approval. This is off until you say, for each source, how many tickets such a plan may have:

```json
"sources": { "github": { "label": "your-label", "startPlansUpTo": 5 }, "folders": { "startPlansUpTo": 8 } }
```

`github` is for issues with sub-issues, whichever automation found them. `folders` is for the markdown tickets that you add. You still approve
each task's work and merge each pull request.

A plan asks you as before, and its page says why, when:

- Its order isn't clear, or you filled in a part of it with **Waits for nothing**.
- It has more tickets than you allowed.
- You pressed **Not now** or **Check the tickets first**. Then it goes on asking, also after its tickets change.
- For GitHub, its tasks would go over `newTasksPerDay`, or its kind of work is paused or turned off.
- It was already waiting for you when you turned this on, and hasn't changed since.

A folder starts as soon as you add it. An issue starts once its sub-issues haven't changed for two minutes, so that Kiln doesn't start a plan that
is still being written. Until then its page has **Not now** and **Start now**.

The Inbox lists each plan that started by itself until you press **OK**, and the plan's page says so under *What happened*. Nobody chose to start
these tasks, so those from GitHub count towards `newTasksPerDay`, and they wait when you pause their kind of work. Such a plan has no spending
limit until you set one on its page. When its tickets change later, Kiln [asks you](#when-a-plan-changes) as for any plan.

#### Checking the tickets first

A ticket that lacks something would otherwise only come to light when its task starts, which can be days later for one that waits. With
**Check the tickets first**, an agent reads each ticket now, and the plan lists what is missing.

- Kiln uses the stage that would check the ticket in its task. The button is there only when
  [the workflow starts with such a stage](FACTORY.md#checking-the-ticket).
- Each agent also gets the tickets that come right before its own, so it doesn't miss what those are going to add.
- It takes one agent for each ticket, in the `tasksAtOnce` places that tasks leave free, and uses some of your Claude plan. No task is made.
- When tickets aren't ready, **Copy prompt** gives you a text for the Claude that writes them. Once a file has changed, its ticket and those that
  wait directly for it can be checked again. The others keep their result.
- You can approve the plan anyway. Each task still checks its own ticket when it starts, and asks you if something is missing.

Once a plan is over, you can remove it. Its tasks stay.

### While a plan runs

The plan's page shows the state of every task in the drawing, what waits for you, what happened, and the cost so far. The Tasks page keeps
the tasks of a running plan together, with a count such as "2 of 5 merged". What needs you is also in your Inbox, as for any task.

- **Pause plan** lets agents that work finish their stage, and starts no new one for this plan. Other tasks go on, and so does what needs no
  agent, such as opening a pull request that you approved. **Go on** ends the pause.
- **End plan** asks first. Tasks without a pull request are cancelled for good. Those with one stay open on GitHub, and Kiln goes on with
  them until you merge or close them. What is merged stays merged.
- **A spending limit** pauses the plan once its tasks have cost that many dollars, and asks in your Inbox. The check of its tickets counts
  too. Agents that run by then still finish, so it can cost a little more. Raise or remove the limit to go on. There is no limit unless you set
  one, when you approve the plan or later on its page. Once every task is over, it asks no more. With a Claude plan, dollars are an estimate and not a bill.

All of this survives a restart.

### When a plan changes

You can add, reword, reorder or remove tickets while the plan runs. Change the files, then press **Read the files again** on the plan's page or add the
folder again. For a plan from GitHub, change the issues, and Kiln notices by itself. It shows what is different and asks in your Inbox. Until you answer, the tasks that the changes are about don't start,
and the rest of the plan goes on.

With **Take over the changes**:

- A new ticket becomes a task, and starts once nothing blocks it.
- A task that hasn't started gets the new text and the new order.
- A task that has begun keeps what it was given. The one exception is a task that waits because its ticket isn't ready: that ticket is
  checked again.
- When a file is gone, its task is cancelled, unless work on it has begun.

The order must be [clear](#when-the-order-of-a-plan-isnt-clear) for that, as before. **Leave the plan as it was** drops the changes. A file with a new title is still the
same ticket. One with a new name is another ticket.

When a task is rejected or cancelled, or its pull request is closed without a merge, everything behind it holds, and you get one question for all of it:
go on without it, or cancel what waits for it too.

## When a task waits for another one

A ticket can say that other work has to be done first: a GitHub issue with GitHub's own "Blocked by" link or with
"Blocked by #12" in its text, and a markdown file with "Blocked by: 01". Its task is then *Blocked*, and its page shows what it waits for.
A blocked task takes none of the `tasksAtOnce` places, but it counts towards `newTasksPerDay`.

It starts by itself within about a minute after the last of them is done, from the newest main branch. Done means:

- **Kiln has a task for it**: that task is done, which with a pull request is when it is merged. Closing the issue isn't enough.
- **Kiln has none**, such as for an issue without your label: the issue is closed as completed.

Until it starts, Kiln keeps up with the issue: its title, its text and what blocks it. For a markdown file, change the file and add it again.

It comes to your Inbox instead when waiting is no use:

- The other task was rejected or cancelled, or its pull request was closed without a merge.
- The issue it waits for was closed as not planned or as a duplicate.
- Someone changed the issues so that they wait for each other. The reason names the loop.
- Its own issue was closed, or lost your label.

There you can **start it anyway** or end it. When the reason goes away, for example because someone did the work by hand and closed the
issue as completed, the task goes on by itself.

## What a task took

When a task ends, Kiln saves one record of it, also when it was rejected or cancelled, or failed. The *Run* card in the task's *History*
tab shows it, and a script finds it as `record` at `/api/tasks/1`:

- **Time** since the task was added. Between two reviews of the same pull request, no time counts.
- **Agents worked**: the time of all agents, added up, so it can be more than the task took.
- **Waited for you**: while it had a question, an approval or a problem for you, and while its pull request waited for you, also for your merge.
- **You stepped in**: approvals, questions, help for a task that was stuck or failed, and work that you sent back, each counted on its own.
  A ticket that wasn't ready counts as a question, and taking over a pull request as help. Merging doesn't count.
- **Work went back**: how often a stage had to do its work again, because of you, a check, a later stage or news on the main branch.
- **Cost**, as Claude Code reports it. Nobody knows what an agent cost that was stopped halfway, so the card says when some of it is missing.

Tasks that ended before Kiln kept records get one when it starts. When a failed task is tried again, or a finished review starts
again, the record goes away until the task ends once more. The new one has everything since the task was added.

When a pull request is merged or closed, the *On GitHub* part of the *Result* tab shows how long it was open too. A script finds that as `outcome`
in the last entries of the task's history. Kiln doesn't follow the pull request of a task that you ended, so there is nothing for those.

## Next to today's Kiln

It can run next to today's Kiln. The two share no code and no data:

|                 | Today's Kiln                | Kiln 2.0                      |
| --------------- | --------------------------- | ----------------------------- |
| Command         | `kiln`                      | `kiln2`                       |
| Home folder     | `~/.kiln` or `$KILN_HOME`   | `~/.kiln2` or `$KILN2_HOME`   |
| Port            | 4100                        | 4200                          |
| Branch prefix   | `kiln/` or the issue key    | `kiln2/`                      |

Node.js >= 22.13, for its built-in SQLite. Node 22 prints a warning that SQLite is experimental.

## The page's parts

The page is built from [shadcn/ui](https://ui.shadcn.com) parts, which are in `ui/components/ui/`. Use those instead of the
browser's own select, checkbox, fold-out or dialog, which look different in each browser and ignore the theme. A test checks
this. To add a part, run `npx shadcn@latest add <name>` in `packages/kiln-2`. Icons come from `lucide-react`.

## Themes

The page uses Tailwind. Each file in `ui/themes/` is one theme and shows up in the theme picker under its
file name. To add one, copy a file, rename its `[data-theme='…']`, and change the values. Tests check that it sets every
value and that text is readable on it. Components use the named values, such as `bg-card`, and never a fixed color.
