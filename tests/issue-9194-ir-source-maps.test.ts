// #9194 — source maps on the IR path: WasmGC and linear memory, before and after wasm-opt.
import { describe, expect, it } from "vitest";
import { sourceMapEntries, type SourceMapV3 } from "../src/emit/sourcemap.js";
import { compile, compileMulti, type CompileOptions, type CompileResult } from "../src/index.js";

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
    // `twice` may be inlined into `down`, whose frame then shows either line.
    expect(new Set([...frames, "./other.ts:5"])).toEqual(new Set(["./main.ts:10", "./other.ts:5"]));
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
});
