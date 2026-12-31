---
id: 9957
title: "Limit publication authority and identify registry inputs"
status: in-review
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: bugfix
area: ci
goal: npm-library-support
related: [3516]
---

# Registry release controls

The compiler review found a workflow-wide OIDC grant, floating actions
and tool versions, and no link between the measured npm archive and the
bytes sent to the registry.

## Implementation Plan

Keep the existing independent registry jobs in publish-npm.yml. Share
pinned steps through YAML anchors. Move previews into a read-only job.
Require successful version checks for previews, manual recovery and
tagged releases. Keep release-only preparation before sealing the main
npm archive. Reuse the JSR budget file list for a sorted manifest hash.
Record versions, inputs and status without exposing credentials. Test
the real version guard with matching and mismatched fixtures, check
the dry-run grant, and run offline packaging without publishing.
