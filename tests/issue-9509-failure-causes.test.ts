// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9509 — a failing row of the IR path says why it failed, and the report counts the rows by that cause. */
import { describe, expect, it } from "vitest";

import { THROWN_SLOT } from "../src/shared/contracts/thrown-value-abi.js";
import { readThrownValue } from "../scripts/lib/wasm-exn-render.mjs";
import { irRootCause } from "../scripts/lib/test262-ir-root-causes.ts";
import { buildRootCauseMap, rootCauseLines } from "../scripts/lib/test262-root-cause-map.mjs";

/** How a thrown value leaves each backend: a WasmGC object has no name, no message and no conversion to text. */
const PAYLOADS = {
  WasmGC: ["externref", Object.create(null)],
  "linear memory": ["i64", 399432038000n],
} as const;

/** An instance of the IR path that threw a value with these slots, and the exception that left it. */
function thrown(
  slots: Partial<Record<keyof typeof THROWN_SLOT, string>>,
  [type, payload]: (typeof PAYLOADS)[keyof typeof PAYLOADS] = PAYLOADS.WasmGC,
) {
  const tag = new WebAssembly.Tag({ parameters: [type] });
  const bySlot = new Map(Object.entries(slots).map(([name, text]) => [THROWN_SLOT[name as keyof typeof slots], text]));
  let text = "";
  const exports = {
    __exn_tag: tag,
    __exn_render_kind: (_payload: unknown, slot: number) => {
      text = bySlot.get(slot) ?? "";
      return bySlot.has(slot) ? text.length : -1;
    },
    __exn_render_char: (index: number) => text.charCodeAt(index),
  };
  return { error: new WebAssembly.Exception(tag, [payload]), instance: { exports } };
}

const textOf = ({ error, instance }: ReturnType<typeof thrown>) => readThrownValue(error, { instance }).text;

describe("#9509 the text of what an IR module threw", () => {
  it("is the error's name and message", () => {
    expect(textOf(thrown({ name: "RangeError", message: "the calendar roc is not supported" }))).toBe(
      "RangeError: the calendar roc is not supported",
    );
  });

  it("calls an error without a name by its constructor", () => {
    const error = thrown({ constructorName: "Test262Error", message: "Expected true but got false" });
    expect(textOf(error)).toBe("Test262Error: Expected true but got false");
  });

  it("is a thrown string itself", () => {
    expect(textOf(thrown({ text: "stop" }))).toBe("stop");
  });

  it("keeps the label for a value that has none of them", () => {
    expect(textOf(thrown({}))).toBe("uncaught Wasm-GC exception (non-stringifiable payload)");
  });
});

describe.each(Object.entries(PAYLOADS))("#9881 an uncaught error on %s", (_backend, payload) => {
  it("has the kinds that a test may expect, and its text", () => {
    const { error, instance } = thrown({ constructorName: "Test262Error", message: "stop" }, payload);
    expect(readThrownValue(error, { instance })).toEqual({ kinds: ["Test262Error"], text: "Test262Error: stop" });
  });

  it("has no kind where the program threw a text that looks like one", () => {
    const { error, instance } = thrown({ text: "TypeError: stop" }, payload);
    expect(readThrownValue(error, { instance })).toEqual({ kinds: [], text: "TypeError: stop" });
  });
});

describe("#9509 the reason of a trap", () => {
  const trap = () => {
    const error = new WebAssembly.RuntimeError("unreachable");
    error.stack = "RuntimeError: unreachable\n    at __js_value_unsupported_at (wasm://wasm/1:1:1)";
    return error;
  };

  it("is the place in the program that is not supported", () => {
    const instance = { exports: { __js_value_unsupported_site: { value: 1 } } };
    const abortSites = [
      { name: "f", detail: "a" },
      { name: "g", detail: "call of a Proxy" },
    ];
    expect(readThrownValue(trap(), { instance, abortSites }).text).toBe(
      "aborted in unlowerable unit g: call of a Proxy [in __js_value_unsupported_at()]",
    );
    expect(readThrownValue(trap(), { instance }).text).toBe("unreachable [in __js_value_unsupported_at()]");
  });
});

const row = (file: string, error?: string, status = "fail") => ({ file: `test/${file}`, status, error });

describe("#9509 the causes of failing rows", () => {
  const label = (...values: Parameters<typeof row>) => irRootCause(row(...values)).label;

  it("names what is not supported, at run time and at compile time", () => {
    expect(label("staging/sm/a.js", "aborted in unlowerable unit __realm:%A.b%: call of a Proxy [in f() ← g]")).toBe(
      "Not supported yet: call of a Proxy",
    );
    const unmodelled = "native-realm:builtins:unmodelled";
    expect(label("intl402/a.js", `unreachable [in ${unmodelled}:%Intl%() ← ${unmodelled}:realm-0]`)).toBe(
      "Not supported yet: the built-in object %Intl%",
    );
    expect(label("language/a.js", "L1:1 ir/from-ast: 'this' is lost in <module-init>; tail", "compile_error")).toBe(
      "Does not compile yet: 'this' is lost",
    );
    expect(label("language/a.js", undefined, "compile_timeout")).toBe("Compiling takes longer than the time limit");
  });

  it("puts failed assertions of one part of test262 together, whatever values they name", () => {
    const labels = ["Test262Error: Expected SameValue(«1», «2») to be true", "Test262Error: other"].map((error) =>
      label("built-ins/Iterator/zip/a.js", error),
    );
    expect(new Set(labels)).toEqual(new Set(["Wrong result in built-ins/Iterator"]));
  });

  it("puts messages that differ in one test's value together", () => {
    for (const name of ["roc", "islamic-tbla"])
      expect(label("intl402/Temporal/a.js", `RangeError: the calendar ${name} is not supported`)).toBe(
        "Not supported yet: calendars of Temporal other than iso8601",
      );
  });
});

describe("#9509 the map of causes", () => {
  const calendar = "RangeError: the calendar roc is not supported";
  const records = [
    row("built-ins/Map/a.js", "Test262Error: x"),
    row("intl402/Temporal/a.js", calendar),
    row("intl402/Temporal/b.js", calendar),
  ];
  const fileEditions = new Map([
    ["built-ins/Map/a.js", "ES2015"],
    ["intl402/Temporal/a.js", "Intl (ECMA-402)"],
    ["intl402/Temporal/b.js", "Intl (ECMA-402)"],
  ]);

  it("ranks the causes of the IR path and leaves none unclassified", () => {
    const map = buildRootCauseMap(records, { target: "standalone", compilerPath: "ir", fileEditions });
    expect(map.buckets.map(({ count, by_edition }) => [count, by_edition])).toEqual([
      [2, { "Intl (ECMA-402)": 2 }],
      [1, { ES2015: 1 }],
    ]);
    expect(map.unclassified.count).toBe(0);
    expect(rootCauseLines(map)[1]).toBe("     1  Wrong result in built-ins/Map | ES2015 1 | test/built-ins/Map/a.js");
  });

  it("keeps the curated buckets for the direct path", () => {
    const map = buildRootCauseMap(records, { target: "standalone", compilerPath: "legacy", fileEditions });
    expect(map.buckets.map(({ id }) => id)).toContain("map-set-weak-collections");
  });
});
