# QuickJS, as js2 links it into programs

`build.sh <work folder>` compiles [quickjs-ng](https://github.com/quickjs-ng/quickjs) 0.16.1 to
`src/stdlib/generated/quickjs-engine.ts`. It downloads the source and the wasi-sdk into the work folder and takes about a
minute. What programs use it for: [docs/run-time-code.md](../../docs/run-time-code.md).

| File | |
| --- | --- |
| `engine.c` | the one function that a program calls, and what the JavaScript inside the engine gets |
| `quickjs.patch` | our changes: a global object that lies outside of the engine, and variables of a `with` that functions get without a `this` |
| `write-engine.mjs` | packs the module into the generated file |

The JavaScript on both sides of the border is in `src/stdlib/run-time-code/`. After a change there run
`node scripts/build-realm-libraries.mjs`; the engine itself stays as it is.
