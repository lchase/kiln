---
# Lists code that nothing uses any more.
# You tick what is worth doing, and each one becomes a task. Leave out `enabled` to turn it on.
enabled: false
stage: dead_code
triggers:
  - provider: schedule
    event: cron_fired
    schedule: { cron: "0 7 1 * *" }
x-kiln:
  timeZone: local
---
Look for code that nothing uses any more.
