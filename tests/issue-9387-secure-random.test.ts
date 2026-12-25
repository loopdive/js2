// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9387) `crypto.getRandomValues` and `crypto.randomUUID` take their bits from the host's secure generator, and from
// nowhere else.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { createRandomHost } from "../src/runtime/random-host.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { answerOf, compileApart } from "./helpers/child-compile.js";
import { runWasiModule } from "./helpers/wasi-command.js";

// A program with `crypto` takes 40 to 60 s to compile.
vi.setConfig({ testTimeout: 400_000 });

beforeEach(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const PROGRAM = `
let answers = "";
const errorOf = (run) => { try { run(); return "none"; } catch (error) { return error.name; } };
export function start() {
  const uuids = Array.from({ length: 50 }, () => crypto.randomUUID());
  const [words, bytes] = [new Uint32Array(300), new Uint8Array(96)];
  answers = JSON.stringify({
    uuids: uuids.every((uuid) => ${UUID}.test(uuid)) && new Set(uuids).size,
    sameArray: crypto.getRandomValues(words) === words,
    differ: new Set(words).size > 290,
    window: [crypto.getRandomValues(bytes.subarray(32, 64)).some(Boolean), bytes.subarray(0, 32).some(Boolean), bytes.subarray(64).some(Boolean)],
    kinds: [new Int8Array(1), new Uint8ClampedArray(0), new Int16Array(32768), new BigUint64Array(2)].map((array) => crypto.getRandomValues(array).length),
    detached: [errorOf(() => (0, crypto.randomUUID)()), errorOf(() => crypto.getRandomValues())],
    refused: [new Float64Array(2), new DataView(new ArrayBuffer(2)), [1], undefined, new Uint8Array(65537)].map((array) => errorOf(() => crypto.getRandomValues(array))),
    members: Object.keys(Crypto.prototype),
  });
  return 0;
}
export function answer() { return answers; }
`;

describe("#9387 the random values of crypto", () => {
  it("come from the embedder", async () => {
    expect(JSON.parse(await answerOf(PROGRAM))).toEqual({
      uuids: 50,
      sameArray: true,
      differ: true,
      window: [true, false, false],
      kinds: [1, 0, 32768, 2],
      detached: ["TypeError", "TypeError"],
      refused: [...Array(4).fill("TypeMismatchError"), "QuotaExceededError"],
      members: ["subtle", "getRandomValues", "randomUUID"],
    });
  });

  it.each(["standalone", "linear"] as const)("are never made up on %s, whatever the host does", async (target) => {
    // The first runs while the program starts: a start that ran in the compiler would give every instance the same one.
    const source = "const first = crypto.randomUUID(); export function uuids() { return first + crypto.randomUUID(); }";
    const result = await compileApart(source, { ir: true, target, fileName: "main.js", allowJs: true });
    expect(result.errors).toEqual([]);
    const imports = buildCompiledImports(result) as unknown as { env: Record<string, unknown> };
    const start = async (env = {}): Promise<string> => {
      const host = { ...imports, env: { ...imports.env, ...env } } as unknown as WebAssembly.Imports;
      const instance = await WebAssembly.instantiate(new WebAssembly.Module(result.binary as BufferSource), host);
      return (wrapCompiledExports(result, instance) as { uuids(): string }).uuids();
    };
    const uuids = [await start(), await start()].flatMap((pair) => [pair.slice(0, 36), pair.slice(36)]);
    expect(new Set(uuids).size).toBe(4);
    for (const answer of [undefined, -1, 0.5, 2 ** 32])
      await expect(start({ __random_bits: () => answer })).rejects.toBeDefined();
  });

  it("come from the host of a WASI command", async () => {
    const source = 'process.stdout.write(crypto.randomUUID() + "\\n" + crypto.randomUUID());';
    const { binary } = await compileApart(source, { target: "wasi", ir: true });
    const { out } = await runWasiModule(binary);
    const [one, other] = out!.split("\n");
    expect(one).toMatch(UUID);
    expect(other).toMatch(UUID);
    expect(one).not.toBe(other);
  });

  it("are missing on a host without a secure generator, with an error before the program runs", () => {
    vi.stubGlobal("crypto", undefined);
    expect(createRandomHost).toThrow("no secure random numbers");
  });

  it("are asked for by no program without crypto", async () => {
    const { binary } = await compile("export const half = (n: number): number => n * Math.random() / 2;", { ir: true });
    expect(WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource))).toEqual([]);
  });
});
