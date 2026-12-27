// #9194 — source maps on the IR path: WasmGC and linear memory, before and after wasm-opt.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sourceMapEntries, type SourceMapV3 } from "../src/emit/sourcemap.js";
import { compile, compileMulti, type CompileOptions, type CompileResult } from "../src/index.js";
import { mayContainUnsafeTryTable } from "../src/optimize-try-table-shape.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { compile as compilePrepared } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const MAIN = `import { twice } from "./other.ts";
type Unused = { a: number };
export function down(n: number): number {
  const next: number = n + 1;
  try {
    if (n < 0) throw new Error("negative " + n);
  } catch (error) {
    return 0;
  }
  return 1 + twice(next, (m: number) => down(m));
}
`;
const OTHER = `interface Gone {
  x: string;
}
export function twice(n: number, back: (n: number) => number): number {
  return back(n) * 2;
}
`;
const BACKENDS: CompileOptions[] = [{}, { target: "linear" }];
const BUILDS = BACKENDS.flatMap((backend) => [backend, { ...backend, optimize: 3 as const }]);

/** A `try_table` that optimize.ts writes anew through WAT text, with three places. */
const RESHAPED = `(module (type $s (struct (field i32))) (import "m" "g" (func $g (param i32) (result (ref null $s))))
 (tag $t (param anyref))
 (func (export "f") (param i32) (result i32) (local $x (ref null $s))
  ;;@ m.ts:10:3
  (local.set $x (block $h (result (ref null $s)) (drop (block $c (result anyref)
    (br $h (try_table (result (ref null $s)) (catch $t $c)
     ;;@ m.ts:11:4
     (call $g (local.get 0)))))) (ref.null $s)))
  ;;@ m.ts:12:5
  (i32.add (struct.get $s 0 (local.get $x)) (i32.const 77))))`;

function assembled(wat: string): { binary: Uint8Array; map: SourceMapV3 } {
  const directory = mkdtempSync(join(tmpdir(), "issue-9194-"));
  try {
    const out = join(directory, "m.wasm");
    const wasmOpt = join(createRequire(import.meta.url).resolve("binaryen/package.json"), "..", "bin", "wasm-opt");
    const mapArgs = ["--output-source-map", `${out}.map`, "--output-source-map-url", "m.map"];
    execFileSync(wasmOpt, ["-", "--all-features", "-o", out, ...mapArgs], { input: wat });
    return { binary: new Uint8Array(readFileSync(out)), map: JSON.parse(readFileSync(`${out}.map`, "utf-8")) };
  } finally {
    rmSync(directory, { recursive: true });
  }
}

const mapOf = (result: CompileResult): SourceMapV3 => {
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return JSON.parse(result.sourceMap!) as SourceMapV3;
};

/** The places of the innermost wasm frames of a stack overflow, as `file:line`; `undefined` for runtime code. */
async function overflow(result: CompileResult): Promise<(string | undefined)[]> {
  const entries = sourceMapEntries(mapOf(result));
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  const { stackTraceLimit, prepareStackTrace } = Error;
  Error.stackTraceLimit = 30;
  // The test runner formats stacks itself. A wasm frame's column is its byte offset, counted from 1.
  Error.prepareStackTrace = (_error, frames) => frames;
  try {
    (instance.exports.down as (n: number) => number)(1);
  } catch (error) {
    const frames = (error as Error).stack as unknown as NodeJS.CallSite[];
    return frames
      .filter((frame) => frame.getFileName()?.startsWith("wasm:"))
      .map((frame) => {
        const offset = frame.getColumnNumber()! - 1;
        const place = entries.filter(({ wasmOffset }) => wasmOffset <= offset).at(-1)?.sourcePos;
        return place && `${place.file}:${place.line + 1}`;
      });
  } finally {
    Object.assign(Error, { stackTraceLimit, prepareStackTrace });
  }
  throw new Error("no stack overflow");
}

describe("source maps on the IR path (#9194)", () => {
  it.each(BUILDS)("leads a stack trace back to the TypeScript lines: %o", async (build) => {
    const files = { "./main.ts": MAIN, "./other.ts": OTHER };
    const result = await compileMulti(files, "./main.ts", { ...build, ir: true, sourceMap: true });
    const { sources, sourcesContent } = mapOf(result);
    expect([...sources].sort()).toEqual(["./main.ts", "./other.ts"]);
    expect(sources.map((source) => files[source as keyof typeof files])).toEqual(sourcesContent);
    const frames = (await overflow(result)).filter((place) => place !== undefined);
    expect(frames.length).toBeGreaterThan(5);
    // The innermost frame is wherever the stack happened to end. `twice` may be inlined into `down`, whose frame then
    // shows either line.
    expect(new Set([...frames.slice(1), "./other.ts:5"])).toEqual(new Set(["./main.ts:10", "./other.ts:5"]));
  });

  it.each(BACKENDS)("generates the same code with and without a map: %o", async (backend) => {
    const plain = await compile(MAIN.replace("import", "//").replaceAll("twice(next, ", "((k, f) => f(k))(next, "), {
      ...backend,
      ir: true,
    });
    const mapped = await compile(MAIN.replace("import", "//").replaceAll("twice(next, ", "((k, f) => f(k))(next, "), {
      ...backend,
      ir: true,
      sourceMap: true,
    });
    expect(plain.sourceMap).toBeUndefined();
    expect(mapped.binary.subarray(0, plain.binary.length)).toEqual(plain.binary);
    expect(new TextDecoder().decode(mapped.binary.subarray(plain.binary.length))).toContain("sourceMappingURL");
  });

  it("answers places in the text the user wrote, not in what define and the export rewrite made of it", async () => {
    const source = `export default (n: number): number => LIMIT + Math.floor(n / LIMIT);\n`;
    const map = mapOf(
      await compile(source, { ir: true, sourceMap: true, fileName: "limit.ts", define: { LIMIT: "1234567890" } }),
    );
    expect(map.sources).toEqual(["limit.ts"]);
    expect(map.sourcesContent).toEqual([source]);
    const columns = sourceMapEntries(map).flatMap(({ sourcePos }) => (sourcePos?.line === 0 ? [sourcePos.column] : []));
    const written = [source.indexOf("(n"), source.indexOf("LIMIT +"), source.indexOf("n / LIMIT")];
    expect([...new Set(columns)].sort((a, b) => a - b)).toEqual(written);
  });

  it("answers the lines of a script whose text the parser cannot read", async () => {
    const source = `var x = globalThis.a, out = "";
