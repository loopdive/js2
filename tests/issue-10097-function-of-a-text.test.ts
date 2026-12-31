// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10097) Libraries ask with `new Function(…)` in a `try` whether the host lets them make code. With `unsupportedCode:
// "throw"` a `Function` whose text is no source of the program throws where it runs, so the function around it goes on.
import { expect, it } from "vitest";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { UNSUPPORTED_PREFIX } from "../src/ir/control-flow/unsupported-throws.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

it("runs the catch and the finally around a Function that is refused", async () => {
  // js2 makes no source of a text with an HTML-like comment.
  const source = `
function made(make) { let steps = "a"; try { make(); steps += "b"; } catch (e) { steps += e.name; } finally { steps += "c"; } return steps; }
console.log(made(() => new Function("", "'x' <!-- y")));
function allowed() { try { new Function("", "'x' <!-- y"); return "yes"; } catch (e) { return e.message; } }
console.log(allowed());
console.log(made(() => new Function("return 1")));`;
  const result = await compileAfterRpc(source, { ...runnerOptions(), unsupportedCode: "throw" });
  expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  const { exports } = instantiatePreparedArtifact(result).instance;
  (exports.__module_init as () => void)();
  const printed: string[] = [];
  captureNativeStdout(exports, (line: string) => printed.push(line));
  expect(printed).toEqual(["aErrorc", `${UNSUPPORTED_PREFIX}Function(…) (dynamic code) (test.js:4:1)`, "abc"]);
}, 240_000);
