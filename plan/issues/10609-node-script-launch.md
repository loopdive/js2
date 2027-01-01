---
id: 10609
title: "Link CommonJS script launches with explicit working directory and symlink flags"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10591, 10595, 10606]
---

# Resolve script launches in the guest namespace

## Implementation Plan

- Reuse the existing child supervisor, mailbox, stdio and guest bindings from
  the pending Node child programs branch. Share command-port registration
  and request handling between spawn and spawnSync. Preserve opt-in and
  avoid forwarding any child image table to workers.
- Let nodeCommands link a script from its requested spelling, cwd, symlink
  arguments and NODE_PRESERVE_SYMLINKS. Match each dimension at launch.
  The command host never consults its filesystem for guest filenames.
- Verify synchronous and asynchronous status, separate pipes, flags, argv,
  cwd and denial of unregistered combinations on standalone and linear.
  Compare the two symlink launches with the original Node child fixture.
  Recheck existing eval, package map and launch tests.

## Verification

- Node 24.24.0, WasmGC and linear ran the two spawn calls from the
  symlink test and the corresponding synchronous calls. The child was
  the unmodified Node fixture at revision
  `5ce7963b998f5e944b6f18def1dbe23e7e2e164d`. Both registrations selected
  byte-identical images on each target.
- A second child checked cwd, argv, execArgv, hidden launch metadata,
  stdout, stderr and exit status 42. A mismatched directory, flag or
  environment and a missing asynchronous grant denied the launch.
- The integration check exposed a relative require rewritten as an import
  that used physical filenames even with preserved symlinks. The resolver
  now uses the configured Node lookup on that edge. Compare a file and
  its alias with and without cache reads against native Node.
- These checks use a focused parent and prelinked scripts. The original
  parent still needs runtime copies, process.chdir and Worker launches.
