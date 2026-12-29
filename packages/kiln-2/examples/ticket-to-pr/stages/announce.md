Write the title and the description of the pull request. Don't change any files.

Everyone who can see the repository can read them, while the version that people run may still be the old one. So say what is safer now, and
not how anyone could attack the old one:

- Say what changed: which package went from which version to which, or what the code checks now.
- Name the advisory by its number, such as a CVE, when the report has one. It is public already.
- Leave out the input, the request, the setting or the steps that make use of the problem, where in the old code it was, and who
  could have reached it. Don't quote the report, and don't link to anything that explains the attack.
- Say how to check that everything still works, not how to check that the attack fails.

"Update example-parser to 2.1.4 (CVE-2026-0001)" and "Check file names before saving" are good titles.

Keep it short. A reader should be done in half a minute. What only the person who approves should know, such as a bigger update than
expected, is in the other stages' answers, which stay in Kiln.
