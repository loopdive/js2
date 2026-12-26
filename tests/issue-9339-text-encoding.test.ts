// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9339) `TextDecoder` and `TextEncoder` on the IR path. The same program runs under node, whose output is the reference.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runWasiCommand } from "./helpers/wasi-command.js";

// A program with the decoder takes 10 to 25 s to compile.
vi.setConfig({ testTimeout: 120_000 });
beforeAll(() => {
  vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const HELPERS = `
  const bytes = (...values: number[]) => new Uint8Array(values);
  const line = (text: string) => { process.stdout.write(text + "\\n"); };
  const units = (text: string) => { let all = ""; for (let i = 0; i < text.length; i++) all += text.charCodeAt(i) + " "; line(all); };
  const numbers = (list: Uint8Array) => { let all = ""; for (let i = 0; i < list.length; i++) all += list[i] + " "; line(all); };
  const failure = (run: () => string) => { try { units(run()); } catch (error: any) { line(error.name); } };
`;

/** What node prints for the same statements. */
async function underNode(source: string): Promise<string> {
  const { stripTypeScriptTypes } = await import("node:module");
  let out = "";
  const process = { stdout: { write: (text: string) => (out += text) } };
  new Function("process", stripTypeScriptTypes(source))(process);
  return out;
}

async function answersAsNode(statements: string): Promise<void> {
  const source = HELPERS + statements;
  const { out, err, status } = await runWasiCommand(source);
  expect({ out, err, status }).toEqual({ out: await underNode(source), err: "", status: 0 });
}

describe("#9339 TextDecoder and TextEncoder", () => {
  it("are globals that no loop over the global object shows", () =>
    answersAsNode(`
      line(new TextEncoder().encoding + new TextDecoder().encoding);
      for (const name of ["TextEncoder", "TextDecoder"])
        line(name + Object.getOwnPropertyDescriptor(globalThis, name)!.enumerable);`));

  it("encodes every plane, lone surrogates, and as much as fits", () =>
    answersAsNode(`
      const encoder = new TextEncoder();
      line(encoder.encoding);
      numbers(encoder.encode("aé€😀\\ud800x"));
      numbers(encoder.encode());
      const target = new Uint8Array(6);
      const { read, written } = encoder.encodeInto("aé😀", target);
      line(read + " " + written);
      numbers(target);`));

  it("decodes UTF-8 whole, in pieces and from views, with replacements", () =>
    answersAsNode(`
      const decoder = new TextDecoder();
      line(decoder.encoding + decoder.fatal + decoder.ignoreBOM);
      units(decoder.decode(bytes(239, 187, 191, 97, 195, 169, 226, 130, 172, 240, 159, 152, 128)));
      units(decoder.decode(bytes(0xe2, 0x82, 65, 0xff, 0xc0, 0x80, 0xed, 0xa0, 0x80, 0xf0, 0x9f)));
      let text = decoder.decode(bytes(0xe2), { stream: true });
      text += decoder.decode(bytes(0x82), { stream: true });
      text += decoder.decode(bytes(0xac, 0xc3), { stream: true });
      units(text + decoder.decode());
      units(decoder.decode(bytes(1, 2, 65, 66, 67).subarray(2, 4)));
      units(decoder.decode(bytes(65, 66).buffer));
      units(decoder.decode(new DataView(bytes(65, 66, 67).buffer, 1)));`));

  it("knows other encodings, the byte order mark and the errors", () =>
    answersAsNode(`
      failure(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes(0xff)));
      failure(() => new TextDecoder("nope").encoding);
      units(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes(239, 187, 191, 97)));
      const wide = new TextDecoder("utf-16");
      line(wide.encoding);
      units(wide.decode(bytes(255, 254, 65, 0, 61, 216, 0, 222, 0, 216, 66, 0, 1)));
      const windows = new TextDecoder(" Latin1 ");
      line(windows.encoding);
      units(windows.decode(bytes(65, 128, 160, 255)));`));
});
