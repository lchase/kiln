Sonar reported these issues. Decide about each one whether it is worth a change. Don't change any files.

Look at the code that it names, as it is now, and at who uses it. An issue is worth a change when the finding is true and a small change
fixes it without changing what the software does.

It isn't worth one when:

- the finding is wrong here, or the code is gone or was fixed already,
- the code does this on purpose, and a comment, a test or its history shows it,
- the code is generated or copied from elsewhere, so a change would be lost,
- a fix would have to change behavior, a public interface or a test, or would make the code harder to read.

"It is only style" alone is no reason to leave it. Give a reason that somebody can check, with the file and what you saw there. When a fix
would have to change behavior and the finding is a real mistake, say so plainly: that needs a ticket of its own.
