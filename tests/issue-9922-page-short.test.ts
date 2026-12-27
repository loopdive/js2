// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { PageHost } from "../src/runtime/page-host.js";
import { pageExchange } from "../src/runtime/page-line.js";
import {
  EMBEDDER_PAGE,
  NEXT,
  OPERATIONS,
  type PageRequest,
  REPLY,
  SEND,
  SHORT,
  START,
  TAG,
  TAGS,
  operation,
} from "../src/shared/contracts/page-abi.js";
import { build } from "./helpers/web-page.js";

it("#9922 acknowledges replies and decodes the top object, member and argument slots without losing low bits", () => {
  const requests: PageRequest[] = [];
  const send = pageExchange((request) => {
    requests.push(request);
    return { value: "ok" };
  });
  const start = START - operation("call");
  const name = SHORT.slot - 1;
  const object = SHORT.objects - 1;
  const last = SHORT.slot - SHORT.text - 1;
  const head = SHORT.start - object * SHORT.object - operation("call") * SHORT.operation - name * SHORT.member;
  expect(() => send(head)).toThrow(/disagree/);
  expect(send(start)).toBe(SHORT.start);
  [TAG.keptText + TAGS * name, 1, 120, TAG.keptText + TAGS * last, 1, 121].forEach(send);
  expect(send(SEND)).toBe(TAG.keptText);
  expect([send(NEXT), send(NEXT), send(NEXT)]).toEqual([2, 111, 107]);
  // An interrupted stream cannot change the short request.
  [start - REPLY.read * OPERATIONS.length, TAG.text + TAGS, 122].forEach(send);
  expect(send(head - (SHORT.slot - 1) * SHORT.slot - 1)).toBe(TAG.knownText);
  expect(() => send(SEND)).toThrow(/disagree/);
  expect(send(head - (SHORT.text - 1) * SHORT.slot - (SHORT.slot - 1))).toBe(TAG.knownText);
  expect(send(head)).toBe(TAG.knownText);
  expect(requests).toStrictEqual([
    ["call", 0, "x", "y"],
    ["call", object, "x", "y", 0],
    ["call", object, "x", SHORT.text - 2, "y"],
    ["call", object, "x"],
  ]);
  expect(() => send(head - 1)).toThrow(/disagree/);
  expect(() => send(head - SHORT.text * SHORT.slot)).toThrow(/disagree/);
  expect(() => send(-(2 ** 53))).toThrow(/disagree/);
  expect(requests).toHaveLength(4);
});

const PROGRAM = `
export function run() {
  indexedDB.open("key", 0);
  indexedDB.open();
  indexedDB.open("key", 510);
  indexedDB.open(511);
  indexedDB.open(-0);
  indexedDB.open(-1);
  indexedDB.open(2.5);
  indexedDB.open(NaN);
  indexedDB.open(Infinity);
  indexedDB.open(undefined);
  indexedDB.open(1,2,3);
  indexedDB.open("key");
  try { indexedDB.open(42); } catch (error) { indexedDB.open(error.message); }
  indexedDB.open(12);
}
export function nested() { indexedDB.open(13); }
`;

it.each(["standalone", "linear"] as const)(
  "#9922 negotiates short requests with fallback and reentry on %s",
  async (target) => {
    const result = await build(PROGRAM, target, { allowJs: true, fileName: "program.js" });
    const module = new WebAssembly.Module(result.binary as BufferSource);
    for (const mode of ["stream", "short", "large"]) {
      const calls: unknown[][] = [];
      const packed: unknown[][] = [];
      let short = false;
      const indexedDB = {
        open(...args: unknown[]) {
          calls.push(args);
          if (short) packed.push(args);
          if (args[0] === 42) throw new RangeError("caught");
          if (args[0] === 12) (instance.exports.nested as () => void)();
        },
      };
      // Hand out enough object ids to put indexedDB outside the short format.
      const padding =
        mode === "large" ? Object.fromEntries(Array.from({ length: SHORT.objects }, (_, i) => ["p" + i, {}])) : {};
      const page = new PageHost(
        { pageGlobals: { ...padding, indexedDB } },
        () => instance.exports as Record<string, Function>,
      );
      const exchange = (word: number) => {
        short = word <= SHORT.start;
        const reply = page.exchange(word);
        return mode === "stream" && word <= START && !short ? 0 : reply;
      };
      const instance: WebAssembly.Instance = new WebAssembly.Instance(module, {
        [EMBEDDER_PAGE.module]: { [EMBEDDER_PAGE.name]: exchange },
      });
      (instance.exports.__module_init as (() => void) | undefined)?.();
      (instance.exports.run as () => void)();
      expect(calls).toStrictEqual([
        ["key", 0],
        [],
        ["key", 510],
        [511],
        [-0],
        [-1],
        [2.5],
        [NaN],
        [Infinity],
        [undefined],
        [1, 2, 3],
        ["key"],
        [42],
        ["caught"],
        [12],
        [13],
      ]);
      expect(packed).toStrictEqual(mode === "short" ? [[], ["key", 510], ["key"], [42], [12], [13]] : []);
    }
  },
  120_000,
);
