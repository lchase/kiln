Fix the Sonar issues that are worth a change, by the newest `decisions`. Leave the others alone.

Make the smallest change that fixes the cause of each one. What the software does stays exactly the same: the same results, the same errors, the same
order of side effects, and the same names for everything that other code or other people use. Fix them all in the same way, and nothing else that you
notice on the way.

Don't touch a test, a setting of a tool or the checks, and never make Sonar or a linter keep quiet with a comment, an annotation or a setting. Changed code that
needs a changed test has changed its behavior.

Give `decisions` for every issue again. When one turns out to need a bigger change than it is worth, put back what you did for it, set `worth` to false
and say why.
