// #5226 — an error thrown inside a linked provider must keep its identity in
// the consumer's `catch`.
//
// Reported as a Temporal symptom (test262 asserts error TYPES, so every
// negative-case row through the #4628 provider would fail even when the
// polyfill throws correctly), but nothing about it is Temporal-specific. The
// reduction below uses a throwaway npm package with no Temporal in sight.
//
// ROOT CAUSE (measured on base, 2026-08-31). Wasm matches a `catch` clause by
// TAG IDENTITY, and `ensureExnTag` gave every module its OWN module-local
// `__exn` tag. So a provider's `throw` could never match its consumer's
// `catch $exn`: it fell through to the consumer's `catch_all`, whose recovery
// path calls the `__get_caught_exception` host import — which only ever answers
// a value when a JS frame observed the throw. A wasm→wasm call has no JS frame
// in between, so the binding was `undefined`. Not "an object that lost its
// prototype": the whole value was gone, message included.
//
//   route                                base                 after
//   -------------------------------------------------------------------------
//   direct import, `throw new RangeError`  e === undefined  →  RangeError, msg
//   direct import, `throw new TypeError`   e === undefined  →  TypeError, msg
//   direct import, `throw new Error`       e === undefined  →  Error, msg
//   direct import, `throw {name,message}`  e === undefined  →  the same object
//   provider-MIRROR method call            already correct     unchanged
//
// The fix imports one host-owned `WebAssembly.Tag` (`env.__exn`) into every
// module of a linked graph, so the externref payload — a host-native `Error` —
// is delivered by identity. Nothing is re-minted and nothing is lost, which is
// why the non-Error throw survives too.
//
// The single-module control answers the post-fix values on base already; that
// is what makes this linking-specific rather than a general throw/catch gap.
//
// FIXED SINCE, BY #5247: an exception escaping an exported function to the
// HOST used to surface as a bare `WebAssembly.Exception` — identically in the
// single-module control, which is what identified it as a separate
// export-boundary gap rather than a provider-seam one. #5247 re-points each
// host-facing export at a wrapper that unwraps the `__exn` payload, so the
// `hostBoundary` row below now reads a real RangeError on both lanes. The
// two-lane agreement is kept: it is the property that says export boundary.

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#5226 a provider throw keeps its identity in the consumer", () => {
  itAnswersAsNode([
    [
      "the single-module control answers identically",
      {
        "/main.js": `import { boom } from "./provider";
function d(e) {
  return (e instanceof RangeError ? "RE" : "no-RE") + "|" + (e instanceof Error ? "E" : "no-E") +
    "|" + (typeof e) + "|n=" + String(e && e.name) + "|m=" + String(e && e.message);
}
export function fnRange() { try { boom(1); } catch (e) { return d(e); } return "no-throw"; }
export function fnType() { try { boom(2); } catch (e) { return (e instanceof TypeError ? "TE" : "no-TE") + "|m=" + String(e && e.message); } return "no-throw"; }
export function fnPlain() { try { boom(3); } catch (e) { return (e instanceof Error ? "E" : "no-E") + "|m=" + String(e && e.message); } return "no-throw"; }
export function fnNonError() { try { boom(4); } catch (e) { return (typeof e) + "|n=" + String(e && e.name) + "|m=" + String(e && e.message); } return "no-throw"; }
export function fnFinally() { let seen = "none"; try { try { boom(1); } finally { seen = "finally"; } } catch (e) { return seen + "|" + d(e); } return "no-throw"; }
export function fnRethrow() { try { try { boom(1); } catch (e) { throw e; } } catch (e2) { return d(e2); } return "no-throw"; }
export function fnNoThrow() { return boom(0); }
export function hostBoundary() { boom(1); return 0; }`,
        "/provider.js": `export function boom(k) {
  if (k === 1) throw new RangeError("range-x");
  if (k === 2) throw new TypeError("type-x");
  if (k === 3) throw new Error("plain-x");
  if (k === 4) throw { name: "Weird", message: "w" };
  return 0;
}`,
      },
      {
        fnRange: [],
        fnType: [],
        fnPlain: [],
        fnNonError: [],
        fnFinally: [],
        fnRethrow: [],
        fnNoThrow: [],
        hostBoundary: [],
      },
    ],
    [
      "a provider-mirror method call keeps working",
      {
        "/main.js": `import { NS } from "./provider";
function d(e) {
  return (e instanceof RangeError ? "RE" : "no-RE") + "|" + (e instanceof Error ? "E" : "no-E") +
    "|" + (typeof e) + "|n=" + String(e && e.name) + "|m=" + String(e && e.message);
}
export function mirrorRange() { try { NS.boomM(1); } catch (e) { return d(e); } return "no-throw"; }
export function mirrorNoThrow() { return NS.boomM(0); }`,
        "/provider.js": `export const NS = {
  boomM(k) { if (k === 1) throw new RangeError("range-m"); return 0; },
};`,
      },
      { mirrorRange: [], mirrorNoThrow: [] },
    ],
  ]);
});
