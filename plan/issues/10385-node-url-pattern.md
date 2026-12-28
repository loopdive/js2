---
id: 10385
title: "Run Node's URLPattern constructors and route matching in WebAssembly"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: m
feasibility: hard
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9087, 10354, 10373]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# URLPattern in Node programs

On 2026-12-28 at `e86bbc419395c3`, Node's `url` and `internal/url` both
take `URLPattern` from the `url_pattern` binding. The binding only reports
the constructor as missing. Node v24.24.0 also exposes it on the global
object. The pin contains three dedicated parallel tests and 369 cases in
`test/fixtures/wpt/urlpattern/resources/urlpatterntestdata.json`.

## Implementation Plan

- Read the pinned Node binding and the [URL Pattern Standard](https://urlpattern.spec.whatwg.org/).
  Check overloads, property access order, exceptions and result shapes
  against the pinned executable.
- Implement the missing binding under `scripts/node-lib/runtime/bindings`.
  Reuse the port's URL parsing and canonicalization. Compile patterns to
  regular expressions in the guest. Keep the existing Node JavaScript
  modules and expose the same constructor to CommonJS globals.
- Keep the new implementation out of programs that do not ask for it.
  Regenerate the shipped library and check the size of unaffected programs.
- Compare construction, getters, captures, execution and tests against
  Node v24.24.0 on the full pinned fixture. Cover failures, receiver
  checks, relative inputs, escapes, named groups and modifiers in tests.
  Run actual compiled programs, including the public module import.
  Report remaining differences and keep unverified behavior visible.

## Result

The public module, the CommonJS environment, programs for Node and WASI
commands obtain the constructor from Node's own modules. The binding
tokenizes the constructor string, compiles the eight component matchers
and reuses the existing URL binding for canonicalization. Matching runs
in the Wasm guest with no host URLPattern import. It preserves the input
dictionary, exposes absent captures as own properties with value
`undefined` and propagates exceptions from the caller's getters.

On 2026-12-28 the generated library grew by 22,499 bytes relative to
`e86bbc419395c3`. Its new records contain the matcher modules. The
constructor previously selected a short stub. It now also selects the
URL parser. The library source selected for `URL`, `URLSearchParams`,
`domainToASCII`, `events.EventEmitter`, `path.join`, `buffer.Buffer` and
`http.createServer` was byte-identical before and after the change.

## Verification

`tests/issue-10385-node-url-pattern.test.ts` covers the shipped library,
the platform global, module identity, user exceptions, brand checks,
captures, names, base URLs, case folding, shadowing and the WASI path.
The WASI command also runs under native Node.

For the differential test we took the 369 entries in
`test/fixtures/wpt/urlpattern/resources/urlpatterntestdata.json` from the
commit in `scripts/node-tests/pin.json`. For each entry the program passed
`pattern` to the constructor and `inputs` to both `test` and `exec`. It
printed the nine getters, the boolean and the result including captures,
or the error name, code and message. The reference was Node v24.24.0 on
macOS arm64. This measures agreement with the pinned executable even
where Node and a WPT expectation differ.

The separate WPT script for `hasRegExpGroups` passed all 56 assertions
in the compiled module. The three original parallel test files for
`URLPattern` finished successfully in the JavaScript library harness.
All 78 existing tests in the Node bindings and globals suites passed,
as did type checking and the generated library check.

The compiled program agreed byte for byte on 366 of 369 entries.
Cases 152, 153 and 154 (zero-based) need the international hostname
support in [#10141](https://github.com/loopdive/js2/pull/10141).
In a second compilation we used that PR's URL and IDNA bindings, with
no other change. All 369 entries then agreed, including the 44 rejected
patterns. This PR leaves IDNA in its own change.

On 697 additional input pairs we compared backslashes, punctuation,
default ports, component normalization, relative URLs, optional and
repeated captures and Unicode names. The combined build matched all
values. In eight of those pairs the same three named groups enumerate
in a different order than they do with Node's native unordered map.
The standalone change also differs on six international hostname cases.
