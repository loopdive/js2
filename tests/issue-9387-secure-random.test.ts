// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9387) `crypto.getRandomValues` and `crypto.randomUUID` take their bits from the host's secure generator, and from
// nowhere else.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { createRandomHost } from "../src/runtime/random-host.js";
import { runWasiCommand } from "./helpers/wasi-command.js";
import { answerOf } from "./helpers/web-program-answer.js";

// A program with `crypto` takes 40 to 60 s to compile.
vi.setConfig({ testTimeout: 400_000 });

beforeEach(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const UUID = "/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/";

const PROGRAM = `
let answers = "";
const errorOf = (run) => { try { run(); return "none"; } catch (error) { return error instanceof DOMException && error.name; } };
export function start() {
  const uuids = Array.from({ length: 50 }, () => crypto.randomUUID());
  const [words, bytes] = [new Uint32Array(300), new Uint8Array(96)];
  answers = JSON.stringify({
    uuids: uuids.every((uuid) => ${UUID}.test(uuid)) && new Set(uuids).size,
    sameArray: crypto.getRandomValues(words) === words,
    differ: new Set(words).size > 290,
    window: [crypto.getRandomValues(bytes.subarray(32, 64)).some(Boolean), bytes.subarray(0, 32).some(Boolean), bytes.subarray(64).some(Boolean)],
    kinds: [new Int8Array(1), new Uint8ClampedArray(0), new Int16Array(32768), new BigUint64Array(2)].map((array) => crypto.getRandomValues(array).length),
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
      refused: [...Array(4).fill("TypeMismatchError"), "QuotaExceededError"],
      members: ["subtle", "getRandomValues", "randomUUID"],
    });
  });

  it("come from the host of a WASI command", async () => {
    const source = `const [one, other] = [crypto.randomUUID(), crypto.randomUUID()];
      process.stdout.write(${UUID}.test(one) + " " + (one !== other));`;
    expect((await runWasiCommand(source)).out).toBe("true true");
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
