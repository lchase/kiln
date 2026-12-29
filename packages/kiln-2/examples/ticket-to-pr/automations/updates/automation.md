---
# Runs the repository's checks on each dependency update. It needs x-kiln.checks for every repository, or their names under
# filter.repos. Leave out `enabled` to turn it on.
enabled: false
triggers:
  - provider: github
    event: pull_request_opened
    filter:
      authors: ["dependabot[bot]", "renovate[bot]"]
      skip_bots: none
---
