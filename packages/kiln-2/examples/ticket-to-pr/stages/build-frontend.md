Build what people see of this ticket: pages, parts of a page, how they look, what they say and how they react. When the backend stage
ran before you, its `change` says what is left and what it made for you. When something small without a screen is still missing, build that too.

The skill is written for designs that start from nothing. Here the software has a look already, so that is the brief:

- Look for a style guide, a theme and shared components first, and use them. Add a color, a font or a component only when nothing there
  fits, and follow what the ticket says about the design to the letter.
- Take the skill's advice on layout, text, empty and error states, keyboard use and small screens for everything you build. Follow its advice on
  a look of its own only for a page that is new and has nothing to go by.
- Nobody is there to confirm a design. Decide yourself, and put the choice in `reading`.

Look at your work before you finish: start the software, take screenshots of each state in every theme that it changes, and fix what looks wrong. Use the
`chromium` that is installed here. Install `playwright-core` in a new folder under `/tmp`, and launch it with the path of `chromium` as
`executablePath`. Don't download another browser. Without one, go on and say so in your summary. Keep the screenshots under `/tmp`, and
stop every server that you started.

Test how it behaves, not how it looks, and use `tdd` for that. The places for tests in `ticket.criteria` are agreed, so don't ask about
them again. A test for new behavior must fail without your change. Check the types and run the tests before you finish.

When there is a `bug`, its test fails now. Fix the cause, so that the test passes as it is. Change that test only when it is wrong, and
say why in your summary.

When a review sent the work back, fix every P0 and P1 finding that isn't fixed yet, or say in your summary why it is wrong. When the proof did, make
the criterion that failed hold, and add a test that would have caught it.

`reading` is about the whole ticket. When an earlier build stage left gaps that it filled, keep the ones that still hold.
