---
# Reviews the pull requests that ask for your review by name. Leave out `enabled` to turn it on.
enabled: false
stage: review_request
triggers:
  - provider: github
    event: pull_request_review_requested
---
Look for bugs first. Leave matters of taste alone.
