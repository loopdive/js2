# src/experimental

Code that compiles and has tests, but that no shipped entry point reaches (`src/index.ts`, `src/cli.ts`, the runtime
entries). It is kept on purpose (project-lead decision 2026-12-19, #8180), not dead code.

| Folder / file             | What it is                                                                              | Who uses it                            |
| ------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------- |
| `porffor/`                | IR backend that emits through the vendored Porffor assembler (#3288)                    | benchmark scripts, three CI workflows  |
| `bytecode/`               | IR → bytecode emitter and VM, the proof that a third backend fits the contract (#1715)  | tests                                  |
| `contract-conformance.ts` | Type-level proof that the three emitters satisfy the backend contract in `src/ir/backend` | `tsc` (it only has to keep compiling) |

Rules:

- Nothing outside this folder under `src/` imports from it. Tests, scripts and benchmarks may.
- Code here imports the IR like any other backend; it gets no special access.
- When something here becomes part of the product, it moves to its real home in the same change that wires it.
