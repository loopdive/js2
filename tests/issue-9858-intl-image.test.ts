// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9858) A development build puts a program that uses `Intl` or `Temporal` on one compiled image of both. */
import { setImmediate } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { CONSOLE_IMAGE, INTL_IMAGE, WEB_IMAGE } from "../src/compiler/library-image.js";
import { compile } from "../src/index.js";
import { useLibraryStore } from "../src/ir-option/compiled-library-store.js";
import { imageFor } from "../src/ir-option/on-stored-image.js";
import { selectNativeStringLiteral } from "../src/runtime/wasmgc/values/string-literal-bodies.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { instantiateProject } from "./helpers/instantiate-project.js";
import { HOST_CLOCK, stdoutOf } from "./helpers/prepared-stdout.js";
import { storedLibrary } from "./helpers/stored-library.js";

afterEach(() => useLibraryStore(undefined));

describe("the image a program asks for", () => {
  const IMAGES = new Map<ReturnType<typeof imageFor>, string>([
    [CONSOLE_IMAGE, "console"],
    [WEB_IMAGE, "web"],
    [INTL_IMAGE, "intl"],
  ]);

  function askedBy(source: string): string | undefined {
    const store = () => expect.unreachable("a library at this step");
    useLibraryStore({ read: store, write: store });
    const image = imageFor(
      analyzeMultiSource({ "input.js": source }, "input.js", undefined, { allowJs: true }),
      undefined,
    );
    return image && IMAGES.get(image);
  }

  it.each([
    [`new Intl.NumberFormat("de").format(1);`, "intl"],
    [`Temporal.Now.instant();`, "intl"],
    [`new Date(0).toTemporalInstant();`, "intl"],
    [`(1.5).toLocaleString("de");`, "intl"],
    [`"a".localeCompare("b", "sv");`, "intl"],
    [`new URL("https://x.example"); new Intl.NumberFormat();`, "intl"],
    [`new URL("https://x.example");`, "web"],
    [`console.log({ a: (1.5).toLocaleString(), b: "a".localeCompare("b") });`, "console"],
    [`/* Intl */ console.log("plain");`, undefined],
    [`console.log({ Intl: 1 });`, "console"],
    [
      `/** @type {Intl.NumberFormatOptions} */ const labels = { Temporal: 1 }; console.log(labels.Temporal);`,
      "console",
    ],
    [`Iterator.zip([[1], [2]]); new Intl.NumberFormat();`, undefined],
  ])("%s", (source, image) => {
    expect(askedBy(source)).toBe(image);
  });
});

describe("a program on the image", { timeout: 120_000 }, () => {
  it("prints what node prints", { timeout: 900_000 }, async () => {
    const checksItself = preparedValidationEnabled();
    setPreparedValidation(false);
    try {
      const compiled = await storedLibrary(INTL_IMAGE.text, "mjs", { asksHost: true, holds: INTL_IMAGE.holds });
      useLibraryStore({ read: () => compiled, write: () => expect.unreachable("a build of the library") });
      for (const [source, printed, libraryLink] of [
        [
          `const tag = ["d", "e"].join(""); console.log(new Intl.NumberFormat(tag).format(1234.5), (0.5).toLocaleString("fr"));`,
          "1.234,5 0,5\n",
        ],
        [
          `console.log(new Intl.DateTimeFormat("ja", { timeZone: "UTC" }).format(0), new URL("https://x.example/a").pathname);`,
          "1970/1/1 /a\n",
        ],
        [
          `console.log(Temporal.PlainDate.from("2026-12-26").add({ months: 2 }).toString(), Temporal.Now.instant().epochMilliseconds > 1e12);`,
          "2027-02-26 true\n",
        ],
        [
          `try { String.prototype.localeCompare.call(undefined, "b", "de"); } catch (e) { console.log(e.name, typeof isDigit, typeof digits); }`,
          "TypeError undefined undefined\n",
        ],
        [
          `console.log((1234.5).toLocaleString("de"), Temporal.PlainDate.from("2026-12-26").toLocaleString("en"));`,
          "1.234,5 12/26/2026\n",
          "dynamic",
        ],
      ] as const) {
        await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
        const result = await compile(source, { ir: true, fileName: "input.js", target: "standalone", libraryLink });
        expect(result.errors.filter(({ message }) => message.includes("compiled librar"))).toEqual([]);
        expect(result.libraryModule !== undefined).toBe(libraryLink === "dynamic");
        const { instance } = await instantiateProject(result, { ...HOST_CLOCK });
        expect(stdoutOf(instance.exports)).toBe(printed);
      }
    } finally {
      setPreparedValidation(checksItself);
    }
  });
});

it("names a long text by its beginning and a digest, and a short one by itself", () => {
  const keyOf = (text: string) => selectNativeStringLiteral(false, false, text).key;
  expect(keyOf("toString")).toBe("u16:toString");
  const long = "x".repeat(20_000);
  expect(keyOf(`${long}a`)).not.toBe(keyOf(`${long}b`));
  expect(keyOf(`${long}a`).length).toBeLessThan(120);
  expect(keyOf(keyOf("x".repeat(100)).slice("u16:".length))).not.toBe(keyOf("x".repeat(100)));
});
