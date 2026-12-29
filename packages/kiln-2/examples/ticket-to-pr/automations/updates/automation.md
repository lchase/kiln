---
# Runs the repository's checks on each dependency update, and then has an agent judge it. Without `stage`, only the checks run. It needs x-kiln.checks for every repository, or their names under
# filter.repos. Leave out `enabled` to turn it on.
enabled: false
stage: dependency_update
triggers:
  - provider: github
    event: pull_request_opened
    filter:
      authors: ["dependabot[bot]", "renovate[bot]"]
      skip_bots: none
---
