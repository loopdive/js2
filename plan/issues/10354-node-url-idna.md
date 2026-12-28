---
id: 10354
title: "Compile international domain names with Node’s URL module"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: m
feasibility: high
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8802, 9468, 9351]
# 2026-12-28. One generated entry (two lines) for the IDNA binding in the Node runtime table.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# International domain names in node:url

## Implementation Plan

- Keep Node’s public and internal URL modules unchanged. Replace the IDNA
  refusal in their native binding with a compiled implementation of UTS 46.
- Preserve the host parser’s percent decoding, IP address handling and
  forbidden character checks. Share conversions across the domain APIs,
  URL construction and mutation, formatting and the legacy URL parser.
- Compare against Node including non-Latin labels, invalid names, mapping
  and bidirectional text. Run an actual compiled Node program without a host
  URL implementation. Keep the data out of programs that do not need URLs.

## Result

The original `url` and `internal/url` modules still call the URL binding.
It uses the same host parser for URL construction, setters and both domain
conversions. The legacy parser reaches it through `encoding_binding`. The
library builder bundles tr46 6.0.0 and Punycode.js 2.3.1. The mapping table
is JSON data, avoiding thousands of array expressions in the compiler.

Node v24.24.0 uses Ada 4.0.0. It checks text direction in each label and
preserves invalid ACE labels in an all-ASCII host. For example, `xn--a`
remains `xn--a` while `xn--a.é` fails. These answers differ from Node
v25.9.0. Opaque hosts keep their case when formatting with `unicode: true`.

The generated source grows by 232,521 bytes relative to `ea111ca3a8317f`.
Programs using the URL binding, including full HTTP, carry that code.
The loader initializes it on the first conversion that needs it.

## Verification

`tests/issue-10354-node-url-idna.test.ts` runs the public APIs in Wasm and
checks that `path.join` and `events.EventEmitter` omit the tables.
`tests/issue-8802-node-lib-modules.test.ts` covers serialized offsets, URL
setters and the 16 KiB decoded input limit.

On 28 December 2026 the reference was native Node v24.24.0 on macOS arm64.
We compared outputs on inputs from the Node commit in
`scripts/node-tests/pin.json`. The port still runs without ICU. The results
do not count upstream files guarded by `hasIntl` as passed.

A standalone program using `node:url` produced byte-identical output in
Wasm and Node (2,928 lines). Each domain line contains both conversions,
separated by `|`. The inputs were both spellings of the 52 pairs in
`test/fixtures/url-idna.js`, both spellings of the eight pairs in
`test/parallel/test-url-domain-ascii-unicode.js`, 25 extra cases, and all
2,778 input rows of the WPT resources `IdnaTestV2.json`,
`IdnaTestV2-removed.json` and `toascii.json`. Five further lines exercised
the public domain functions and URL construction, setters and formatting.

The generated JavaScript library and native Node agreed on all 896 entries
of `test/fixtures/wpt/url/resources/urltestdata.json` for construction,
serialization and Unicode formatting, including invalid URLs.
