# src/experimental

Code that compiles and has tests, but that no shipped entry point reaches (`src/index.ts`, `src/cli.ts`, the runtime
entries). It is kept on purpose (project-lead decision 2026-12-19, #8180), not dead code.

| Folder / file                  | What it is                                                                             | Who uses it                                      |
| ------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `porffor/`                     | IR backend that emits through the vendored Porffor assembler (#3288)                   | benchmark scripts, three CI workflows, 14 tests  |
| `bytecode/`                    | IR → bytecode emitter and VM, the proof that a third backend fits the contract (#1715) | 5 tests                                          |
| `side-backend-conformance.ts`  | Compile-time proof that both emitters above satisfy the backend contract               | `tsc`, `tests/backend-contract.test.ts`          |

Rules:

- Nothing outside this folder under `src/` imports from it, also not as a type (`pnpm run
  check:experimental-isolation`). Tests, scripts and benchmarks may.
- Code here imports the IR like any other backend; it gets no special access.
- When something here becomes part of the product, it moves to its real home in the same change that wires it.
