Make this bug happen, before anyone fixes it. Follow the steps in the ticket if it has any, and run the software the way its users do
when a test alone wouldn't show it.

Then write the smallest test that fails because of the bug, in the place where the repository keeps such tests. Run it, and see that
it fails for the reason that the ticket gives, not because of a mistake in the test. Change nothing but tests, and don't fix the bug.
The next stage does that.

When you can't make it happen, and something that only a person knows would help, such as a version or a setting, ask for it. If that
doesn't help either, or there is nothing to ask, set `reproduced` to false, say what you tried, and leave no file changed.
