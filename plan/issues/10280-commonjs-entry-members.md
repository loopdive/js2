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

On e7ac23e9 an entry reading `require("./a.js").value` before
`require("./b.js")` returned 23 instead of 13 in standalone Wasm.
The ES import of b set a global to 2 before a evaluated
`globalThis.changed || 1`. CommonJS runs a first and b returns 3.

Keeping both calls at their use sites fixed the two CommonJS files.
When b was an ES module or required one, the ES module still ran
before the entry body. Loading a alone before b would still run a's
getter too late. In a separate case `module.require` and an extra
argument escaped the static one-argument check.

## Implementation Plan

- Import the CommonJS loader for property reads in an exporting CommonJS
  entry. Read at the declaration and retain the original access, including
  optional chaining. Preserve builtin imports, genuine ES imports and the
  package's require conditions. Reuse the createRequire linker for the
  remaining literal requires, including the streams factory called during
  package startup. Missing files still throw MODULE_NOT_FOUND at the call.
- Keep non-builtin requires in the same entry in execution order. Share
  the import decision across declarations, re-exports and branch hoists.
  Use the wrapper's actual calls, including calls inside functions,
  `module.require` and extra arguments. Pass the entry source to the
  existing `vm` method check when a mixed declaration leaves the builtin
  with the loader.
- If an exporting CommonJS entry still has require calls and reaches an
  ES dependency, directly or through another module, use the previous
  static entry rewrite. Stop before resolving that dependency's imports
  so only the selected graph reports diagnostics. Only affected mixed
  graphs need a second walk. Pure CommonJS graphs and ES entries need one.
  The static rewrite retains its limitations on named exports and on
  interleaving ES initialization with effects in the CommonJS entry.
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
emitted 9,663,870 bytes at O0 with no imports. A separate static run on
e7ac23e9 matched Node at 5 over nine measured rounds and emitted
9,663,629 bytes at O0. No published report was changed.

Restricting provider retention to buffer kept the two resolved iconv-lite
program texts identical to the tested candidate. The narrow Buffer import
and whole util, fs and stream modules emitted identical library text to
main. The full buffer library grew by 20,736 characters in isolation.
The regression suite covers both Wasm backends and the previous rewrite
and Node module tests were sampled separately.

After the order correction, the mixed entry returned 13 in standalone
Wasm both with a CommonJS dependency and with an ES dependency.
Node 25.9.0 also returned 13 from each of five generated ES module
graphs with `exportsEntry: true`, covering the original example,
optional and computed reads, a function declared later and a branch.
The normalized dynamic benchmark source text matched the earlier run.

The corrected iconv-lite 0.7.3 entry resolved to 23 files instead of
25. A 1,408 MiB heap was too small. With a 2,048 MiB heap under Node
25.9.0, the entry compiled to 10,973,856 bytes, validated, instantiated
with three embedder imports and initialized with no uncaught exceptions.
The existing warnings about the default export and QuickJS remained.
This run checked initialization only. Neither benchmark was timed again.

Of 27 independent probes, 26 matched native Node 25.9.0. They covered
direct and indirect ES dependencies, statements preceding the first read,
getters, destructuring, a function called before its declaration,
`module.require`, an extra argument and two uses of `vm`. In the one
pre-existing mismatch, Node wrote a global between requires before an ES
dependency read it and returned 14. Both f2787db8 and this change evaluate
the ES dependency first and return 13. All 20 mixed graphs matched the
base in file contents, keys and import edges. A separate diagnostic
probe left out an unused ES dependency with a missing JSON import.
The regression test also checks that the same import still fails when
the static graph needs it.

The joined source texts of the package entry and dynamic driver matched
the preceding verification after normalizing the temporary driver name.
Their SHA-256 digests began with `485587e970b4` and `509a41bb2310`.
The 10,973,856-byte package result above is from that earlier build.
