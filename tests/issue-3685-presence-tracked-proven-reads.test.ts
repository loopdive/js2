/**
 * #3685 step 2 — admit PRESENCE-TRACKED externref fields into the
 * proven-receiver inline read.
 *
 * A field that the constructor sets only under a condition reads as `undefined` before it is set, not as `null` or a
 * zero, and as its value afterwards. Every answer is checked against the same source run as JavaScript.
 */
import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const SOURCE = `
function Node(pos, v) {
  this.start = pos;
  this.type = "T";
  if (pos > 0) { this.label = v; }
}
export function readBeforeAssign() { var n = new Node(0, "L5"); return n.label === undefined ? 1 : 0; }
export function readAfterAssign() { var n = new Node(2, "L5"); return n.label === "L5" ? 1 : 0; }
export function absentIsNotNull() { var n = new Node(0, "L5"); return n.label === null ? 1 : 0; }
export function typeofAbsent() { var n = new Node(0, "L5"); return typeof n.label === "undefined" ? 1 : 0; }
export function plainFieldStillReads() { var n = new Node(9, "L5"); return n.start; }
`;

const EXPORT_NAMES = [
  "readBeforeAssign",
  "readAfterAssign",
  "absentIsNotNull",
  "typeofAbsent",
  "plainFieldStillReads",
] as const;

async function buildStandalone(): Promise<Record<string, () => unknown>> {
  return js2Exports(SOURCE, { fileName: "t.mjs", skipSemanticDiagnostics: true });
}

function evaluateAsPlainJs(): Record<string, () => unknown> {
  const body = `${SOURCE.replace(/export /g, "")}\nreturn { ${EXPORT_NAMES.join(", ")} };`;
  return new Function(body)() as Record<string, () => unknown>;
}

describe("#3685 step 2 — presence-tracked proven-receiver field reads", () => {
  it("matches plain JS before and after the field is ever assigned", async () => {
    const wasm = await buildStandalone();
    const js = evaluateAsPlainJs();
    for (const name of EXPORT_NAMES) {
      expect(`${name}=${String(wasm[name]?.())}`).toBe(`${name}=${String(js[name]?.())}`);
    }
    // Spelled out, so a change to the JS control cannot quietly relax the pin:
    // absent reads as `undefined` (1), is NOT null (0), `typeof` says
    // "undefined" (1), and the assigned read yields the value (1).
    expect(wasm.readBeforeAssign?.()).toBe(1);
    expect(wasm.readAfterAssign?.()).toBe(1);
    expect(wasm.absentIsNotNull?.()).toBe(0);
    expect(wasm.typeofAbsent?.()).toBe(1);
  });
});
