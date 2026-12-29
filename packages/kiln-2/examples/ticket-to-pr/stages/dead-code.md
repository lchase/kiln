Look for code in this repository that nothing uses any more. Don't change any files.

Look at functions, files, exports, settings and dependencies. Search the whole repository for each one before you list it, also its scripts, tests, configuration
and docs, and look for its name in texts, because it can be called by name.

- Something that only its own tests use is dead. Its tests go with it.
- Leave out what people outside the repository may use, such as the public interface of a package, unless it is marked as old and the time it was kept for is over.
- Leave out what a framework finds by its name or its place, and code that was added in the last weeks and may be waiting for its other half.
- When you aren't sure, leave it out. A short list that is right is worth more than a long one.

Each ticket says where you searched and what you found. Its acceptance criteria say what is gone, and that the checks still pass.
