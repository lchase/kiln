Find out why each check failed, and fix the cause in this change. Look at how the check runs in the repository, such as in
`.github/workflows`, and run the same command here when you can. When it passes here, look for what is different there, such as
a version, a time zone or the order of the tests.

Fix all of them at once, because your change is pushed only once. Change nothing else. When a review sent the work back, fix
every P0 and P1 finding, or say in your summary why it is wrong.

When a failure has nothing to do with this change, such as a server that couldn't be reached, leave the files as they are, set
`fixed` to false and say so in your summary. A person then decides.
