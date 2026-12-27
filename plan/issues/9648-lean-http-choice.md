---
id: 9648
title: "A server in a WASI command takes js2's lean `http` where that is enough"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9510, 9576, 9626]
related: [9447, 9452]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9648: The lean `http` for a server that needs no more

## Problem

`import http from "node:http"` in a WASI command brings Node's original with its streams and sockets: 36,000 lines, which
take minutes to compile. js2's own `http` (#9510) has the functions of most servers in 2,000 lines, but no program got
it, and it had no way to the sockets of a WASI host.

## Implementation Plan

- **One choice for a program**, `src/node-library/lean-http.ts`: the lean one where the program takes no more of the
  module, imports nothing that a request could go to as a stream or an emitter, and names in none of its files what the
  lean one lacks. The names count whatever the object is: a wrong hit only brings the original. Never both.
- **Files, not functions of a library.** The parts keep the form of js2's other parts of Node, and each becomes an ES
  module of the program: only then does the compiler see requests and answers with fixed fields.
- **The host is a part of its own**, `lean/http/host.js`: the one for a host that asks (tests, native programs) keeps a
  list of servers, the one for WASI connects `net/outside.js`, which Node's `net` uses too.
- **`Buffer`**: bytes of a body are Node's `Buffer`, unless the program does nothing with them that depends on it: adds
  them to a text, takes `length` or `toString()`, or writes them on.
- **The global `Buffer`** counts as an import in a command, as `process` does.
- **Acceptance, correctness:** a server compiled this way answers scripted clients as the same program does in Node.
- **Acceptance, quality:** no second text of any part; the methods of HTTP and the sockets of a host stay in one place.

## Result

- A server with one handler compiles in 45 s to 2.0 MB (the sandbox of 2026-12-26, beside three other compilers); the
  original took several minutes. `tests/issue-9648-lean-http-wasi.test.ts` compares with Node.
- **An error of the compiler, fixed here:** a WASI command with a group of recursive types was refused ("type … is not a
  function signature"). `host-functions.ts` counted such a group as one type; `signatureAt` and `addSignature` count its
  members, and the two other readers of signatures use them.
- **Differences to Node, found and fixed in the lean one:** the bytes of a header beyond ASCII in front of a chunk or
  without a body, what `write` answers for a large chunk, and a list of headers of odd length in `writeHead`.
- **Found by the review and fixed in the lean one:** `request.once("data")` waited for ever; the last request of a
  connection counted as aborted where its handler answered at once; the time limit of a request began with the
  connection; `server.close()` cut a request of which half had come; uploads were read without end into memory while the
  program did not take them; a status code or port out of range, an `error` nobody hears, and a header `Constructor`.
- **Found after main came in:** main lets only the compiler's own files call the host (#9424), and the files with Node's
  modules did not count as such, so that a command read no arguments. They do now (`node-library-files.ts`).
- **A program on a stored library** was refused where one of the two names `Error.prepareStackTrace` and the other does
  not: both now have the body that calls the hook. This stopped Node's own tests.
- **`TextEncoder` and `TextDecoder`** of js2 were enumerable globals: Node's test helper reports such a global as leaked, which
  failed every one of its tests. They are defined as the classes of the web platform are.
- **Simplified:** the choice of `HTTP`'s methods left `http_parser.js` for `http/methods.js`; `net/outside.js` and
  `net/readiness.js` export as the other parts do; one table names the globals of a command that are Node's.

## Left open

- A name that a program computes (`request[name]`) is not seen. A missing function then throws a `TypeError`.
- WASI does not say who the client is: `remoteAddress` is `127.0.0.1`.
- The stream helpers `map`, `filter`, `reduce` … of a request are missing: arrays have the same names, so they do not
  bring the original. A call of one throws a `TypeError`.
- Promise jobs of a handler can run after `finish`, in Node before it.
- `process.on("SIGTERM", …)` brings Node's `process`, and with it the original `http`.
- Every call of the host that the binding `wasi` has becomes an import, also those for files.
