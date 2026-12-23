---
id: 8189
title: "Recognize Script targets in Annex B eval and destructuring assignments"
status: done
created: 2026-12-20
updated: 2026-12-20
completed: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [8042, 8113, 8143]
assignee: "ttraenkler/codex"
---

# Recognize existing and implicit Script binding targets

A Script block function can own the global property shared with eval, but
declaration names are not references. The conflict check accepted only var
declaration names. The same Script property analysis discovered implicit
globals written by simple assignments but missed assignment pattern leaves.

## Implementation Plan

- Check declaration ownership for Annex B functions. Keep the exclusion
  for eval function declarations that redefine a global property.
- Recognize pattern and iteration targets with the existing write classifier.
  Keep name, symbol, dynamic scope and source checks, then use the existing
  Script reference machinery for strict errors and sloppy property creation.

## Acceptance Criteria

- Verify active and inactive block copies, descriptor and function identity,
  getter order, shadowing, strict failure, array and iteration targets.
- On the 306 previously failing files at d60b7d78, 16 ES5 and 48 ES2015
  move from compile error to verified standalone IR pass under the 10 s
  deadline. The other 242 remain compile errors.
- Compare previously passing files across editions on both compilers.
