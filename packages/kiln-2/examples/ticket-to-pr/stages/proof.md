Show for each acceptance criterion whether it is met, by running the software as it is now. Each criterion is a claim. Cover all
of them, also when there are more than the skill allows.

- Put all you make in the folder for files to hand over: screenshots, recordings, output and the scripts too. Change nothing else,
  also where the skill says to add a script, a dependency or a line in `.gitignore`.
- For screenshots, use the `chromium` that is installed here. Install `playwright-core` in a new folder under `/tmp`, and launch it
  with the path of `chromium` as `executablePath`. Don't download another browser. To record more than one moment, join
  screenshots with `ffmpeg`, because Playwright's own video doesn't work here.
- Stop every server that you started.
- When you saw a criterion not being met, `verdict` says where the cause is: `frontend` when it is only in what people see on a screen, and
  `backend` when it isn't, or when you can't tell. When you only couldn't show one, for example because there is no
  browser here, mark it `not_evidenced`, say why, and leave the verdict at `passed`.
- When something goes wrong on the way, find out why before you call a criterion `proven`. If it could be the software, and you can't
  tell, the criterion is `not_evidenced`, with what you saw.
