// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9581) CUDA programs on the shared IR. What clang makes of `kernels.cu` is stored, so that the first part needs
 * neither clang nor a GPU: `pnpm run cuda tests/fixtures/cuda/kernels.cu --llvm <file.json>`. The program itself
 * compares its kernels with the main processor, which takes WebGPU: set JS2_WEBGPU to a folder in which the package
 * `webgpu` is installed.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { compileCuda } from "../src/compiler/cuda-program.js";
import type { CudaSource } from "../src/frontend/cuda/program.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { wgslOfKernel } from "../src/ir/backend/wgsl/kernel.js";
import { irTypeOf } from "../src/frontend/machine-code.js";
import { sourceUnitId } from "../src/frontend/program-input.js";
import { createIrSourceId } from "../src/shared/contracts/identity-values.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIXTURES = join(ROOT, "tests/fixtures/cuda");
const stored = (): CudaSource =>
  JSON.parse(brotliDecompressSync(readFileSync(join(FIXTURES, "kernels.json.br"))).toString());

interface Launch {
  readonly kernel: string;
  readonly words: readonly number[];
  readonly sizes: readonly number[];
}

/** Runs the main program with a device that keeps what is written to it and launches nothing. */
async function runWithoutDevice(source: CudaSource): Promise<{ launches: Launch[]; text: string }> {
  const { binary, kernels } = compileCuda(source);
  const device = new Uint8Array(1 << 20);
  const launches: Launch[] = [];
  let text = "";
  const bytes = (at: number, size: number) => new Uint8Array(memory.buffer, at, size);
  const words = (at: number, count: number) => [...new Uint32Array(memory.buffer, at, count)];
  const host = {
    limit: () => device.length,
    reserve: (size: number) => Number(size <= device.length),
    write: (to: number, from: number, size: number) => device.set(bytes(from, size), to),
    read: (to: number, from: number, size: number) => bytes(to, size).set(device.subarray(from, from + size)),
    fill: (to: number, byte: number, size: number) => void device.fill(byte, to, to + size),
    launch: (kernel: number, args: number, count: number, sizes: number) =>
      launches.push({ kernel: kernels[kernel]!.name, words: words(args, count), sizes: words(sizes, 7) }),
    copy: (to: number, from: number, size: number) => void device.copyWithin(to, from, from + size),
    finish: () => {},
  };
  const wasi = {
    fd_write(_: number, parts: number, count: number, written: number): number {
      const places = words(parts, 2 * count);
      let size = 0;
      for (let index = 0; index < places.length; index += 2) {
        text += new TextDecoder().decode(bytes(places[index]!, places[index + 1]!));
        size += places[index + 1]!;
      }
      new Uint32Array(memory.buffer, written, 1)[0] = size;
      return 0;
    },
    proc_exit(status: number): never {
      throw new Error(`exit ${status}`);
    },
  };
  const others = new Proxy(wasi, { get: (known, name) => known[name as keyof typeof wasi] ?? (() => 0) });
  const module = await WebAssembly.compile(binary as BufferSource);
  const instance = await WebAssembly.instantiate(module, { webgpu: host, wasi_snapshot_preview1: others });
  const memory = instance.exports.memory as WebAssembly.Memory;
  expect(() => (instance.exports._start as () => void)()).toThrow("exit 0");
  return { launches, text };
}

