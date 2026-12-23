// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Eagerly buffered generators: `gen.push`, `gen.yieldStar`, `gen.setReturn` and the `gen.epilogue` that builds
 * the generator object.
 */
import { type IrFuncRef, type IrInstr, asVal } from "../nodes.js";
import { type IrBodyLoweringContext, requirePreparedProvider, unhandledInstruction } from "./body-context.js";

type GeneratorInstr = Extract<IrInstr, { kind: "gen.push" | "gen.epilogue" | "gen.yieldStar" | "gen.setReturn" }>;

export function emitGeneratorInstr<S>(instr: GeneratorInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue, typeOf, slotWasmIdx } = ctx;
  switch (instr.kind) {
    // Slice 7a/7b (#1169f): generator ops.
    case "gen.push": {
      // Dispatch on the value's IrType to pick the typed
      // `__gen_push_*` host import. Slice 7b widens the dispatch:
      //
      //   { kind: "val", val.kind: "f64" }       → __gen_push_f64
      //   { kind: "val", val.kind: "i32" }       → __gen_push_i32  (booleans)
      //   anything else (externref / ref /
      //     ref_null / string / object / class)  → __gen_push_ref
      //
      // The from-ast lowerer (`lowerYield`) is responsible for
      // ensuring non-primitive yield values are coerced to externref
      // BEFORE reaching `gen.push`. The lowerer here trusts that
      // contract: any non-(f64/i32) value-IrType is presumed to be
      // a reference type that the host can tag via
      // `__gen_push_ref(buf, externref)`. The `extern.convert_any`
      // operation embedded in the upstream `coerce.to_externref`
      // takes any reference-shaped value and yields an externref
      // suitable for the import's signature.
      if (func.generatorBufferSlot === undefined) {
        throw new Error(`ir/lower: gen.push requires func.generatorBufferSlot (${func.name})`);
      }
      // (#3526 F1-S4) The typed `__gen_push_f64` / `_i32` / `_ref` symbol is
      // no longer re-derived here: `attachIrGeneratorSupport` derived it from
      // the SAME value type before freeze, and that attachment is now the
      // only authority (the local derivation existed solely to feed the
      // retired `?? irRuntimeFuncRef(importName)` fallback).
      //
      // The type READ stays, and is load-bearing: `typeOf` throws for a value
      // this map cannot type, which demotes the owner. Dropping the read
      // would silently admit a population lowering previously refused, so it
      // is kept exactly where it was rather than deleted with its consumer.
      void typeOf(instr.value);
      // #2951 — prefer the sealed provider so lowering consumes exactly the
      // callable prepared-component dependency discovery proved.
      const fnIdx = resolver.resolveFunc(requirePreparedProvider(instr.provider, "gen.push", func.name));
      // Stack: buffer, value → (void); call __gen_push_*.
      emitter.pushRaw(out, {
        op: "local.get",
        index: slotWasmIdx(func.generatorBufferSlot),
      });
      emitValue(instr.value, out);
      emitter.pushRaw(out, { op: "call", funcIdx: fnIdx });
      return;
    }
    case "gen.epilogue": {
      // Emit `__create_generator(buffer, ref.null.extern)`. The
      // pendingThrow argument is always `ref.null.extern` in slice 7a
      // (we don't yet wrap the body in a try/catch — see the doc on
      // IrInstrGenEpilogue for the deferred-throw caveat).
      if (func.generatorBufferSlot === undefined) {
        throw new Error(`ir/lower: gen.epilogue requires func.generatorBufferSlot (${func.name})`);
      }
      const fnIdx = resolver.resolveFunc(requirePreparedProvider(instr.provider, "gen.epilogue", func.name));
      emitter.pushRaw(out, {
        op: "local.get",
        index: slotWasmIdx(func.generatorBufferSlot),
      });
      emitter.emitNull({ kind: "val", val: { kind: "externref" } }, out);
      emitter.pushRaw(out, { op: "call", funcIdx: fnIdx });
      return;
    }
    // Slice 7b (#1169f): yield* delegation.
    case "gen.yieldStar": {
      // Emit `__gen_yield_star(buffer, inner)`. The `inner` SSA
      // value MUST be externref-typed by upstream coercion (the
      // from-ast layer inserts `coerce.to_externref` before this
      // instr). The host helper iterates `inner` via
      // `Symbol.iterator` and pushes each yielded value into the
      // outer buffer (see `runtime.ts:2999`).
      if (func.generatorBufferSlot === undefined) {
        throw new Error(`ir/lower: gen.yieldStar requires func.generatorBufferSlot (${func.name})`);
      }
      const fnIdx = resolver.resolveFunc(requirePreparedProvider(instr.provider, "gen.yieldStar", func.name));
      emitter.pushRaw(out, {
        op: "local.get",
        index: slotWasmIdx(func.generatorBufferSlot),
      });
      emitValue(instr.inner, out);
      emitter.pushRaw(out, { op: "call", funcIdx: fnIdx });
      return;
    }
    // #2951: generator `return <value>` — stash the value on the buffer
    // via `__gen_set_return(buf, value)` (signature `(externref, externref)
    // → void`, registered in `addGeneratorImports`). Mirrors legacy
    // `compileReturnStatement` (`codegen/statements/control-flow.ts:144`).
    // The value MUST be BOXED to externref before the call:
    //   f64        → `__box_number`
    //   i32        → `f64.convert_i32_s` then `__box_number`
    //   ref/ref_null → `extern.convert_any`
    //   externref  → pass through (from-ast already coerced ref-shaped
    //                values to externref, so this is the common arm)
    // If `__box_number` is unresolvable (e.g. a lane with no host boxing),
    // `resolveFunc` THROWS — which demotes the whole function to legacy
    // (integration.ts catch), never emitting a raw f64 arg that would fail
    // Wasm validation against the `(externref, externref)` signature.
    case "gen.setReturn": {
      if (func.generatorBufferSlot === undefined) {
        throw new Error(`ir/lower: gen.setReturn requires func.generatorBufferSlot (${func.name})`);
      }
      const setReturnIdx = resolver.resolveFunc(requirePreparedProvider(instr.provider, "gen.setReturn", func.name));
      const valueT = asVal(typeOf(instr.value));
      // (#3526 F1-S3) The boxing callable has ONE authority — the frozen
      // runtime manifest, attached by `attachIrGeneratorSupport`. There is no
      // `?? irRuntimeFuncRef("__box_number")` fallback any more: attachment
      // was traced total on the only path that reaches here (every generator
      // owner is attached at `integration.ts` before Phase 3, nothing joins
      // the lowered set afterwards, and a `gen.setReturn` spliced into a
      // non-generator owner is already rejected by the buffer-slot guard
      // above). A missing attachment is therefore a preparation defect, and
      // failing closed demotes the owner instead of silently re-deciding the
      // symbol here.
      const boxRef = (): IrFuncRef => {
        if (!instr.boxProvider) {
          throw new Error(`ir/lower: gen.setReturn numeric stash has no prepared boxing provider (${func.name})`);
        }
        return instr.boxProvider;
      };
      // buffer (arg 0)
      emitter.pushRaw(out, {
        op: "local.get",
        index: slotWasmIdx(func.generatorBufferSlot),
      });
      // value (arg 1), boxed to externref
      emitValue(instr.value, out);
      if (valueT?.kind === "f64") {
        // pushraw-ok(#2951): plain call op — boxes the f64 return value to externref, mirrors the gen.setReturn contract above
        emitter.pushRaw(out, { op: "call", funcIdx: resolver.resolveFunc(boxRef()) });
      } else if (valueT?.kind === "i32") {
        emitter.pushRaw(out, { op: "f64.convert_i32_s" });
        // pushraw-ok(#2951): plain call op — boxes the widened i32 return value to externref, same contract as the f64 arm
        emitter.pushRaw(out, { op: "call", funcIdx: resolver.resolveFunc(boxRef()) });
      } else if (valueT?.kind === "ref" || valueT?.kind === "ref_null") {
        emitter.emitToExternref(out);
      }
      // externref: already the right Wasm type — no coercion.
      emitter.pushRaw(out, { op: "call", funcIdx: setReturnIdx });
      return;
    }
    default:
      unhandledInstruction(instr, "emitGeneratorInstr");
  }
}
