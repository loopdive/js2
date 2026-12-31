# Python in Wasmtime, PyTorch's kernels outside

A Python program that js2 compiled runs in [Wasmtime](https://wasmtime.dev)'s sandbox. Its matrix products, softmax, GELU and layer
norm are functions of this host, which calls the installed PyTorch on the program's own memory: nothing is copied, and
PyTorch uses its own libraries and all the cores that it is given.

```bash
pnpm run python model_run.py --evaluate --host-kernels --out program.wasm
cd examples/python-wasmtime-host
PYTHON=python3 cargo run --release -- ../../program.wasm --threads 4
```

`PYTHON` is an interpreter that can import `torch` 2.15; the build links against its libraries. Tried on Linux only.

**The program is not trusted.** It can call these five functions and nothing else: no files, no network, no clock.
`src/kernels.rs` checks each address and size against the program's memory before PyTorch sees a pointer, and an error in PyTorch
ends the program. What a call can cost is bounded by the memory's size. This example sets no limit for the program's own
time and memory; Wasmtime's fuel and `ResourceLimiter` do that.
