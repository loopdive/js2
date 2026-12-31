import { readFileSync } from "node:fs";
import { findClang } from "../src/native/clang.js";
import { expect, it } from "vitest";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { assemble, nativeProgram } from "./native-helpers.js";

const pieces = Array.from({ length: 64 }, (_, i) => `(data (i32.const ${i + 1}) "ab")`).join("\n");

it("initializes many segments in order before start, keeping passive data", async () => {
  const binary = await assemble(`(module
    (memory (export "memory") 1)
    (data $later "x")
    ${pieces}
    (data (i32.const 65536) "")
    (func $init
      (if (i32.ne (i32.load8_u (i32.const 64)) (i32.const 97)) (then unreachable))
      (if (i32.ne (i32.load8_u (i32.const 65)) (i32.const 98)) (then unreachable))
      (memory.init $later (i32.const 64) (i32.const 0) (i32.const 1)))
    (start $init)
    (func (export "_start")
      (if (i32.ne (i32.load8_u (i32.const 64)) (i32.const 120)) (then unreachable))))`);
  expect(moduleToLlvm(binary)).toContain("@segments = private constant [64 x");
  const program = nativeProgram(binary);
  try {
    expect(program.run().status).toBe(0);
  } finally {
    program.remove();
  }
}, 60_000);

it("checks bounds even for empty active segments", async () => {
  const binary = await assemble(`(module (memory 1) ${pieces} (data (i32.const -1) "") (func (export "_start")))`);
  expect(() => moduleToLlvm(binary)).toThrow("a data segment outside its memory");
});

it("copies to each segment's own memory", async () => {
  // wabt omits the memory index for explicit data targets. Append a data section with nine one-byte segments.
  const body = await assemble(`(module (memory (export "memory") 1) (memory $other 1)
    (func (export "_start")
      (if (i32.ne (i32.load8_u (i32.const 0)) (i32.const 8)) (then unreachable))
      (if (i32.ne (i32.load8_u $other (i32.const 0)) (i32.const 7)) (then unreachable))))`);
  const data = Array.from({ length: 9 }, (_, i) => [2, i % 2, 0x41, 0, 0x0b, 1, i]).flat();
  const binary = Uint8Array.from([...body, 11, data.length + 1, 9, ...data]);
  expect(WebAssembly.validate(binary)).toBe(true);
  const program = nativeProgram(binary);
  try {
    expect(program.run().status).toBe(0);
  } finally {
    program.remove();
  }
}, 60_000);

