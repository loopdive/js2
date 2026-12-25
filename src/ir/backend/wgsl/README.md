# `src/ir/backend/wgsl/`: functions of the IR as WebGPU's shaders

`wgslOfKernel(fn)` writes an `IrFunction` as a compute shader
([#9581](../../../../plan/issues/9581-cuda-on-webgpu.md)). The function

- is one block with nested code, returns nothing and takes `i32` and `f32`;
- reads and writes the memory of the device with `memory.load` and
  `memory.store`, by addresses in bytes, in words of 4 bytes; with
  `space: "group"` it is the memory that the threads of a group share;
- learns its place from calls without arguments: `gpu.thread.x`, `gpu.group.x`,
  `gpu.groupSize.x`, `gpu.groups.x` and the same with `y` and `z`;
- calls `gpu.exp`, `gpu.barrier` and the others in `machine.ts`.

Whoever launches it binds the memory at 0 and a uniform buffer at 1: how many
groups there are (3 words), the first group of this launch (3 words), then the
arguments, a word each. The size of a group is set by the constants
`group_size_x`, `group_size_y`, `group_size_z`, and that of the shared memory by
`group_words`. `scripts/webgpu/device.mjs` does it.

WGSL has no `f64`: an `f32` that is only made wider stays what it is, and all
else that needs one is refused.
