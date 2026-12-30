// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { commands, printed } from "./helpers/commands-with-threads.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const source = `
function tryLength(C, value) {
  try {
    console.log("length", new C(value).length);
  } catch (e) {
    console.log(e instanceof RangeError, e.name, e.message);
  }
}
try { new Uint8Array(Number.MAX_SAFE_INTEGER + 1); }
catch (e) { console.log(e.message); }
tryLength(Int16Array, -1.25);
tryLength(Float32Array, "-02.7");
tryLength(Uint8ClampedArray, -Infinity);
tryLength(BigInt64Array, Infinity);
tryLength(Uint8Array, -0.75);
tryLength(Int8Array, 2.9);
tryLength(Uint16Array, "NaN");
tryLength(Uint32Array, undefined);
tryLength(Float64Array, {length: 2});
try { new Uint8Array(1n); } catch (e) { console.log(e instanceof TypeError); }
try { new Uint8Array(Symbol()); } catch (e) { console.log(e instanceof TypeError); }
try { BigInt.asIntN(-1, 0n); } catch (e) { console.log(e.name, e.message); }
`;

it.each(["wasi", "linear"] as const)(
  "reports the original TypedArray length and preserves conversions on %s",
  async (target) => {
    const out = printed(source);
    expect(out).toContain("Invalid typed array length: 9007199254740992");
    expect(out).toContain("Invalid typed array length: -02.7");
    const { binary } = await commands(source, { target, ir: true, skipSemanticDiagnostics: true });
    expect(await runWasiModule(binary)).toEqual({ status: 0, out, err: "" });
  },
  300_000,
);
