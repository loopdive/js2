// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#743) The whole-program type-DERIVATION flag family, and the one token rule
 * they share.
 *
 * **Stakeholder decision, 2026-08-08: "derive types always; consumers arrive
 * later."** Every member of this family shipped default-OFF and every one of
 * them was kept off by a *benefit* verdict — the pass moved no slots, no
 * allocations, no wall time on acorn (see the "Flag verdict: STAYS OFF" entries
 * throughout `plan/issues/743-whole-program-type-flow-analysis.md`). That
 * criterion is retired: the analysis runs by default and whether a consumer
 * exploits it is decided separately, per consumer. The bar the flip had to
 * clear is therefore *cost*, not payoff — conformance-neutral and affordable at
 * compile time, both measured and recorded in that issue file's
 * "DEFAULTS FLIPPED" section.
 *
 * ## Why this module exists at all
 *
 * `JS2WASM_FNCTOR_CTOR_PARAM_TYPES` is read from THREE places that must agree
 * exactly — the field half (`codegen/fnctor-ctor-param-types.ts`), the legacy
 * param scan (`codegen/declarations/param-return-inference.ts`) and the IR
 * fixpoint's `new`-edge arm (`ir/propagate.ts`). They were three separate
 * inline `=== "1"` comparisons, which was safe only while the answer was a
 * single literal. Under the unset-⇒-ON rule the answer is a small parse, and
 * three copies of a parse drift. The modules cannot share a predicate through
 * any of themselves (`fnctor-ctor-param-types.ts` imports
 * `param-return-inference.ts`, so the reverse import is a cycle, and `ir/`
 * must not depend on `codegen/`), so the predicate lives here: a LEAF with no
 * imports, which nothing can cycle through.
 *
 * The per-pass modules keep their own exported predicates as the public name —
 * they delegate here rather than re-implementing.
 *
 * ## The token rule (the #4241 layout-emit idiom, verbatim)
 *
 * Unset ⇒ ON. `0` / `off` / empty ⇒ OFF. Case-insensitive, whitespace-trimmed.
 * Any other value — including `1`, including a typo — is ON.
 *
 * Boolean-shaped on purpose: there is no numeric knob in this family, so a
 * malformed value cannot half-enable anything. It merely fails to disable,
 * which is the safe direction for a flag whose OFF position exists to be a
 * one-variable revert. The asymmetry is deliberate — `JS2WASM_X=` (empty, the
 * shape a shell emits for an unset variable it forwards anyway) disables,
 * because an empty string is far more likely to mean "I tried to turn this off"
 * than "I tried to turn this on".
 */

/**
 * The family's shared token rule. Exported for the tests that pin the spelling;
 * production code should call one of the named predicates below.
 */
import { readEnv } from "./env.js";

export function derivationFlagEnabled(raw: string | undefined): boolean {
  if (raw === undefined) return true;
  const norm = raw.trim().toLowerCase();
  return norm !== "" && norm !== "0" && norm !== "off";
}

/**
 * (#4415) Per-compile memo for the seven predicates below.
 *
 * `process.env.X` is not a property read — V8 goes to the real environ block
 * every time, measured **85x slower** than a cached boolean (2M reads: 507 ms
 * vs 6 ms). These predicates are called from the hot lowering path, and a CPU
 * profile of 40 steady-state test262 compiles put
 * `fnctorCtorParamTypesFlagEnabled` at **2.3% of total compile time** — ~12 ms
 * per compile, i.e. tens of thousands of env reads, to answer a question whose
 * answer cannot change while a compile is running.
 *
 * Memoised per compile rather than per process because ~244 sites under
 * `tests/` set and delete these variables between compiles; a module constant
 * would silently freeze the first value and break them. {@link
 * resetDerivationFlagCache} is called once at the start of each compile, so a
 * test's `process.env.X = "0"` is picked up by the next compile — the only
 * point at which it could ever have taken effect anyway.
 */
const flagCache = new Map<string, boolean>();

/** `derivationFlagEnabled(process.env[name])`, read at most once per compile. */
function cachedFlag(name: string): boolean {
  const hit = flagCache.get(name);
  if (hit !== undefined) return hit;
  const value = derivationFlagEnabled(readEnv(name));
  flagCache.set(name, value);
  return value;
}

/**
 * `JS2WASM_FNCTOR_CTOR_PARAM_TYPES` — the #743 satellite: constructor-parameter
 * and `this`-field-read facts from the whole-module call graph, consumed f64-only
 * by `codegen/fnctor-ctor-param-types.ts`.
 *
 * ON also runs the #4246 satellite passes, which have no gate of their own
 * because they are unreachable without this one: receiver-provenance
 * attribution (`legacy/ir-bridge/fnctor-receiver-provenance.ts`), function-local bindings
 * (`legacy/ir-bridge/fnctor-local-bindings.ts`) and the string substrate
 * (`legacy/ir-bridge/fnctor-string-producers.ts`), all composed into the satellite evaluator
 * by `legacy/ir-bridge/fnctor-eval-extensions.ts`. That is the compile-time cost this flip
 * had to price: the satellite fixpoint now runs on every standalone compile.
 */
export function fnctorCtorParamTypesFlagEnabled(): boolean {
  return cachedFlag("JS2WASM_FNCTOR_CTOR_PARAM_TYPES");
}
