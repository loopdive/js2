---
id: 7659
title: "Share the UTF-16 whitespace scan used by Number and BigInt parsing"
status: done
created: 2026-11-28
completed: 2026-11-28
priority: high
feasibility: easy
task_type: implementation
goal: ir-full-coverage
es_edition: ES5
related: [7517, 7561]
---

Number and BigInt conversion both scan a flattened string from each end before parsing its digits. Extract the existing trim-bounds operation from the experimental string-method implementation and remove both inline copies. The caller supplies the data-array type and local indices, so substring views keep their absolute offsets and the two conversions retain their own empty-input and invalid-input behavior.
