# ADR-0024: Native programs through LLVM

Status: Accepted 2026-12-25 (project lead: "Rather lower to llvm directly"). Supersedes
[ADR-0021](./0021-native-backend-targets-c.md), which chose C.

## Context

`js2 app.js --native` (#9357) writes a program for the machine it runs on. ADR-0021 had fixed C as the output of such a
backend and left one question open: how fast compiled WebAssembly is as a native program. #9357 built both ways and
measured them.

## Decision

**The finished, optimized linear memory module is translated to LLVM's text form, and the installed clang compiles it.**
The part that talks to the system (address space, faults, files, clocks) stays C and is compiled in the same step.

- **Starting from the module, not from the IR.** Whatever the linear backend compiles becomes native, with one meaning.
  The objection of ADR-0021, that WebAssembly in between hides what the optimizer needs, was about an engine written in
  C, which this path does not have. Isolated files (`compileIsolated`) keep their separate memories.
- **LLVM instead of C.** Tail calls between any two signatures (with up to three results), wrapping integers, exact rounding, separate memories
  (`!alias.scope`) and constants with exact bits are stated and not worked around, and 128 bit instructions map one to one.

## Measurements

2026-12-25, Linux x86-64, 4 cores, clang 18, Node 22, 14 programs of the speed comparison (numbers, objects, strings,
maps, closures, JSON, regular expressions), fifth run in one process, the same module everywhere:

| | time, geometric mean |
|---|---|
| V8 | 1 |
| through LLVM | 0.70 |

Acorn parses its own source (231 KB) in 61 ms, against 95 ms in V8 and in Wasmtime. Through C the programs take the same
time within 5 %: clang makes LLVM of C, so the choice between them is about meaning and not about speed. clang needs 0.2 to
4 s for the 14 programs and 25 s for a program that prints objects, whose module is 1 MB.

## The graphics processor

(#9529) A program calculates there through the standard `navigator.gpu`, and not because the compiler decides so: WGSL has
no 64 bit floating-point numbers, so a loop that moved there by itself would give other results. The API is a library in
JavaScript that writes its requests as words into the shared memory and makes one host call, `js2.webgpu`. The C part of
the program reads them and calls wgpu-native, whose header is that of the WebGPU project. wgpu-native is not part of js2:
it has about 10 MB, and `--native-webgpu` names the user's copy.

## Consequences

- Building needs clang 15 or newer; gcc cannot read LLVM's text. Running needs nothing.
- A program is for the processor it is built on unless `--native-cpu` names another. The 14 programs do not gain from that,
  loops over typed arrays do: with #9379, 1.5 instead of 4.6 ms for `f[i] = f[i] * 0.99 + 1` with AVX-512. Sums of
  floating-point numbers stay scalar, because JavaScript fixes their order, and a product and a sum are never fused.
- LLVM's text can change between releases. Every instruction is compared with V8 bit for bit in
  `tests/issue-9357-native-instructions.test.ts`, which shows a release that reads it differently.
- An access outside a memory faults on pages that nobody may touch, so no address is tested. That takes 8 GiB of address
  space for each memory. LLVM leaves out a load whose value nobody uses, so such a load does not stop the program.
- An exception is a value in a global that calls test. Leaving out all the tests saved at most 5 % in one of the programs,
  so LLVM's own unwinding, whose throws are slow, is not worth it.
- Windows gets the functions of POSIX that the runtime uses, so that system calls exist once (#10195). Its tail calls hand
  arguments behind the fourth over in variables, because LLVM cannot make them there otherwise.

## Alternatives rejected

- **C:** see above; it also works with gcc, which no user has asked for.
- **Binaryen** writes WebAssembly only. It stays the optimizer in front.
- **Embedding Wasmtime's compiler** gives code at V8's speed, 1.4 times slower than this, and a 15 MB runtime in every
  program.
- **LLVM from the IR, without WebAssembly:** a second backend with a runtime of its own. The profiles show the time in the
  object model, which both would share.
