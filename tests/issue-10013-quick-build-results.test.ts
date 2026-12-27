// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10013) A quick build leaves passes out, but none that an answer depends on. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CONSOLE_IMAGE } from "../src/compiler/library-image.js";
import { decodeLibrary } from "../src/compiler/program-library.js";
import { printedText } from "../src/shared/contracts/native-output.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { codeRows, forgetCode } from "../src/wasm/physical/code-columns.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { nodeLines } from "./helpers/prepared-print-agreement.js";
import { storedLibrary } from "./helpers/stored-library.js";
import { AGREEMENT, DEEP, DEEP_LINES, TARGET } from "./helpers/tail-call-programs.js";
import { PRELUDE } from "./helpers/two-realms.js";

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

/** Objects whose property `z` changes a variable when it is read. */
const READ = {
  "a getter of an object": "{ get z() { last = void 0; return 1; } }",
  "a getter of a class": "new (class { get z() { last = void 0; return 1; } })()",
  "an inherited getter": "new (class extends class { get z() { last = void 0; return 1; } } {})()",
  "a getter of a prototype": "Object.create({ get z() { last = void 0; return 1; } })",
  "a defined getter": 'Object.defineProperty({}, "z", { get() { last = void 0; return 1; } })',
  "a trap of a Proxy": "new Proxy({}, { get() { last = void 0; return 1; } })",
};
/** The variable belongs to the function that reads. Nothing uses what it reads. */
const READS = `
${Object.entries(READ)
  .flatMap(([name, object]) =>
    ["o.z", "const unused = o.z", "void o.z", 'o[n ? "z" : "y"]'].map(
      (read, i) => `function read${name.replaceAll(" ", "_")}${i}(n) {
  let last = n & 1;
  const o = ${object};
  ${read};
  return String(last);
}
print("${name}: " + read${name.replaceAll(" ", "_")}${i}(1));`,
    ),
  )
  .join("\n")}
[null, undefined].forEach(function (none) { try { none.z; print("no error"); } catch (error) { print(error instanceof TypeError); } });
`;

const PLACES = [
  { prefer: "quick-build", backend: "wasmgc", isOnLibrary: false },
  { prefer: "quick-build", backend: "linear", isOnLibrary: false },
  { prefer: "quick-build", backend: "wasmgc", isOnLibrary: true },
  { prefer: "quick-build", backend: "linear", isOnLibrary: true },
  { prefer: undefined, backend: "wasmgc", isOnLibrary: true },
] as const;
type Place = (typeof PLACES)[number];

describe("what a build without the optimizer's passes computes", { timeout: 120_000 }, () => {
  // The self-checks of a program on the library take ten times as long as its build.
  const checksItself = preparedValidationEnabled();
  afterAll(() => setPreparedValidation(checksItself));
  let library: ReturnType<typeof decodeLibrary>;
  beforeAll(async () => {
    setPreparedValidation(false);
    library = decodeLibrary(await storedLibrary(CONSOLE_IMAGE.text, "mjs", { besideLinear: true }));
  }, 300_000);

  /** The exports of `body`, which has run. Only a program that may print an object is on the library. */
  async function started(body: string, { isOnLibrary, prefer, backend }: Place) {
    const load = vi.fn(() => library);
    const first = isOnLibrary ? "console.log({ on: 1 });" : "console.log('alone');";
    const result = await compileAfterRpc(
      `${first}\nvar print = function (value) { console.log(\`\${value}\`); };\n${body}`,
      {
        ...runnerOptions(),
        prefer,
        ...laneOptions(backend),
        fileName: "test.js",
        libraryImages: [{ source: CONSOLE_IMAGE, load }],
      },
    );
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(load).toHaveBeenCalledTimes(isOnLibrary ? 1 : 0);
    const { exports } = instantiatePreparedArtifact(result).instance;
    (exports.__module_init as () => void)();
    (exports.__drain_microtasks as undefined | (() => void))?.();
    return exports;
  }
  const lines = async (body: string, place: Place): Promise<string[]> =>
    printedText(await started(body, place))
      .split("\n")
      .slice(1, -1);

  describe.each(PLACES)("$prefer, $backend, on a compiled library: $isOnLibrary", (place) => {
    it("converts a value whose conversion nothing uses", async () => {
      expect(await lines(CONVERSIONS, place)).toEqual(await nodeLines(CONVERSIONS));
    });

    it("reads a property whose value nothing uses", async () => {
      expect(await lines(READS, place)).toEqual(await nodeLines(READS));
    });

    it("holds one frame for a chain of tail calls", async () => expect(await lines(DEEP, place)).toEqual(DEEP_LINES));
  });

  it.each([PLACES[0], PLACES[1]])("makes other realms: $prefer, $backend", async (place) => {
    const body = `${PRELUDE}
var other = $262.createRealm().global;
print(other.Array === Array);
print(new other.Array(1) instanceof Array);
try { other.decodeURI("%"); } catch (error) { print([error instanceof URIError, error instanceof other.URIError].join()); }
`;
    expect(await lines(body, place)).toEqual(["false", "false", "false,true"]);
  });

  it.each(Object.entries(AGREEMENT))("a quick build keeps the values of %s", async (_name, body) => {
    const expected = await nodeLines(TARGET + body);
    expect(await lines(TARGET + body, PLACES[0])).toEqual(expected);
    expect(await lines(TARGET + body, PLACES[2])).toEqual(expected);
  });

  it.each([PLACES[0], PLACES[2]])(
    "keeps nothing of the code in memory, on a compiled library: $isOnLibrary",
    async (place) => {
      await started(DEEP, place);
      const kept = codeRows().op.length;
      forgetCode();
      expect(kept).toBe(codeRows().op.length);
    },
  );
});
