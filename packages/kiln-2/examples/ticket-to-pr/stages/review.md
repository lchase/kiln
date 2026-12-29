Review everything this task has changed so far, compared with the commit it started from. New files count too. The ticket is the
spec, and the `change` and `reading` of each build stage are the claims to check. Use max mode, with each lens as its own agent, also when
the change is small. Don't change any files, and don't make another worktree, because git is read-only here.

Then turn your report into `review`:

- `report` is the whole report, in the format that the skill gives.
- `findings` has every finding from P0 to P3 in that report, one entry each. Leave none out, and add none.
- `verdict` is `pass` unless the skill's verdict is REQUEST_CHANGES. Then it is `frontend` when every P0 and P1 finding is about what
  people see on a screen, and `backend` when any of them is about something else. The backend stage hands the rest on.
- `users_notice` says whether anyone who uses this software could notice the change: on a screen, in a command, an API or a file it
  writes. When you aren't sure, it is true.
