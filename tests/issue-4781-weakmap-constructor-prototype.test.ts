/**
 * #4781 — the ES2015 WeakMap constructor is a built-in function, so
 * `Object.getPrototypeOf(WeakMap)` must be the intrinsic Function.prototype.
 * Keep the nearby constructor and instance-operation rows as controls for the
 * narrow getPrototypeOf lowering.
 */
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";
import { runTest262File } from "./test262-runner.js";

afterEach(yieldToRpc);

const TARGET = "built-ins/WeakMap/prototype-of-weakmap.js";
const CONTROLS = [
  "built-ins/WeakMap/prototype/prototype-attributes.js",
  "built-ins/WeakMap/no-iterable.js",
  "built-ins/WeakMap/length.js",
  "built-ins/WeakMap/is-a-constructor.js",
  "built-ins/WeakMap/prototype/set/set.js",
  "built-ins/WeakMap/prototype/has/has.js",
] as const;

describe("#4781 — WeakMap constructor prototype identity", () => {
  it.each([TARGET, ...CONTROLS])("%s passes", async (file) => {
    const result = await runTest262File(join("test262/test", file), "built-ins/WeakMap", 120_000);
    expect(result.status, `${file}: ${result.reason ?? result.error ?? ""}`).toBe("pass");
  });
});
