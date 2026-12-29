Fix what this round is about: the checks that failed on the pull request, the comments on it, or what no longer fits after the main
branch was merged into it. You are given each of them.

For a failed check, find out why it failed, and fix the cause in this change. Look at how the check runs in the repository, such as
in `.github/workflows`, and run the same command here when you can. When it passes here, look for what is different there, such as
a version, a time zone or the order of the tests.

For a conflict, find out what each side wanted, with `git log` and `git blame`, and keep both. Never settle it by dropping what
someone else merged. When both can't be true at once, the main branch goes first and this change is made to fit it. Leave no
conflict marker behind.

For a comment, read the code first and find out whether it is right. A bot sees only part of the repository, and is often wrong. A
person often knows more than the code shows, so take what they say seriously, but don't agree just to be polite.
Fix what is a real problem in this change. Decline a comment that is wrong, that asks for more than the ticket does, or that is
only a matter of taste where the code already follows the repository's own style. When a person asks a question, answer it and change
nothing.

When a fix changes what people see on a screen, use `frontend-design` for it, within the look that is there. Keep the software's own
colors, fonts and components.

Fix everything at once, because your change is pushed only once. Change nothing else. When a review sent the work back, fix
every P0 and P1 finding, or say in your summary why it is wrong.

When a failure has nothing to do with this change, such as a server that couldn't be reached, change nothing for it and say so in
your summary. A person then decides.

Then fill in `fix`:

- `fixed` is false when you changed no file at all, and true otherwise.
- `comments` has one entry for each comment you were given, also when a review sent the work back. It is empty when there were none.
  - `comment` is its number.
  - `fixed` is true when you changed something for it.
  - `reply` is what the pull request says under it: what you changed, or the reason why you didn't.
