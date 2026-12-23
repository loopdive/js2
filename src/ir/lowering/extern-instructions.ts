// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `extern.*`: construction, method calls, property reads and writes on extern-class values, and regex literals.
 */
import type { IrInstr } from "../nodes.js";
import { irImportFuncRef } from "../callable-bindings.js";
import { type IrBodyLoweringContext, unhandledInstruction } from "./body-context.js";

type ExternInstr = Extract<
  IrInstr,
  { kind: "extern.new" | "extern.call" | "extern.prop" | "extern.propSet" | "extern.regex" }
>;

export function emitExternInstr<S>(instr: ExternInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue } = ctx;
  switch (instr.kind) {
    // Slice 10 (#1169i) — extern class ops. All five forms delegate to
    // host imports registered by the legacy `collectUsedExternImports`
    // pass (see `src/codegen/index.ts:6114`), which scans the AST
    // before the IR runs. By the time we reach this case, the funcMap
    // contains stable indices for `<className>_new`,
    // `<className>_<method>`, and `<className>_get_<prop>` /
    // `<className>_set_<prop>`. The resolver's `resolveFunc` looks
    // them up by name.
    case "extern.new": {
      const importName = `${instr.importPrefix}_new`;
      const fn = resolver.resolveFunc(instr.provider ?? irImportFuncRef("env", importName));
      for (const a of instr.args) emitValue(a, out);
      emitter.pushRaw(out, { op: "call", funcIdx: fn });
      return;
    }
    case "extern.call": {
      const importName = `${instr.className}_${instr.method}`;
      const fn = resolver.resolveFunc(instr.provider ?? irImportFuncRef("env", importName));
      emitValue(instr.receiver, out);
      for (const a of instr.args) emitValue(a, out);
      emitter.pushRaw(out, { op: "call", funcIdx: fn });
      return;
    }
    case "extern.prop": {
      const importName = `${instr.className}_get_${instr.property}`;
      const fn = resolver.resolveFunc(instr.provider ?? irImportFuncRef("env", importName));
      emitValue(instr.receiver, out);
      emitter.pushRaw(out, { op: "call", funcIdx: fn });
      return;
    }
    case "extern.propSet": {
      const importName = `${instr.className}_set_${instr.property}`;
      const fn = resolver.resolveFunc(instr.provider ?? irImportFuncRef("env", importName));
      emitValue(instr.receiver, out);
      emitValue(instr.value, out);
      emitter.pushRaw(out, { op: "call", funcIdx: fn });
      return;
    }
    case "extern.regex": {
      // (#7106 lever R) A host-free lane constructs it in-module.
      if (instr.provider) {
        emitter.emitCall(resolver.resolveFunc(instr.provider), out);
        return;
      }
      // Mirror the legacy `compileRegExpLiteral` pattern (see
      // `src/codegen/typeof-delete.ts:158`):
      //   <emit pattern as string literal>
      //   <emit flags as string literal>
      //   call $RegExp_new
      // The resolver's `emitStringConst` takes care of host-strings vs
      // native-strings — the host-strings backend uses `global.get` of
      // a pre-registered string global; native-strings inlines the
      // `array.new_fixed` + `struct.new`. Both produce a Wasm value
      // compatible with the `RegExp_new` import's externref params.
      const patternOps = resolver.emitStringConst?.(instr.pattern);
      if (!patternOps) {
        throw new Error(`ir/lower: resolver cannot emit string.const for regex pattern (${func.name})`);
      }
      for (const o of patternOps) emitter.pushRaw(out, o);
      const flagsOps = resolver.emitStringConst?.(instr.flags);
      if (!flagsOps) {
        throw new Error(`ir/lower: resolver cannot emit string.const for regex flags (${func.name})`);
      }
      for (const o of flagsOps) emitter.pushRaw(out, o);
      const fn = resolver.resolveFunc(irImportFuncRef("env", "RegExp_new"));
      emitter.pushRaw(out, { op: "call", funcIdx: fn });
      return;
    }
    default:
      unhandledInstruction(instr, "emitExternInstr");
  }
}
