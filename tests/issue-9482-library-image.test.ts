// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9482, #9643) Quick builds put a program on libraries that are compiled once. */
import { setImmediate } from "node:timers/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { HOST_IMAGE, type LibraryImage, WEB_IMAGE } from "../src/compiler/library-image.js";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { compileProgram } from "../src/run/run-program.js";
import type { BuildPreference } from "../src/shared/contracts/build-preference.js";
import { printedText } from "../src/shared/contracts/native-output.js";
import { copied } from "../src/wasm/model/instruction-builders.js";
import { dataDigest, dataText } from "../src/wasm/physical/data-snapshot.js";
import { storedLibrary } from "./helpers/stored-library.js";

describe("a build of a program that prints objects", { timeout: 120_000 }, () => {
  let image: ReturnType<typeof decodeLibrary>;
  let webImage: typeof image;
  beforeAll(async () => {
    const compiled = await Promise.all([HOST_IMAGE, WEB_IMAGE].map(({ text }) => storedLibrary(text, "mjs")));
    [image, webImage] = compiled.map(decodeLibrary) as [typeof image, typeof image];
  }, 300_000);

  const missing = (): never => {
    throw new Error("no image");
  };

  async function build(
    text: string,
    prefer?: BuildPreference,
    answer: LibraryImage["load"] = missing,
    source = HOST_IMAGE,
  ) {
    let questions = 0;
    const load = () => {
      questions++;
      return answer();
    };
    const files = { entry: "a.js", linked: { "a.js": text }, importable: {}, linksModules: false };
    const images = [{ source, load }];
    const result = await compileProgram(files, { module: false, libraries: [], images, prefer });
    expect(result.success).toBe(true);
    await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as () => void)();
    (exports.__drain_microtasks as undefined | (() => void))?.();
    return { questions, printed: printedText(exports), messages: result.errors.map(({ message }) => message) };
  }

  it("goes on without an image that cannot be loaded, and says so", async () => {
    const { questions, printed, messages } = await build("console.log({ a: 1 });", "quick-build");
    expect(questions).toBe(1);
    expect(printed).toBe("{ a: 1 }\n");
    expect(messages.join()).toContain("(no image)");
  });

  it.each([
    [`console.log([new TextEncoder().encode("é").length]);`, "[ 2 ]\n"],
    [`const f = new Function("return typeof TextEncoder"); console.log({ a: 1 }, f());`, "{ a: 1 } function\n"],
    [`setTimeout((...a) => console.log(a), 2, 1); setTimeout(() => console.log("first"), 1);`, "first\n[ 1 ]\n"],
  ])("prints on the image what it prints without: %s", async (text, printed) => {
    const onImage = await build(text, "quick-build", () => image);
    expect(onImage).toEqual({ questions: 1, printed, messages: [] });
    expect((await build(text)).printed).toBe(printed);
  });

  it.each([
    [
      `const u = new URL("http://a.b/d?x=1"); u.searchParams.append("z", "2 3"); console.log(u.href);`,
      "http://a.b/d?x=1&z=2+3\n",
    ],
    [`const h = new Headers({ A: "1" }); h.append("a", "2"); console.log([...h]);`, "[ [ 'a', '1, 2' ] ]\n"],
    [`new Response(new Blob(["a", "b"])).text().then((text) => console.log({ text }));`, "{ text: 'ab' }\n"],
    [`try { new URL("ab"); } catch (e) { console.log(e instanceof TypeError); }`, "true\n"],
  ])("has the classes of the web from an image: %s", async (text, printed) => {
    // What they print without one, tests/issue-9351-web-classes.test.ts checks. That takes a minute per program.
    const onImage = await build(text, "quick-build", () => webImage, WEB_IMAGE);
    expect(onImage).toEqual({ questions: 1, printed, messages: [] });
  });

  it("does not go on an image without the classes of the web when it names one", async () => {
    const { questions, printed } = await build(`console.log([btoa("a")]);`, "quick-build", () => image);
    expect({ questions, printed }).toEqual({ questions: 0, printed: "[ 'YQ==' ]\n" });
  });

  it("does not go on an image whose global the program declares as a function", async () => {
    const text = `function performance() { return 3; } console.log({ a: performance() });`;
    const { questions, printed, messages } = await build(text, "quick-build", () => image);
    expect(questions).toBe(0);
    expect(printed).toBe("{ a: 3 }\n");
    expect(messages.join()).toContain("the program declares performance");
  });

  it("tries an image that does not fit once", async () => {
    const many = "abcdefghijklmnopq".split("").join();
    const text = `const held = [function (${many}) { return [a] }]; setTimeout(() => console.log(held[0](1)), 1);`;
    const { questions, printed, messages } = await build(text, "quick-build", () => image);
    expect({ questions, printed, warnings: messages.length }).toEqual({
      questions: 1,
      printed: "[ 1 ]\n",
      warnings: 1,
    });
  });

  it("asks for the image in a quick build only, and only where the program needs it", async () => {
    expect(await build("console.log({ a: 1 });")).toEqual({ questions: 0, printed: "{ a: 1 }\n", messages: [] });
    expect(await build("console.log(1);", "quick-build")).toEqual({ questions: 0, printed: "1\n", messages: [] });
  });
});

describe("the digest of physical data", () => {
  const nan = (low: number): number => {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setUint32(0, 0x7ff80000);
    bits.setUint32(4, low);
    return bits.getFloat64(0);
  };
  const VALUES: readonly unknown[] = [
    ...[null, undefined, true, false, "", "null", 0, -0, 1, -1, 1n, "1", nan(0), nan(1), Infinity, -Infinity],
    ...[[], {}, [[]], [{}], [undefined], new Array(1), new Uint8Array(1), [0], { 0: 0 }],
    ...[{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 1 }, { a: 1, b: undefined }, { a: { b: 1 } }, { a: {}, b: 1 }],
    ...[["ab", "c"], ["a", "bc"], [1, -1], [-1, 1], [-1, -1], [1, 1], [[1], 2], [1, [2]], [[1, 2]]],
  ];

  it("tells apart what the text form tells apart", () => {
    const texts = new Set(VALUES.map((value) => dataText(value)));
    expect(texts.size).toBe(VALUES.length);
    expect(new Set(VALUES.map(dataDigest)).size).toBe(VALUES.length);
  });

  it("is the same for a copy, and refuses what has no text form", () => {
    for (const [index, copy] of copied(VALUES).entries()) expect(dataDigest(copy)).toBe(dataDigest(VALUES[index]));
    const cycle: unknown[] = [];
    cycle.push(cycle);
    expect(() => dataDigest(cycle)).toThrow("cyclic physical descriptor");
    expect(() => dataDigest([() => 1])).toThrow("unsupported physical descriptor value");
  });
});
