# `src/frontend/cuda/`: CUDA on WebGPU

CUDA programs without NVIDIA's software
([#9581](../../../plan/issues/9581-cuda-on-webgpu.md)). The measure is
Karpathy's [llm.c](https://github.com/karpathy/llm.c): `train_gpt2.cu` runs
unchanged, and trains as the C version of the same model does.

```bash
pnpm run cuda train_gpt2.cu --out gpt2 -D ENABLE_FP32 -I llm.c
(cd gpt2 && npm install)
node gpt2/run.mjs -b 4 -t 64
```

Compiling takes clang 18 with the 32-bit headers of a C++ library. Running takes
Node.js 24 and a GPU that WebGPU can use: Metal, Vulkan or Direct3D 12. Node 22
crashes in its garbage collector at times.

## The way of a program

1. clang reads the program with the headers in `scripts/cuda-toolchain/`, which take the place
   of NVIDIA's, and writes LLVM's text twice: for the main processor and for the
   GPU.
2. `../llvm/` turns both into our IR. Each kernel is one function, with a
   call `gpu.…` for what only a GPU has (`kernels.ts`).
3. The main program becomes a WASI command (`src/compiler/cuda-program.ts`).
   CUDA's functions are C (`runtime.ts`) on nine functions of the host, the
   module `webgpu`. This is a platform interface like WASI's: the program knows
   nothing of JavaScript, and another host can offer it.
4. The kernels become WGSL (`src/ir/backend/wgsl/`).
5. `scripts/webgpu/` is that host for Node.js. The program runs in a worker and
   sleeps there while it waits for the GPU.

| CUDA                                       | Here                                                                |
| ------------------------------------------ | ------------------------------------------------------------------- |
| `cudaMalloc`                               | a piece of the one buffer that all kernels see                      |
| `__shared__`                               | `var<workgroup>`                                                    |
| `__syncthreads`, `__shfl_*_sync`           | `workgroupBarrier`; rounds where threads wait unevenly (`phases.ts`) |
| `atomicAdd`, `atomicInc`                   | a loop with `atomicCompareExchangeWeak`                             |
| streams, events                            | one queue, in the order of the program                              |
| cuBLAS: `cublasLtMatmul` on `float`        | a kernel of our own in `cublasLt.h`                        |

## The rule

A program calculates what it does on NVIDIA's processors, or it is refused.
Three differences are known: `exp`, division and the like are less exact in
WGSL; an order between a NaN and a number is left to the GPU's driver, while
`isnan` and `x != x` are right; and `assert` in a kernel is not checked.

- Refused while compiling: `double`, 64-bit integers, 16-bit floats and loads of
  less than 4 bytes in kernels, variables of theirs whose address is taken, and
  structs as their arguments; calls through a pointer in the main program.
- Refused while running: `cudaMallocManaged` (it answers that there is no
  memory), copies that are not whole words of 4 bytes, and matrix products other
  than `alpha = 1`, `beta = 0` or `1`.

A program and its GPU memory have 32-bit addresses, so each has 4 GB at most.
