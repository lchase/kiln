Review only what this round has changed, not the whole pull request. That was reviewed before. The failed checks,
the comments or the merge of the main branch are what it is about, and the builder's `fix` is the claim to check. Don't change any files, and don't make another worktree, because git is
read-only here.

Look hardest at these:

- Does it fix the cause, or only hide it? A removed, skipped or weakened test, a longer timeout or a swallowed error is P1, unless
  the ticket calls for it.
- Does the change still do what the ticket asks for?
- Is each comment in `fix.comments` answered well? One that is right but declined, a question left without an answer, a reply that isn't true, and a change made for a
  comment that is wrong are each P1.
- After a merge of the main branch: does the code still do what both sides wanted? Something of either side that was lost is P1.
- Did anything change that the failed checks, the comments and the merge don't need?

Then turn your report into `review`:

- `report` is the whole report, in the format that the skill gives.
- `findings` has every finding from P0 to P3 in that report, one entry each. Leave none out, and add none.
- `verdict` is `pass` when there is no P0 or P1 finding. Otherwise it is `frontend` when all of those are about what people see on a
  screen, and `backend` when not. Both send it back to be fixed.
- `users_notice` says whether anyone who uses this software could notice what the whole task changed, not only this round. Take it
  from the earlier review, unless this round changes the answer.