it.skipIf(process.platform === "win32")(
  "reuses code across data edits and rebuilds damaged objects",
  async () => {
    const compiler = findClang(undefined);
    const objects = new Map<string, Uint8Array>();
    const writes: string[] = [];
    const build = async (value: string, bound = 64) => {
      const binary = await assemble(`(module
      (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
      (memory (export "memory") 1) ${pieces}
      (data (i32.const 64) "${value}")
      (func (export "_start")
        (i32.store (i32.const 100) (i32.const ${bound}))
        (i32.store (i32.const 104) (i32.const 1))
        (drop (call $write (i32.const 1) (i32.const 100) (i32.const 1) (i32.const 108)))))`);
      writes.length = 0;
      const program = nativeProgram(binary, {
        compiler,
        objects: {
          read: (key) => objects.get(key),
          write(key, bytes) {
            objects.set(key, bytes);
            if (!key.startsWith("plan:")) writes.push(key);
          },
        },
      });
      try {
        const result = program.run();
        expect(result.status).toBe(0);
        expect(result.stdout.toString()).toBe(bound === 64 ? value : "b");
        if (value === "B" && bound === 64) {
          const fresh = nativeProgram(binary, { compiler });
          try {
            expect(readFileSync(fresh.file).equals(readFileSync(program.file))).toBe(true);
          } finally {
            fresh.remove();
          }
        }
      } finally {
        program.remove();
      }
      return writes.length;
    };
    expect(await build("A")).toBe(3);
    expect(await build("A")).toBe(0);
    for (const [key, bytes] of objects) if (key.startsWith("plan:")) bytes.fill(0);
    expect(await build("A")).toBe(0);
    expect(await build("B")).toBe(1);
    expect(await build("B", 65)).toBe(1);
    objects.get(writes[0]!)!.fill(0);
    expect(await build("B", 65)).toBe(1);
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "rebuilds only the entry after a change to startup and keeps one address for a function in a table",
  async () => {
    const compiler = findClang(undefined);
    const objects = new Map<string, Uint8Array>();
    const writes: string[] = [];
    const store = {
      read: (key: string) => objects.get(key),
      write(key: string, value: Uint8Array) {
        objects.set(key, value);
        if (!key.startsWith("plan:")) writes.push(key.split(":")[1]!);
      },
    };
    const steps = 1200;
    const build = async (seed: number, delta: number, extra = 0) => {
      const binary = await assemble(`(module
        (type $step (func (param i32) (result i32)))
        (memory (export "memory") 1)
        (table 1 funcref)
        (elem (i32.const 0) $add)
        (global $n (mut i32) (i32.const 0))
        (global $delta (mut i32) (i32.const 0))
        (func $add (type $step)
          (i32.add (i32.add (local.get 0) (global.get $n)) (i32.const ${extra})))
        (func $grow
          ${"(global.set $n (i32.add (global.get $n) (i32.const 1)))".repeat(steps)}
          (global.set $delta (i32.const ${delta}))
          (global.set $n (i32.add (global.get $n) (global.get $delta))))
        (func (export "_start")
          (global.set $n (i32.const ${seed}))
          (call $grow)
          (i32.store (i32.const 0) (call $add (i32.const 1)))
          (if (i32.ne (i32.load (i32.const 0))
                      (call_indirect (type $step) (i32.const 1) (i32.const 0))) (then unreachable))
          (if (i32.ne (i32.sub (global.get $n) (global.get $delta)) (i32.const ${seed + steps})) (then unreachable))))`);
      writes.length = 0;
      const cached = nativeProgram(binary, { compiler, objects: store });
      try {
        expect(cached.run().status).toBe(0);
        const fresh = nativeProgram(binary, { compiler });
        try {
          expect(readFileSync(cached.file).equals(readFileSync(fresh.file))).toBe(true);
        } finally {
          fresh.remove();
        }
      } finally {
        cached.remove();
      }
      return writes.slice();
    };
    expect(await build(1, 0)).toEqual(["program.ll", "entry.ll", "runtime"]);
    expect(await build(2, 0)).toEqual(["entry.ll"]);
    expect(await build(2, 0)).toEqual([]);
    // A long callee has only a declaration at the entry. A short one can be inlined there.
    expect(await build(2, 1)).toEqual(["program.ll"]);
    expect(await build(2, 1, 3)).toEqual(["program.ll", "entry.ll"]);
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "reuses adjacent groups after an edit in a large program with calls through a table",
  async () => {
    const compiler = findClang(undefined);
    const objects = new Map<string, Uint8Array>();
    const writes: string[] = [];
    const count = 320;
    const steps = 42;
    const build = async (delta: number) => {
      // Table entries keep the functions live. Only one method changes, well away from startup.
      const methods = Array.from(
        { length: count },
        (_, i) => `(func $m${i}
        ${"(global.set $n (i32.add (global.get $n) (i32.const 1)))".repeat(steps)}
        (global.set $n (i32.add (global.get $n) (i32.const ${i === 190 ? delta : 1}))))`,
      );
      const binary = await assemble(`(module
        (type $run (func))
        (memory (export "memory") 1)
        (table ${count} funcref)
        (elem (i32.const 0) ${methods.map((_, i) => "$m" + i).join(" ")})
        (global $n (mut i32) (i32.const 0))
        ${methods.join("\n")}
        (func (export "_start")
          (call $m0)
          (call_indirect (type $run) (i32.const 190))
          (call $m319)
          (if (i32.lt_s (global.get $n) (i32.const ${steps * 3 + 3})) (then unreachable))))`);
      writes.length = 0;
      const cached = nativeProgram(binary, {
        compiler,
        objects: {
          read: (key) => objects.get(key),
          write(key, bytes) {
            objects.set(key, bytes);
            // Count linker inputs separately from the translation snapshot and the build plan.
            if (!key.startsWith("plan:") && !key.startsWith("bodies:")) writes.push(key.split(":")[1]!);
          },
        },
      });
      try {
        expect(cached.run().status === 0).toBe(delta > 0);
        if (!delta) {
          const fresh = nativeProgram(binary, { compiler });
          try {
            expect(readFileSync(cached.file).equals(readFileSync(fresh.file))).toBe(true);
          } finally {
            fresh.remove();
          }
        }
      } finally {
        cached.remove();
      }
      return writes.slice();
    };
    const first = await build(1);
    expect(first.filter((name) => name.startsWith("code-")).length).toBeGreaterThan(1);
    expect(await build(0)).toEqual([expect.stringMatching(/^code-\d+\.ll$/)]);
  },
  60_000,
);
