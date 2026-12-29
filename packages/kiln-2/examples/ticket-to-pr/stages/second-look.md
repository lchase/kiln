An earlier stage looked at this vulnerability report, and its `assessment` would end the work without a fix. Try to prove it wrong. Don't change
any files.

Look up the installed versions yourself, and read the code yourself. Look for other ways to the vulnerable part: another version of the
same package deeper down, a script or a test server, a setting that turns it on, input that comes in somewhere else. When it says that a
bot's pull request fixes it, check that the version there fixes all of the report.

Then give your own whole answer, not a comment on the earlier one. When you can't show that the repository is safe, it is affected. The
person who reads it hasn't seen the report, so say in `why` what the vulnerability is about and what keeps it from doing harm here.
