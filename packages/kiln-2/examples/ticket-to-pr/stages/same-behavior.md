This change should fix Sonar issues without changing what the software does. Find out whether that is true. Don't change any files.

- Read each changed line together with what it was. Look for differences in results, errors, empty and missing values, the order of things, timing,
  and in names that others use. Passing checks only show what they test.
- For each issue that `decisions` calls worth a change, see whether what the rule is about is gone from the place that the issue names.
- Look for anything in the change that no issue asked for.

`verdict` is `changes` when any of these has to be put right before a merge. Leave matters of taste out.