for ([x = "a" in {}] of [[], [x]])
  out += x;
var after = out + globalThis.b;
`;
    const options = { ...runnerOptions(), fileName: "script.js" };
    const [plain, mapped] = [
      await compilePrepared(source, options),
      await compilePrepared(source, { ...options, sourceMap: true }),
    ];
    const { sources, sourcesContent } = mapOf(mapped);
    expect({ sources, sourcesContent }).toEqual({ sources: ["script.js"], sourcesContent: [source] });
    const lines = sourceMapEntries(mapOf(mapped)).flatMap(({ sourcePos }) => (sourcePos ? [sourcePos.line] : []));
    expect([...new Set(lines)].sort()).toEqual([0, 1, 2, 3]);
    expect(mapped.binary.subarray(0, plain.binary.length)).toEqual(plain.binary);
  });

  it("gives code the compiler appends to a file no place in it", async () => {
    const source = "export function f(n: number): number {\n  return n + 1;\n}\n";
    const map = mapOf(await compile(source, { ir: true, target: "linear", sourceMap: true }));
    const lines = sourceMapEntries(map).flatMap(({ sourcePos }) => (sourcePos ? [sourcePos.line] : []));
    expect(lines).toContain(1);
    expect(Math.max(...lines)).toBeLessThan(3);
  });

  it.each(["m.ts", "C:/p/m.ts", "https://x.y/m.ts"].flatMap((file) => [1, 3].map((passes) => ({ file, passes }))))(
    "keeps the places of $file through the text form of wasm-opt, $passes rounds",
    async ({ file, passes }) => {
      const { binary, map } = assembled(RESHAPED);
      expect(mayContainUnsafeTryTable(binary)).toBe(true);
      const text = JSON.stringify({ ...map, sources: [file], sourcesContent: ["text"] });
      const result = await optimizeBinaryAsync(binary, { level: 3, passes, sourceMap: { text, url: "m.map" } });
      expect(result.optimized).toBe(true);
      expect(mayContainUnsafeTryTable(result.binary)).toBe(false);
      const optimized = JSON.parse(result.sourceMap!) as SourceMapV3;
      expect(optimized).toMatchObject({ sources: [file], sourcesContent: ["text"] });
      const add = sourceMapEntries(optimized).find(({ sourcePos }) => sourcePos?.line === 11)!;
      const code = result.binary.subarray(add.wasmOffset);
      expect(code.indexOf(0x6a)).toBeGreaterThanOrEqual(0); // i32.add
      expect(code.length).toBeLessThan(result.binary.length);
    },
  );
});
