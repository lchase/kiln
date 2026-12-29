---
# Finds out whether a reported vulnerability affects the repository, and fixes it when it does. Name the tool that files the issues under
# trustedBots, or take that out when only people do. Leave out `enabled` to turn it on.
enabled: false
stage: vulnerability
triggers:
  - provider: github
    event: issue_labeled
    filter:
      labels: [vulnerability]
x-kiln:
  trustedBots: ["your-scanner[bot]"]
---
This is about a vulnerability that may still work in the version that people run. So never explain how to attack it in anything that ends up on GitHub:
code, comments, names of tests, and replies on the pull request. Outputs that stay in Kiln can say it plainly.
