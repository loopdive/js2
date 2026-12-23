---
id: 8268
title: "Preserve computed method names and key effects in Prepared generators"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8125, 8137, 8159, 8190]
assignee: "ttraenkler/codex"
---

# Computed method names in generators

When a computed property name contains a yield, the method is created
after the generator resumes. Its name string used to cross a helper
boundary even though only the adjacent closure initialization needed it.
Native generator frames cannot hold that string.

Include the single-use name producer in the existing closure region,
including the prefix concatenation for getters and setters. Require the
same private intermediates and single representable exit. Preserve the
order of operations and do not cross a suspension or slot access.

Keep external references to computed keys in the frame. Only recreate a
conversion from a constant. Replaying a fused key conversion can call
user code again when a later helper needs the same property key.

The may-carry query already conservatively accepts object literals and
yield expressions. Return that result before consulting TypeScript.
Contextual typing of a generator method can otherwise recurse into the
yield in its own computed name. The local storage query is unchanged.

## Verification

Compare ordinary methods, generator methods and get/set names with Node.
Check publication timing, a key with observable conversion, and the
negative oracle. Exercise the original ES2015 computed-name tests in
standalone IR with the unmodified harness.
