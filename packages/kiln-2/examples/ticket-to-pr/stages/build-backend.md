Build the part of the ticket that nobody looks at: logic, data, commands, APIs, settings and documents. What people see on a screen is
for the frontend stage, which can come after this one. Where the ticket has both, build and test what the screen needs first, and leave
the screen itself alone. All checks still have to pass without it.

Build it with tests. The places for tests in `ticket.criteria` are agreed, so don't ask about them again. A test for new behavior must
fail without your change.

When there is a `bug`, its test fails now. Fix all of it here, also the part on the screen, so that the test passes as it is. Change
that test only when it is wrong, and say why in your summary.

When a review sent the work back, fix every P0 and P1 finding, or say in your summary why it is wrong. When the proof did, make
the criterion that failed hold, and add a test that would have caught it. Leave what is only about the screen to the frontend stage.
When it came back because the main branch was merged into it, make everything fit again here, the screen too.

Then fill in `change` and `reading`:

- `frontend_left` is true when the frontend stage still has something to do: a part of the ticket, a finding, or a note from the person
  this work is for. Say in `summary` what that is, and what you made for it to use. When nothing here is for you, change nothing and
  hand it on like that.
- `reading` is about the whole ticket. When an earlier build stage left gaps that it filled, keep the ones that still hold.
