---
id: 10798
title: "TransformStream, CompressionStream and the other web streams of Node as globals"
status: done
completed: 2027-01-01
assignee: ttraenkler/node-thread
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9351, 10057, 10768]
# The merge puts back the root certificates that main had lost: three lines of the generated file.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
layer-budget-allow-built-ins:
  count: 123
  reason: "2027-01-01: pipeTo and pipeThrough of the Streams Standard, which js2's own ReadableStream lacked; nothing else in the library does the same."
---

# TransformStream, CompressionStream and the other web streams of Node as globals

A command that names `TransformStream`, `CompressionStream`, `DecompressionStream`, `TextEncoderStream`,
`TextDecoderStream`, a queuing strategy or a class for byte streams ended with `ReferenceError`. js2's own library
(`src/stdlib/web`) has only `ReadableStream` and `WritableStream`, and no pipes between them. Their classes are others than
those of Node's `stream/web`, so `Readable.toWeb(…) instanceof ReadableStream` was false.

## Implementation Plan

- `src/shared/contracts/web-stream-names.ts`: the names, apart into those that js2 has and those it lacks.
- `src/node-library/node-web-streams.ts`: the choice, in the same shape as `node-console.ts` (#10768). All global streams
  of a program come from Node's `stream/web` if one file uses a class that js2 lacks, imports `stream/web`, or hands
  streams to Node's modules (`toWeb`, `fromWeb`, `finished` and others). To ask `typeof TransformStream` alone does not count: packages do so, and
  Node's library costs about a minute of compile time. Then js2's own classes stay.
- `src/node-library/node-console.ts`: a program that hands its console on as `{ console }` and reads what js2's own lacks
  through it (`keep.console.profile`) gets Node's too. webpack's bundles do so. Under another name only calls count.
- `scripts/build-node-library.mts` refuses an old checkout of Node. One had dropped the root certificates of `node:tls` from
  the shipped library on main (#10776); they are back.
- `src/node-library/needed-globals.ts`: the frame that this choice and the one of the console share, and
  `allGlobalReads` in `global-reads.ts`, which both now ask for the reads of a global.
- `src/node-library/module-names.ts`: the name in `export { T as TransformStream }` or `import { TransformStream as T }`
  reads no variable, so that a bundled polyfill does not bring Node's library.
- `src/node-library/module-files.ts`: one module can have several globals.
- `src/checker/node-library.ts` takes the names from the same list.
- `src/stdlib/web/pipe.ts`: `pipeTo` and `pipeThrough` of `ReadableStream`, which take every object with the methods of a `WritableStream`.
  So `blob.stream().pipeThrough(new CompressionStream("gzip"))` works, where the first stream is js2's and the second Node's.
- `src/stdlib/web/body.ts`: a body can be any async iterable, as in Node. So `new Response(…)` takes Node's streams.

Acceptance: the programs of `tests/issue-10798-web-stream-globals.test.ts` print what Node prints; a program that names only
the classes js2 has holds none of Node's library.

## Result

The test's program pipes, compresses, decompresses, decodes and hands streams over as Node does.

## Limits

- `typeof TransformStream` in a program that uses it nowhere else answers `"undefined"`.
- `response.body` and `blob.stream()` stay js2's: `instanceof ReadableStream` is false for them in a program that has Node's
  classes, and `Readable.fromWeb` does not take them.
- `const root = typeof globalThis === "object" ? globalThis : global; new root.TransformStream()` is not recognized.
- A pipe of js2's own stream to a destination whose `close()` still runs waits for that, where Node fails at once: another
  library's stream does not tell.
- js2's own streams have no byte streams (`type: "bytes"`, `getReader({ mode: "byob" })`).
