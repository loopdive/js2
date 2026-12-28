---
id: 10280
title: Read required properties in exporting CommonJS entries and retain lazy Buffer exports
status: done
completed: 2026-12-28
created: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: bugfix
area: compiler
goal: npm-library-support
related: [8815, 9468, 10226]
---

## Reproduction

[The iconv-lite partial](https://github.com/loopdive/js2/actions/runs/52206608056/artifacts/18018469929)
on 54cb14dc reports a missing named import of Buffer in iconv-lite
0.7.3. The exporting entry turned `var Buffer = require("safer-buffer").Buffer`
into an ES import. The dependency sets `safer.Buffer` and exports the
whole object. Node provides no such named ES binding.

The separate benchmark graphs already use CommonJS loaders and fail
during startup. After correcting the entry import, the local entry
compiled and validated but threw during instantiation. Rendering the
exception in a diagnostic copy that exported its start function showed
`Error: js2 does not provide the module 'internal/file'`. Copying
the enumerable properties of `buffer` reads the lazy File getter even
when the program never mentions its name.

## Implementation Plan

- Import the CommonJS loader for property reads in an exporting CommonJS
  entry. Read at the declaration and retain the original access, including
  optional chaining. Preserve builtin imports, genuine ES imports and the
  package's require conditions. Reuse the createRequire linker for the
  remaining literal requires, including the streams factory called during
  package startup. Missing files still throw MODULE_NOT_FOUND at the call.
- Keep providers of lazy properties when the program takes the entire
  buffer module. Keep selective imports small. Use the existing shipped Node files.
- Test order, caching, getter effects, optional access, missing ES names
  and copying a module by computed key in
  `tests/issue-10280-commonjs-entry-members.test.ts`.

## Verification

The package entry on ba8f8b59 compiled under Node 25.9.0 with
PACKAGE_ENTRY_COMPILE_OPTIONS. The initial 9,615,466-byte prototype
failed at the File getter. Adding the provider exposed a second failure
in the nested `require("./streams")`. With both fixed the 10,978,034-byte
module validated and started with the standard clock imports.
`initializeStandaloneProgram` reported no uncaught exceptions.

On f2787db8 the unchanged standalone-dynamic driver ran nine measured
rounds. Its checksum with seed 4381 matched Node at 2. All three API
cases matched at 5, 2 and 4 bytes. The local run used a 2 GB heap cap and
emitted 9,663,870 bytes at O0 with no imports. The static driver was
not rerun. No published report was changed.

Restricting provider retention to buffer kept the two resolved iconv-lite
program texts identical to the tested candidate. The narrow Buffer import
and whole util, fs and stream modules emitted identical library text to
main. The full buffer library grew by 20,736 characters in isolation.
The regression suite covers both Wasm backends and the previous rewrite
and Node module tests were sampled separately.
