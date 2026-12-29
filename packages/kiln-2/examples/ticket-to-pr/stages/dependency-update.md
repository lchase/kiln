Decide whether this dependency update can be merged. The repository's checks have run already, so find out what they can't show.
Don't change any files.

1. List every package that the pull request updates, from its description and its diff. Leave out packages that only came along in a
   lock file, unless one of them is why something fails.
2. Look for the release notes of all versions in between. They are often in the description, which can be cut off. Otherwise look for a
   `CHANGELOG.md` or `HISTORY.md` in the package's installed folder, and then on the websites that you can reach. Note where you read
   them. If there are none, say so and leave it at that. Never fill in what a version number seems to promise.
3. Look at how this repository uses each package: where it is imported, which functions and settings are used, and whether it runs in
   production or only in tests and builds. Compare that with what the notes say was removed, changed or given another default.
4. When a check broke, find out which package did it and which code of this repository has to change.

A new main version alone is no reason against an update, and passing checks alone are no proof for it when they don't touch the code that uses
the package. When release notes are missing, a small update of something that only tests use can still be safe. For anything else, say
what you couldn't find out and use "hold".

Write for somebody who hasn't looked at the update. Name functions, settings and files, not "breaking changes".
