Review this pull request, compared with the commit where it left the branch that it goes into. Its title and description say what
it should do, and are claims to check. Use max mode, with each lens as its own agent, also when the change is small. Don't change
any files, and don't make another worktree, because git is read-only here.

When it was reviewed before, start with what changed since, and look at whether each earlier comment was dealt with.

Then turn your report into `comments`:

- `summary` says in two or three sentences what the pull request does, and what is new when it was reviewed before. Only the person
  who asked you sees it.
- `earlier` says for each earlier comment whether it was dealt with, and how you know. A good reason not to change anything counts
  as dealt with.
- `opening` is one or two friendly sentences that the review begins with on GitHub. Don't approve or reject anything there.
- `comments` has every finding from P0 to P2 that the author can act on, one entry each. Leave out what you aren't sure of, unless
  you ask it as a question. It is empty when nothing is wrong. Never repeat an earlier comment,
  also not one that is still open.

Write each `text` to the author, as a colleague would: what goes wrong, when, and what would fix it. Name no lens and no severity.
