// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10013) A quick build leaves passes out, but none that an answer depends on. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HOST_IMAGE, type LibraryImage } from "../src/compiler/library-image.js";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { compileProgram } from "../src/run/run-program.js";
import { printedText } from "../src/shared/contracts/native-output.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { nodeLines } from "./helpers/prepared-print-agreement.js";
import { storedLibrary } from "./helpers/stored-library.js";
import { AGREEMENT, DEEP, DEEP_LINES, TARGET } from "./helpers/tail-call-programs.js";

/** Each operation converts `o`, and nothing uses its result. */
const UNUSED = [
  ...["isFinite(o)", "isNaN(o)", "parseInt(o)", "Number(o)", "Math.abs(o)", "String(o)", "escape(o)"],
  ...["+o", "~o", "o * 1", "o + 1", "o < 1", "`${o}`"],
];
const CONVERSIONS = `
var count = 0;
var o = { valueOf() { count++; return 1; }, toString() { count++; return "1"; } };
${UNUSED.map((operation) => `count = 0; ${operation}; print(count); count = 0; (function () { ${operation}; })(); print(count);`).join("\n")}
try { Object(1n) | 1; print("no error"); } catch (error) { print(error instanceof TypeError); }
`;

describe.each([false, true])("a quick build, on a compiled library: %s", { timeout: 300_000 }, (isOnLibrary) => {
  const images: LibraryImage[] = [];
  let loads = 0;
  // The self-checks of a program on the library take ten times as long as its build.
  const checksItself = preparedValidationEnabled();
  afterAll(() => setPreparedValidation(checksItself));
  beforeAll(async () => {
    if (!isOnLibrary) return;
    setPreparedValidation(false);
    const library = decodeLibrary(await storedLibrary(HOST_IMAGE.text, "mjs"));
    const load = () => {
      loads++;
      return library;
    };
    images.push({ source: HOST_IMAGE, load });
  }, 300_000);

  /** The lines of `body`. Only a program that may print an object is on the library. */
  async function lines(body: string): Promise<string[]> {
    await yieldToRpc();
    const first = isOnLibrary ? "console.log({ on: 1 });" : "console.log('alone');";
    const text = `${first}\nvar print = function (value) { console.log(\`\${value}\`); };\n${body}`;
    const files = { entry: "a.js", linked: { "a.js": text }, importable: {}, linksModules: false };
    loads = 0;
    const result = await compileProgram(files, { module: false, libraries: [], images, prefer: "quick-build" });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(loads).toBe(isOnLibrary ? 1 : 0);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as () => void)();
    (exports.__drain_microtasks as undefined | (() => void))?.();
    return printedText(exports).split("\n").slice(1, -1);
  }

  it("converts a value whose conversion nothing uses", async () => {
    expect(await lines(CONVERSIONS)).toEqual(await nodeLines(CONVERSIONS));
  });

  it("holds one frame for a chain of tail calls", async () => expect(await lines(DEEP)).toEqual(DEEP_LINES));

  it.each(Object.entries(AGREEMENT))("keeps the values of %s", async (_name, body) => {
    expect(await lines(TARGET + body)).toEqual(await nodeLines(TARGET + body));
  });
});
