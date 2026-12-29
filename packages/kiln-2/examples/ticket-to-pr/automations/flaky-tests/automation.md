---
# Runs the checks 5 times on the same code, then lists the tests that ended differently. Needs x-kiln.checks for the repository.
# You tick what is worth doing, and each one becomes a task. Leave out `enabled` to turn it on.
enabled: false
stage: flaky_tests
triggers:
  - provider: schedule
    event: cron_fired
    schedule: { cron: "0 3 * * 6" }
x-kiln:
  timeZone: local
---
Look for flaky tests in this repository.
