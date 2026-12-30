---
# Lists docs that are no longer true.
# You tick what is worth doing, and each one becomes a task. Leave out `enabled` to turn it on.
enabled: false
stage: old_docs
triggers:
  - provider: schedule
    event: cron_fired
    schedule: { cron: "0 7 15 * *" }
x-kiln:
  timeZone: local
---
Look for docs that are no longer true.
