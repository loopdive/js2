---
id: 10396
title: "Copy directory trees with Node's fs.cpSync in WebAssembly and WASI"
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
related: [9405, 9511, 9038]
# 2026-12-28. The generated runtime table embeds the two copy bindings
# and the WASI path and link operations, two physical lines per entry.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Copying files and directories through Node's file-system bindings

On 2026-12-28 at `fd71c6b87d49a3` the port has Node's original
`internal/fs/cp/cp-sync.js` and `internal/fs/cp/cp.js`, but marks
`cpSyncCheckPaths`, `cpSyncOverrideFile` and `cpSyncCopyDir` absent.
The pinned Node v24.24.0 test directory has 45 sync, 32 async and six
promise cases with names beginning `test-fs-cp-`.

## Implementation Plan

- Inspect Node's `src/node_file.cc` and JavaScript callers. Record current
  failures and reference results for the same inputs with the pinned Node.
- Supply the three missing methods behind `scripts/node-lib/runtime/bindings/fs.js`.
  Reuse file operations, error translation and metadata handling across
  the private and WASI file systems. Keep Node's JavaScript responsible
  for option validation, filter callbacks and the asynchronous algorithm.
- Exercise files, nested directories, links, overwrite policies, metadata,
  invalid source and destination pairs, and callback and Promise copies.
  Protect existing files when a destination aliases the source. Check
  that file handles close on errors and that copying terminates on cycles.
- Regenerate the shipped library and test compiled programs against native
  Node. Separate upstream test results from additional API probes. Record
  unavailable host operations and remaining divergences explicitly.

## Result

The original Node modules still select the synchronous, callback and
Promise algorithms. The binding implements the synchronous preflight,
replacement of an existing file, and the walk of an unfiltered tree.
The walk uses an explicit stack and reuses a single 64 KiB transfer buffer.
It restores directory modes after copying their children. Single-file
copies share the descriptor cleanup, inode check and transfer loop.

Before creating parents the binding resolves the existing prefix of the
destination. Before replacing a file it also checks the actual device and
inode. A filtered walk in Node calls the override method without a separate
path check for every child. In a reproduction a destination directory link
pointed back to the source directory. The first prototype removed the
source entry. The binding now rejects the copy with `ERR_FS_CP_EINVAL`
and leaves its contents intact.

Node normally creates absolute targets for copied symlinks. The WASI
adapter writes a relative target from the physical parent directory within
the same preopen, preserving the absolute guest spelling for `readlink`
at that location while the instance runs. It checks the stored target,
device and inode. Moving a tree or opening it in a new instance exposes
the stored relative link. Cross-preopen absolute links return `EXDEV`.
Verbatim relative links keep their original spelling.

The public `fs/promises` entry reaches the asynchronous copier through
`internal/fs/promises`. The latter now brings in its lazy dependency even
without a separate import of `fs`. The shared file binding loads the
synchronous tree walk on demand. A program with no synchronous copier
omits that code unless it can inspect bindings directly.

## Verification

On the initial base `fd71c6b87d49a3` the seven focused suites passed
175 tests, including the Node test runner, WASI, private storage,
the Node module loader and the Node website report.

The ten checks in `tests/issue-10396-node-fs-copy.test.ts` cover both
library selections, alias checks, modes, timestamps, transfer failures,
and a public API program on WASI and native Node. The program matched
all 27 lines, including a 131,081-byte binary, two kinds of links, a
linked parent, partial filters, callback completion and Promise results.
The host saw relative symlink targets and identical file contents.
An independent WASI program importing only `node:fs/promises` copied
and read back a tree with a Unicode name. A separate two-preopen check
confirmed that links were refused in both directions and worked within
one grant, including through a parent alias.

The reference was Node v24.24.0 at `5ce7963b998f5e944b6f18def1dbe23e7e2e164d`.
The generated binding matched 59 of 60 additional private file-system
observations exactly. The last difference was the number for `ENOTSUP`
when a nested file meets an existing directory. The Linux target uses
95 and the macOS reference uses 45. Code, syscall, path and message matched.
The base produced only three identical observations and 40 binding gaps.

In an additional JavaScript VM run with the port's private file system,
37 of the 83 original copy tests succeeded before and all 83 afterwards
(45 sync, 32 callback and six Promise files). The VM supplied ESM linking,
local module resolution, the host's total memory and the copy fixture
directory. This measures the bindings. It is separate from the results
of the standalone Node runner.

We repeated this comparison after merging `2a1a1782fecc72`, including
Blob support. Selecting the modules used by the test sources produced
the same 37 and 83 results. Enabling all optional modules also loads
the crypto binding. In that configuration all 83 files stopped in
Node's common setup at the absent Web Crypto global. A separate VM
run adding the global definitions and installer from
[PR #10173](https://github.com/loopdive/js2/pull/10173) passed all 83.
Those changes remain in the separate PR.

On that base the generated library table grew by 13,251 bytes. In a program using only
`readFileSync`, selecting the copy code by its caller reduced the increase
in library source from 16,571 to 1,390 bytes for private files and from
22,368 to 13,574 bytes for WASI. For `http.createServer` the increases
were 1,390 and 4,686 bytes. `path.join` and `events.EventEmitter` retained
byte-identical source for both targets. These figures measure the library
text passed to the compiler before Wasm generation.

On the shared Apple M4 a private binding microbenchmark alternated
the previous and current `copyFile` on a 131,081-byte file, checking
the output after each batch. After six warmup pairs, the median of
40 batches of 2,400 copies was 82.47 µs per copy before and 79.01 µs
after. The interquartile ranges overlapped (63.73–96.49 and
67.51–102.82 µs). The run gives no evidence of a consistent speedup.
