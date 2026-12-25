// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9384 — a member of `import.meta` that a compiled module does not have is refused where it is asked for, so it costs
// a program only the statement that asks (with `unsupportedCode: "throw"`) or the function (without).
import { describe, expect, it } from "vitest";
import { requiredPreparedAbortBodies, requiredPreparedUnsupportedCode } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

async function run(source: string, unsupportedCode?: "throw") {
  const options = { ...runnerOptions(), fileName: "entry.mjs", scriptGoal: false, moduleGoal: true, unsupportedCode };
  const result = await compileMultiAfterRpc({ "entry.mjs": source }, "entry.mjs", options);
  expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  const { exports } = instantiatePreparedArtifact(result).instance;
  (exports.__module_init as () => void)();
  const printed: string[] = [];
  captureNativeStdout(exports, (line: string) => printed.push(line));
  return { printed, result };
}

describe("#9384 a member of import.meta that a compiled module does not have", () => {
  it(
    "throws where it is asked for, and the code around it runs",
    async () => {
      const { printed, result } = await run(
        `const directory = (known) => { if (known) return known; const { dirname } = import.meta; return dirname; };
console.log(directory("a"));
try { directory(); } catch (error) { console.log(error.message); }
let require;
try { require = import.meta.url; } catch { require = "none"; }
console.log(require);`,
        "throw",
      );
      const reason = "import.meta.dirname: a compiled module has no file";
      expect(printed).toEqual(["a", `Not supported by js2: ${reason} (entry.mjs:1:57)`, "none"]);
      expect(requiredPreparedUnsupportedCode(result)!.filter(({ kind }) => kind === "code")).toHaveLength(2);
    },
    SLOW,
  );

  it(
    "costs a function that nothing calls its body by default",
    async () => {
      const { printed, result } = await run(`function where() { return import.meta.url; }
console.log(typeof where);`);
      expect(printed).toEqual(["function"]);
      expect(requiredPreparedAbortBodies(result)!.map(({ name }) => name)).toEqual(["where"]);
    },
    SLOW,
  );
});
