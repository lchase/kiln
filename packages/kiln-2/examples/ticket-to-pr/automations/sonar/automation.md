---
# Fixes small issues that Sonar found, in one pull request for up to `sameRule` issues of the same rule. Needs x-kiln.checks for the repository. Name the tool that files the
# issues under trustedBots, or take that out when only people do. Leave out `enabled` to turn it on.
enabled: false
stage: code_smells
triggers:
  - provider: github
    event: issue_labeled
    filter:
      labels: [sonar]
x-kiln:
  sameRule: 5
  trustedBots: ["your-scanner[bot]"]
---
These are small fixes that change no behavior. Turning off a rule isn't a fix, and neither is a comment that hides the finding.
