# Reproduce the WASI compatibility report

The [homepage](../website/index.html#wasi-compatibility) compares command formats from
[the WASI CLI](cli.md#--wasi-version). The [CSV](../website/public/wasi-compatibility.csv)
records every case by version. The 28 December 2026 run used macOS on Apple silicon,
Node 24.24.0, jco 1.17.6, Python 3.12 and Wasmtime 52.0.1.

## What was measured

- **Official programs.** We took every precompiled Preview 1 binary from
  [WebAssembly/wasi-testsuite at de056c6](https://github.com/WebAssembly/wasi-testsuite/tree/de056c60895ff589996da758c91200cda41feebe).
  The upstream Python runner uses its own Wasmtime adapter, files, arguments, environment,
  expected output and exit codes. There are 12 AssemblyScript, 14 C and 46 Rust programs.
  The unmodified 0.1 run establishes the host baseline. For 0.2 and each 0.3 patch,
  JS² links the same binaries through the compiler's command adapter. This measures
  how well each adapter handles existing Preview 1 programs. The suite has no separate
  Preview 2 set.
- **TypeScript commands.** JS² compiles three programs once to core modules and links them
  the same way. The official runner uses the original Preview 3 JSON operations for
  [exit status, stream round-trip and flushing stdout](https://github.com/WebAssembly/wasi-testsuite/tree/de056c60895ff589996da758c91200cda41feebe/tests/rust/testsuite/wasm32-wasip3).
  These rows use JS² programs in place of upstream Rust components. Native Preview 3
  components already target the host directly and bypass both JS² adapters.

A `pass` or `fail` comes from the official runner with no expectation overrides.
`unsupported NAME` records the first missing import during adaptation.
`duplicate NAME` means the component validator rejected a repeated import.
Both count against the 72-program total. The TypeScript results stay separate.
None of these counts measures overall WASI specification coverage.

## Run locally

Install the repository dependencies with `pnpm install --frozen-lockfile`. Put Wasmtime 52.0.1
on PATH. From the repository root, run the following commands in a shell with Python 3.12.

```sh
python3 -m venv .tmp/wasi-venv
. .tmp/wasi-venv/bin/activate
python3 -m pip install colorama requests
revision=de056c60895ff589996da758c91200cda41feebe
curl -fL "https://codeload.github.com/WebAssembly/wasi-testsuite/tar.gz/$revision" -o .tmp/wasi-testsuite.tar.gz
node --import tsx scripts/wasi-compat.mjs .tmp/wasi-testsuite.tar.gz
pnpm exec vitest run tests/issue-9442-wasi-website.test.ts
```

The [measurement script](../scripts/wasi-compat.mjs) verifies the archive SHA-256 before extraction.
It refuses incomplete runs and writes the CSV only after all six targets finish. The upstream
console counts only programs that linked and includes the three TypeScript cases. When updating
the snapshot, review the CSV diff and update the homepage figures, date and versions together.