describe("#9581 a stored CUDA program", () => {
  it("launches its kernels with the arguments and sizes that it says", async () => {
    const { launches, text } = await runWithoutDevice(stored());
    expect(launches.map(({ kernel, sizes }) => [/[a-z]+(?:_multiply)?(?=_kernel|P)/.exec(kernel)![0], sizes])).toEqual([
      ["scaled", [3, 1, 1, 64, 1, 1, 0]],
      ["sum", [3, 1, 1, 64, 1, 1, 8]],
      ["uneven", [3, 1, 1, 64, 1, 1, 0]],
      ["histogram", [3, 1, 1, 64, 1, 1, 0]],
      ["seen", [3, 1, 1, 64, 1, 1, 0]],
      ["edges", [1, 1, 1, 4, 1, 1, 0]],
      ["cublas_multiply", [2, 3, 1, 16, 16, 1, 0]],
    ]);
    const [out, from, by, count] = launches[0]!.words;
    expect(new Set([out, from, 0]).size).toBe(3);
    expect(new Float32Array(Uint32Array.of(by!).buffer)[0]).toBe(3);
    expect(count).toBe(187);
    expect(text).toContain("sums: 3 of 3 wrong");
    expect(text).toContain("constructor: 42");
  });

  it("writes the kernels as WGSL", async () => {
    const { kernels } = compileCuda(stored());
    const text = kernels.map(({ name, wgsl }) => `// ${name}\n${wgsl}`).join("\n");
    await expect(text).toMatchFileSnapshot(join(FIXTURES, "kernels.wgsl"));
  });

  it("refuses a kernel that takes a struct", () => {
    const { device, ...others } = stored();
    const source = {
      ...others,
      device: device.replace(/(define dso_local void @_Z\w*edges_kernel\w*\(ptr )/, "$1byval(float) "),
    };
    expect(source.device).not.toBe(device);
    expect(() => compileCuda(source)).toThrow(/a struct as an argument/);
  });

  it("names what a kernel uses that the GPU does not have", () => {
    const { device, ...others } = stored();
    const source = { ...others, device: device.replaceAll("_Z4expff", "_Z4sinhf") };
    expect(() => compileCuda(source)).toThrow(/_Z4sinhf on the GPU/);
  });
});

describe("#9581 instructions that WGSL has in another form", () => {
  const kernel = (write: (builder: IrFunctionBuilder) => void): string => {
    const unitId = sourceUnitId(
      createIrSourceId({ kind: "entry", order: 0, sourceKey: "<test>" }),
      "top-level-function",
      0,
    );
    const builder = new IrFunctionBuilder({ unitId, name: "kernel" }, [], false, new AllocSiteRegistry());
    builder.openBlock();
    write(builder);
    builder.terminate({ kind: "unreachable" });
    return wgslOfKernel(builder.finish());
  };
  const oneArm = (builder: IrFunctionBuilder, leaves: boolean): void => {
    const disc = builder.emitConst({ kind: "i32", value: 1 }, irTypeOf("i32"));
    const slot = builder.declareSlot("switch", { kind: "i32" });
    const breakLabel = builder.freshLoopLabel();
    const body = builder.collectBodyInstrs(() => {
      builder.emitSlotWrite(slot, disc);
      if (leaves) builder.emitBrLabel(breakLabel, "break");
    });
    builder.emitSwitch({ disc, discSlot: slot, tests: [1, 2], bodies: [body, []], breakLabel });
  };

  it("gives a switch the arm for all other values", () => {
    expect(kernel((builder) => oneArm(builder, true))).toContain("default: {}");
  });

  it("refuses a switch whose arm goes on into the next", () => {
    expect(() => kernel((builder) => oneArm(builder, false))).toThrow(/switch whose arms go on/);
  });

  it("leaves two loops at once", () => {
    const text = kernel((builder) => {
      const [outer, inner] = [builder.freshLoopLabel(), builder.freshLoopLabel()];
      const loop = (loopLabel: typeof outer, write: () => void) => {
        let condValue!: ReturnType<typeof builder.emitConst>;
        const cond = builder.collectBodyInstrs(() => {
          condValue = builder.emitConst({ kind: "i32", value: 1 }, irTypeOf("i32"));
        });
        builder.emitWhileLoop({ cond, condValue, body: builder.collectBodyInstrs(write), loopLabel });
      };
      loop(outer, () => loop(inner, () => builder.emitBrLabel(outer, "break")));
    });
    expect(text).toContain("loop {\nloop {\nleaving = 1u; break;\n}\nif (leaving == 1u) { leaving = 0u; break; }\n}");
  });
});

const { JS2_WEBGPU } = process.env;

describe.skipIf(!JS2_WEBGPU)("#9581 a CUDA program on WebGPU", () => {
  it("calculates what the main processor calculates", { timeout: 120_000 }, () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-cuda-test-"));
    try {
      const script = join(ROOT, "scripts/run-cuda.mts");
      execFileSync("npx", ["tsx", script, join(FIXTURES, "kernels.cu"), "--out", folder], { cwd: ROOT });
      symlinkSync(join(JS2_WEBGPU!, "node_modules"), join(folder, "node_modules"));
      const text = execFileSync(process.execPath, [join(folder, "run.mjs")], { encoding: "utf8" });
      expect(text.match(/: 0 of \d+ wrong/g)).toHaveLength(8);
      expect(text).not.toMatch(/: [1-9]\d* of/);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});
