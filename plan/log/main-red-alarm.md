# Main-red alarm thread

The pull request of this branch is a mailbox and is never merged. `.github/workflows/main-red-alarm.yml` writes a
comment there when a workflow turns red on `main` (#10391). One Claude cloud session subscribes to it and hands each
alarm to a subagent.
