Review this pull request, compared with the commit where it left the branch that it goes into. Its title and description say what
it should do, and are claims to check. Use max mode, with each lens as its own agent, also when the change is small. Don't change
any files, and don't make another worktree, because git is read-only here.

Then turn your report into `comments`:

- `summary` says in two or three sentences what the pull request does. Only the person who asked you sees it.
- `opening` is one or two friendly sentences that the review begins with on GitHub. Don't approve or reject anything there.
- `comments` has every finding from P0 to P2 that the author can act on, one entry each. Leave out what you aren't sure of, unless
  you ask it as a question. It is empty when nothing is wrong.

Write each `text` to the author, as a colleague would: what goes wrong, when, and what would fix it. Name no lens and no severity.
