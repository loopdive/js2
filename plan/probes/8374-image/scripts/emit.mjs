// src/wasm/physical/type-layout.ts
function indexPhysicalTypes(types) {
  const entries = [];
  const recordRanges = [];
  const explicitGroups = [];
  for (let recordIndex = 0; recordIndex < types.length; recordIndex++) {
    const record = types[recordIndex];
    if (!Object.hasOwn(types, recordIndex) || !record) throw new Error("missing type record");
    const members2 = record.kind === "rec" ? record.types : [record];
    if (!members2.length) throw new Error("empty recursive type reservation has no physical member");
    const start = entries.length;
    for (let memberIndex = 0; memberIndex < members2.length; memberIndex++) {
      const definition = members2[memberIndex];
      if (!Object.hasOwn(members2, memberIndex) || !definition) throw new Error("missing recursive type member");
      if (definition.kind === "rec") throw new Error("nested rec wrappers are not Wasm subtype members");
      if (definition.kind === "sub" && !["func", "struct", "array"].includes(definition.type?.kind))
        throw new Error("nested rec/sub wrappers are not Wasm subtype members");
      if (definition.kind === "sub" && definition.type.kind === "struct" && definition.type.superTypeIdx !== void 0) {
        throw new Error("double subtype wrappers are not Wasm subtype members");
      }
      entries.push({
        typeIndex: entries.length,
        recordIndex,
        ...(record.kind === "rec" ? { memberIndex } : {}),
        definition,
      });
    }
    const range = { start, end: entries.length - 1, recordIndex };
    recordRanges.push(range);
    if (record.kind === "rec") explicitGroups.push(range);
  }
  return { entries, recordRanges, explicitGroups };
}
function physicalTypeDefinition(types, typeIndex) {
  let start = 0;
  for (const record of types) {
    if (record.kind !== "rec") {
      if (start === typeIndex) return record;
      start++;
      continue;
    }
    const member = record.types[typeIndex - start];
    if (member) return member;
    start += record.types.length;
  }
  return void 0;
}
function planPhysicalTypeSection(table2, forcedGroups = []) {
  const { entries, explicitGroups } = table2;
  const checkIndex2 = (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= entries.length)
      throw new RangeError(`type index out of range: ${index} (count ${entries.length})`);
  };
  const references = entries.map(({ definition, typeIndex }) => {
    const refs = [];
    const value = (v) => {
      if (v.kind === "ref" || v.kind === "ref_null") {
        checkIndex2(v.typeIdx);
        refs.push(v.typeIdx);
      }
    };
    const parent = (index) => {
      checkIndex2(index);
      if (index >= typeIndex) throw new Error(`supertype ${index} must precede subtype ${typeIndex}`);
    };
    if (definition.kind === "sub" && definition.superType !== null) parent(definition.superType);
    const payload = definition.kind === "sub" ? definition.type : definition;
    switch (payload.kind) {
      case "func":
        payload.params.forEach(value);
        payload.results.forEach(value);
        break;
      case "struct":
        if (payload.superTypeIdx !== void 0 && payload.superTypeIdx !== -1) parent(payload.superTypeIdx);
        for (const field7 of payload.fields) value(field7.type);
        break;
      case "array":
        value(payload.element);
        break;
      default:
        throw new Error("nested rec/sub wrappers are not Wasm subtype members");
    }
    return refs;
  });
  for (const [start, end] of forcedGroups) {
    checkIndex2(start);
    checkIndex2(end);
    if (end < start) throw new Error("invalid forced type group interval");
    for (const explicit of explicitGroups) {
      if (start <= explicit.end && end >= explicit.start && (start !== explicit.start || end !== explicit.end))
        throw new Error("forced group would split or merge an explicit rec group");
    }
  }
  const groups = [];
  for (let start = 0; start < entries.length; ) {
    const explicit = explicitGroups.find((group) => group.start === start);
    let end = explicit?.end ?? start;
    for (let scan = start; scan <= end; scan++) {
      for (const target2 of references[scan]) end = Math.max(end, target2);
      for (const [forcedStart, forcedEnd] of forcedGroups) {
        if (forcedStart <= end && forcedEnd >= start) end = Math.max(end, forcedEnd);
      }
      if (explicit && end !== explicit.end) throw new Error("reference would merge an explicit rec group");
      if (!explicit && explicitGroups.some((group) => start <= group.end && end >= group.start))
        throw new Error("reference would merge an explicit rec group");
    }
    groups.push({
      start,
      end,
      recursive: !!explicit || end > start,
      ...(explicit ? { explicitRecordIndex: explicit.recordIndex } : {}),
    });
    start = end + 1;
  }
  for (const [start, end] of forcedGroups) {
    if (!groups.some((group) => group.start === start && group.end === end))
      throw new Error("canonical runtime rec-group merged with an adjacent type");
  }
  return { groups };
}

// src/emit/binary.ts
import { writeFileSync } from "node:fs";

// src/wasm/model/instruction-walk.ts
function walkInstructionArrays(instrs, visitor, visitedArrays) {
  const stack = [{ arr: instrs, i: 0 }];
  visitedArrays?.add(instrs);
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.i >= top.arr.length) {
      stack.pop();
      continue;
    }
    const instr = top.arr[top.i++];
    visitor(instr);
    const children = [];
    walkChildren(instr, (c) => children.push(c));
    for (let j = children.length - 1; j >= 0; j--) {
      const child = children[j];
      if (visitedArrays?.has(child)) continue;
      visitedArrays?.add(child);
      stack.push({ arr: child, i: 0 });
    }
  }
}
function walkInstructions(instrs, visitor) {
  walkInstructionArrays(instrs, visitor, void 0);
}
function walkInstructionDag(instrs, visitor, visitedArrays = /* @__PURE__ */ new WeakSet()) {
  if (visitedArrays.has(instrs)) return;
  walkInstructionArrays(instrs, visitor, visitedArrays);
}
function walkChildren(instr, fn) {
  const a = instr;
  if (a.body && Array.isArray(a.body)) fn(a.body);
  if (a.then && Array.isArray(a.then)) fn(a.then);
  if (a.else && Array.isArray(a.else)) fn(a.else);
  if (a.catches && Array.isArray(a.catches)) {
    for (const c of a.catches) {
      if (Array.isArray(c.body)) fn(c.body);
    }
  }
  if (a.catchAll && Array.isArray(a.catchAll)) fn(a.catchAll);
}
function isLocalAccess(op) {
  return op.op === "local.get" || op.op === "local.set" || op.op === "local.tee";
}
function rewriteChildren(op, rewrite) {
  switch (op.op) {
    case "block":
    case "loop":
    case "try_table":
      return { ...op, body: rewrite(op.body) };
    case "if":
      return { ...op, then: rewrite(op.then), ...(op.else && { else: rewrite(op.else) }) };
    case "try":
      return {
        ...op,
        body: rewrite(op.body),
        catches: op.catches.map((entry) => ({ ...entry, body: rewrite(entry.body) })),
        ...(op.catchAll && { catchAll: rewrite(op.catchAll) }),
      };
    default:
      return op;
  }
}

// src/wasm/physical/function-handles.ts
var STABLE_FUNC_BASE = 1 << 21;

// src/emit/resolve-layout.ts
function absoluteFuncIndexCached(mod, numImportFuncs, h) {
  if (h === void 0 || h === null || Number.isNaN(h)) {
    const dropped = mod.strictDroppedHostImports;
    const coupling =
      dropped && dropped.length > 0
        ? ` Under --no-host-imports / standalone strict mode the strict gate dropped these host import(s), one of which was baked into a compiled helper body rather than degrading cleanly: ${dropped
            .map((d) => `${d.module}.${d.name}`)
            .join(
              ", ",
            )}. This feature has no Wasm-native standalone path yet \u2014 provide one, or keep the feature off the strict path (see the preceding host-import degrade diagnostics; #2961/#3009).`
        : ` No dropped host imports were recorded, so this is a codegen producer bug: a call/ref instr was emitted with an undefined function target.`;
    throw new Error(
      `absoluteFuncIndex: unresolved call target (funcIdx=${String(h)}) baked into a compiled function body \u2014 the call has no resolvable function index.${coupling}`,
    );
  }
  if (h < STABLE_FUNC_BASE) return h;
  const pos = mod.funcOrdinalToPosition[h - STABLE_FUNC_BASE];
  if (pos === void 0 || Number.isNaN(pos)) {
    throw new Error(`absoluteFuncIndex: stable handle ${h} (ordinal ${h - STABLE_FUNC_BASE}) has no recorded position`);
  }
  return numImportFuncs + pos;
}
function resolveLayout(mod) {
  let numImportFuncs = 0;
  for (const imp of mod.imports) if (imp.desc.kind === "func") numImportFuncs++;
  return {
    func: (h) => absoluteFuncIndexCached(mod, numImportFuncs, h),
    global: (h) => h,
    type: (h) => h,
  };
}

// src/emit/wat.ts
var watLayout = null;
function resolveFuncIdx(h) {
  return watLayout ? watLayout.func(h) : h;
}
function computeInlineableTypes(mod) {
  const refCount = /* @__PURE__ */ new Map();
  const nonFuncRef = /* @__PURE__ */ new Set();
  const bump = (idx) => refCount.set(idx, (refCount.get(idx) ?? 0) + 1);
  const markNonFunc = (idx) => {
    bump(idx);
    nonFuncRef.add(idx);
  };
  for (const imp of mod.imports) {
    if (imp.desc.kind === "func") markNonFunc(imp.desc.typeIdx);
  }
  for (const tag of mod.tags) {
    markNonFunc(tag.typeIdx);
  }
  for (const f of mod.functions) {
    bump(f.typeIdx);
    walkInstrs(f.body, (instr) => {
      if (instr.op === "call_indirect") markNonFunc(instr.typeIdx);
      if (instr.op === "call_ref" || instr.op === "return_call_ref") markNonFunc(instr.typeIdx);
    });
    walkBlockTypes(f.body, (bt) => {
      if (bt.kind === "type") markNonFunc(bt.typeIdx);
    });
  }
  const inlineable = /* @__PURE__ */ new Set();
  for (let i = 0; i < mod.types.length; i++) {
    const t = mod.types[i];
    if (t.kind === "func" && (refCount.get(i) ?? 0) === 1 && !nonFuncRef.has(i)) {
      inlineable.add(i);
    }
  }
  return inlineable;
}
var walkInstrs = walkInstructions;
function walkBlockTypes(instrs, visitor) {
  walkInstructions(instrs, (instr) => {
    if ("blockType" in instr) {
      visitor(instr.blockType);
    }
  });
}
function escapeWatString(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 92) out += "\\\\";
    else if (ch === 34) out += '\\"';
    else if (ch === 10) out += "\\n";
    else if (ch === 13) out += "\\r";
    else if (ch === 9) out += "\\t";
    else if (ch < 32 || ch === 127) {
      out += "\\" + ch.toString(16).padStart(2, "0");
    } else {
      out += s[i];
    }
  }
  return out;
}
function emitWat(mod, opts) {
  const lines = [];
  const indent = (depth2) => "  ".repeat(depth2);
  const explicit = mod.types.some((type) => type.kind === "rec");
  const physicalTable = explicit ? indexPhysicalTypes(mod.types) : void 0;
  const typeDefinitions = physicalTable?.entries.map((entry) => entry.definition) ?? mod.types;
  const inlineableTypes = explicit ? /* @__PURE__ */ new Set() : computeInlineableTypes(mod);
  watLayout = resolveLayout(mod);
  lines.push("(module");
  if (physicalTable) {
    const forced = mod.canonicalRuntimeRecGroup
      ? [[mod.canonicalRuntimeRecGroup.start, mod.canonicalRuntimeRecGroup.end]]
      : [];
    for (const { start, end, recursive } of planPhysicalTypeSection(physicalTable, forced).groups) {
      if (recursive) lines.push("  (rec");
      for (let i = start; i <= end; i++) {
        lines.push(`${indent(recursive ? 2 : 1)}${formatTypeDef(typeDefinitions[i], i, true)}`);
      }
      if (recursive) lines.push("  )");
    }
  } else {
    for (let i = 0; i < mod.types.length; i++) {
      lines.push(`${indent(1)}${formatTypeDef(mod.types[i], i)}`);
    }
  }
  for (const imp of mod.imports) {
    const desc =
      imp.desc.kind === "func"
        ? `(func $${imp.name}_import (type ${imp.desc.typeIdx}))`
        : imp.desc.kind === "global"
          ? `(global $${imp.name} ${imp.desc.mutable ? `(mut ${formatValType(imp.desc.type)})` : formatValType(imp.desc.type)})`
          : imp.desc.kind === "table"
            ? `(table ${imp.desc.min} ${imp.desc.max ?? ""} ${imp.desc.elementType})`
            : imp.desc.kind === "memory"
              ? `(memory ${imp.desc.min}${imp.desc.max !== void 0 ? ` ${imp.desc.max}` : ""})`
              : `(tag (type ${imp.desc.typeIdx}))`;
    lines.push(`${indent(1)}(import "${escapeWatString(imp.module)}" "${escapeWatString(imp.name)}" ${desc})`);
  }
  for (const g of mod.globals) {
    const mutStr = g.mutable ? `(mut ${formatValType(g.type)})` : formatValType(g.type);
    const initStr = g.init.map((i) => formatInstr(i, 0)).join(" ");
    lines.push(`${indent(1)}(global $${g.name} ${mutStr} (${initStr}))`);
  }
  for (const t of mod.tables) {
    lines.push(`${indent(1)}(table ${t.min} ${t.max !== void 0 ? t.max : ""} ${t.elementType})`);
  }
  if (mod.memories) {
    for (const mem of mod.memories) {
      if (mem.max !== void 0) {
        lines.push(`${indent(1)}(memory ${mem.min} ${mem.max})`);
      } else {
        lines.push(`${indent(1)}(memory ${mem.min})`);
      }
    }
  }
  for (const elem of mod.elements) {
    const offsetStr = elem.offset.map((i) => formatInstr(i, 0)).join(" ");
    const funcStr = elem.funcIndices.map(resolveFuncIdx).join(" ");
    const tableStr = elem.tableIdx === 0 ? "" : ` (table ${elem.tableIdx})`;
    lines.push(`${indent(1)}(elem${tableStr} (offset ${offsetStr}) func ${funcStr})`);
  }
  if (mod.declaredFuncRefs.length > 0) {
    const funcStr = mod.declaredFuncRefs
      .map(resolveFuncIdx)
      .sort((a, b) => a - b)
      .join(" ");
    lines.push(`${indent(1)}(elem declare func ${funcStr})`);
  }
  for (let i = 0; i < mod.tags.length; i++) {
    const tag = mod.tags[i];
    lines.push(`${indent(1)}(tag $${tag.name} (type ${tag.typeIdx}))`);
  }
  const numImportFuncs = mod.imports.filter((i) => i.desc.kind === "func").length;
  for (let i = 0; i < mod.functions.length; i++) {
    const f = mod.functions[i];
    if (opts?.onlyFunctions && !opts.onlyFunctions.has(f.name)) continue;
    if (physicalTable) {
      const definition = typeDefinitions[f.typeIdx];
      const signature = definition?.kind === "sub" ? definition.type : definition;
      if (signature?.kind !== "func") throw new Error(`type ${f.typeIdx} is not a function signature`);
    }
    lines.push(formatFunction(f, i + numImportFuncs, typeDefinitions, inlineableTypes));
  }
  for (const exp of mod.exports) {
    lines.push(`${indent(1)}(export "${escapeWatString(exp.name)}" (${exp.desc.kind} ${exp.desc.index}))`);
  }
  if (mod.startFuncIdx !== void 0) {
    lines.push(`${indent(1)}(start ${mod.startFuncIdx})`);
  }
  if (mod.dataSegments && mod.dataSegments.length > 0) {
    for (const seg of mod.dataSegments) {
      const hexBytes = Array.from(seg.bytes)
        .map((b) => `\\${b.toString(16).padStart(2, "0")}`)
        .join("");
      lines.push(
        seg.passive ? `${indent(1)}(data "${hexBytes}")` : `${indent(1)}(data (i32.const ${seg.offset}) "${hexBytes}")`,
      );
    }
  }
  lines.push(")");
  return lines.join("\n");
}
function formatTypeDef(t, idx, physical = false) {
  switch (t.kind) {
    case "func": {
      const params = t.params.map((p) => formatValType(p)).join(" ");
      const results = t.results.map((r) => formatValType(r)).join(" ");
      return `(type $${t.name || `type${idx}`} (func${params ? ` (param ${params})` : ""}${results ? ` (result ${results})` : ""}))`;
    }
    case "struct": {
      const fields2 = t.fields.map((f) => formatFieldDef(f)).join(" ");
      if (t.superTypeIdx !== void 0) {
        const finalStr = t.final ? " final" : "";
        const superStr = t.superTypeIdx >= 0 ? (physical ? ` ${t.superTypeIdx}` : ` $type${t.superTypeIdx}`) : "";
        return `(type $${t.name} (sub${finalStr}${superStr} (struct ${fields2})))`;
      }
      return `(type $${t.name} (struct ${fields2}))`;
    }
    case "array":
      return `(type $${t.name} (array ${t.mutable ? "(mut " : ""}${formatStorageType(t.element)}${t.mutable ? ")" : ""}))`;
    case "rec": {
      const inner = t.types.map((sub, i) => `    ${formatTypeDef(sub, idx + i)}`).join("\n");
      return `(rec
${inner}
  )`;
    }
    case "sub": {
      const superStr = t.superType !== null ? (physical ? ` ${t.superType}` : ` $type${t.superType}`) : "";
      const innerType = formatTypeDef(t.type, idx, physical);
      const finalStr = physical && t.final ? " final" : "";
      return `(type $${t.name} (sub${finalStr}${superStr} ${innerType.replace(/^\(type \$\S+ /, "").replace(/\)$/, "")}))`;
    }
  }
}
function formatStorageType(t) {
  if (t.kind === "i8") return "i8";
  if (t.kind === "i16") return "i16";
  return formatValType(t);
}
function formatFieldDef(f) {
  const mutStr = f.mutable ? `(mut ${formatStorageType(f.type)})` : formatStorageType(f.type);
  return `(field $${f.name} ${mutStr})`;
}
function formatValType(t) {
  switch (t.kind) {
    case "i32":
      return "i32";
    case "i64":
      return "i64";
    case "f32":
      return "f32";
    case "f64":
      return "f64";
    case "funcref":
      return "funcref";
    case "externref":
      return "externref";
    case "eqref":
      return "eqref";
    case "anyref":
      return "anyref";
    case "ref_extern":
      return "(ref extern)";
    case "ref":
      return `(ref ${t.typeIdx})`;
    case "ref_null":
      return `(ref null ${t.typeIdx})`;
    case "v128":
      return "v128";
    case "i8":
      return "i8";
    case "i16":
      return "i16";
  }
}
function formatFunction(f, _globalIdx, types, inlineableTypes) {
  const lines = [];
  let sigStr;
  if (inlineableTypes.has(f.typeIdx)) {
    const t = types[f.typeIdx];
    const params = t.params.map((p) => formatValType(p)).join(" ");
    const results = t.results.map((r) => formatValType(r)).join(" ");
    sigStr = `${params ? ` (param ${params})` : ""}${results ? ` (result ${results})` : ""}`;
  } else {
    sigStr = ` (type ${f.typeIdx})`;
  }
  lines.push(`  (func $${f.name}${sigStr}`);
  for (const local5 of f.locals) {
    lines.push(`    (local $${local5.name} ${formatValType(local5.type)})`);
  }
  for (const instr of f.body) {
    lines.push(formatInstrIndented(instr, 2));
  }
  lines.push("  )");
  return lines.join("\n");
}
function formatInstrIndented(instr, depth2) {
  const pad = "  ".repeat(depth2);
  switch (instr.op) {
    case "block": {
      const bt = formatBlockType(instr.blockType);
      const inner = instr.body.map((i) => formatInstrIndented(i, depth2 + 1)).join("\n");
      return `${pad}(block${bt}
${inner}
${pad})`;
    }
    case "loop": {
      const bt = formatBlockType(instr.blockType);
      const inner = instr.body.map((i) => formatInstrIndented(i, depth2 + 1)).join("\n");
      return `${pad}(loop${bt}
${inner}
${pad})`;
    }
    case "if": {
      const bt = formatBlockType(instr.blockType);
      const thenStr = instr.then.map((i) => formatInstrIndented(i, depth2 + 1)).join("\n");
      const hasElse = instr.else && instr.else.length > 0;
      const needsElse = hasElse || instr.blockType.kind === "val";
      if (needsElse) {
        const elseStr = hasElse
          ? instr.else.map((i) => formatInstrIndented(i, depth2 + 1)).join("\n")
          : `${pad}    unreachable`;
        return `${pad}(if${bt}
${pad}  (then
${thenStr}
${pad}  )
${pad}  (else
${elseStr}
${pad}  )
${pad})`;
      }
      return `${pad}(if${bt}
${pad}  (then
${thenStr}
${pad}  )
${pad})`;
    }
    case "try": {
      const bt = formatBlockType(instr.blockType);
      let result = `${pad}(try${bt}
${pad}  (do
`;
      result += instr.body.map((i) => formatInstrIndented(i, depth2 + 2)).join("\n");
      result += `
${pad}  )`;
      for (const c of instr.catches) {
        result += `
${pad}  (catch ${c.tagIdx}
`;
        result += c.body.map((i) => formatInstrIndented(i, depth2 + 2)).join("\n");
        result += `
${pad}  )`;
      }
      if (instr.catchAll) {
        result += `
${pad}  (catch_all
`;
        result += instr.catchAll.map((i) => formatInstrIndented(i, depth2 + 2)).join("\n");
        result += `
${pad}  )`;
      }
      result += `
${pad})`;
      return result;
    }
    case "try_table": {
      const bt = formatBlockType(instr.blockType);
      let result = `${pad}(try_table${bt}`;
      for (const clause of instr.catches) {
        if (clause.kind === "catch" || clause.kind === "catch_ref") {
          result += ` (${clause.kind} ${clause.tagIdx} ${clause.depth})`;
        } else {
          result += ` (${clause.kind} ${clause.depth})`;
        }
      }
      if (instr.body.length > 0) {
        result += `
${instr.body.map((i) => formatInstrIndented(i, depth2 + 1)).join("\n")}
${pad}`;
      }
      result += ")";
      return result;
    }
    default:
      return `${pad}${formatInstr(instr, depth2)}`;
  }
}
function formatBlockType(bt) {
  switch (bt.kind) {
    case "empty":
      return "";
    case "val":
      return ` (result ${formatValType(bt.type)})`;
    case "type":
      return ` (type ${bt.typeIdx})`;
  }
}
function formatInstr(instr, _depth) {
  switch (instr.op) {
    case "local.get":
      return `local.get ${instr.index}`;
    case "local.set":
      return `local.set ${instr.index}`;
    case "local.tee":
      return `local.tee ${instr.index}`;
    case "global.get":
      return `global.get ${instr.index}`;
    case "global.set":
      return `global.set ${instr.index}`;
    case "i32.const":
      return `i32.const ${instr.value}`;
    case "i64.const":
      return `i64.const ${instr.value}`;
    case "f64.const":
      return `f64.const ${Object.is(instr.value, -0) ? "-0.0" : instr.value}`;
    case "f32.const":
      return `f32.const ${Object.is(instr.value, -0) ? "-0.0" : instr.value}`;
    case "br":
      return `br ${instr.depth}`;
    case "br_if":
      return `br_if ${instr.depth}`;
    case "br_table":
      return `br_table ${[...instr.targets, instr.defaultDepth].join(" ")}`;
    case "call":
      return `call ${resolveFuncIdx(instr.funcIdx)}`;
    case "return_call":
      return `return_call ${resolveFuncIdx(instr.funcIdx)}`;
    case "call_indirect":
      return `call_indirect (type ${instr.typeIdx})`;
    case "struct.new":
      return `struct.new ${instr.typeIdx}`;
    case "struct.get":
      return `struct.get ${instr.typeIdx} ${instr.fieldIdx}`;
    case "struct.set":
      return `struct.set ${instr.typeIdx} ${instr.fieldIdx}`;
    case "array.new":
      return `array.new ${instr.typeIdx}`;
    case "array.new_fixed":
      return `array.new_fixed ${instr.typeIdx} ${instr.length}`;
    case "array.new_default":
      return `array.new_default ${instr.typeIdx}`;
    case "array.get":
      return `array.get ${instr.typeIdx}`;
    case "array.get_s":
      return `array.get_s ${instr.typeIdx}`;
    case "array.get_u":
      return `array.get_u ${instr.typeIdx}`;
    case "array.set":
      return `array.set ${instr.typeIdx}`;
    case "array.copy":
      return `array.copy ${instr.dstTypeIdx} ${instr.srcTypeIdx}`;
    case "array.fill":
      return `array.fill ${instr.typeIdx}`;
    case "ref.null":
      return `ref.null ${instr.typeIdx}`;
    case "ref.null.extern":
      return "ref.null extern";
    case "ref.null.eq":
      return "ref.null eq";
    case "ref.null.func":
      return "ref.null func";
    case "ref.cast":
      return `ref.cast (ref ${instr.typeIdx})`;
    case "ref.cast_null":
      return `ref.cast null (ref null ${instr.typeIdx})`;
    case "any.convert_extern":
      return "any.convert_extern";
    case "extern.convert_any":
      return "extern.convert_any";
    case "ref.test":
      return `ref.test (ref ${instr.typeIdx})`;
    case "ref.func":
      return `ref.func ${resolveFuncIdx(instr.funcIdx)}`;
    case "call_ref":
      return `call_ref ${instr.typeIdx}`;
    case "return_call_ref":
      return `return_call_ref ${instr.typeIdx}`;
    case "throw":
      return `throw ${instr.tagIdx}`;
    case "rethrow":
      return `rethrow ${instr.depth}`;
    // Memory load/store (linear memory)
    case "i32.load":
    case "i32.load8_u":
    case "i32.load8_s":
    case "i32.load16_u":
    case "i32.store":
    case "i32.store8":
    case "i32.store16":
    case "f32.load":
    case "f32.store":
    case "f64.load":
    case "f64.store":
      return `${instr.op} offset=${instr.offset} align=${1 << instr.align}`;
    // SIMD v128 instructions
    case "v128.const": {
      const hexParts = Array.from(instr.bytes).map((b) => `0x${b.toString(16).padStart(2, "0")}`);
      return `v128.const i8x16 ${hexParts.join(" ")}`;
    }
    case "v128.load":
    case "v128.store":
    case "v128.load8_splat":
    case "v128.load16_splat":
    case "v128.load32_splat":
    case "v128.load64_splat":
    case "v128.load32_zero":
    case "v128.load64_zero":
      return `${instr.op} offset=${instr.offset} align=${1 << instr.align}`;
    // SIMD lane operations
    case "i8x16.extract_lane_s":
    case "i8x16.extract_lane_u":
    case "i8x16.replace_lane":
    case "i16x8.extract_lane_s":
    case "i16x8.extract_lane_u":
    case "i16x8.replace_lane":
    case "i32x4.extract_lane":
    case "i32x4.replace_lane":
    case "i64x2.extract_lane":
    case "i64x2.replace_lane":
    case "f32x4.extract_lane":
    case "f32x4.replace_lane":
    case "f64x2.extract_lane":
    case "f64x2.replace_lane":
      return `${instr.op} ${instr.lane}`;
    case "i8x16.shuffle":
      return `i8x16.shuffle ${instr.lanes.join(" ")}`;
    // Bulk memory (#4540) — the segment index is the immediate, not a stack
    // operand, so it has to be printed or the text form is unassemblable.
    case "memory.init":
      return `memory.init ${instr.dataIdx}`;
    case "data.drop":
      return `data.drop ${instr.dataIdx}`;
    default:
      return instr.op;
  }
}

// src/emit/encoder.ts
var NAME_ENCODER = new TextEncoder();
var WasmEncoder = class _WasmEncoder {
  /**
   * (#4415) A growable `Uint8Array`, not `number[]`.
   *
   * This was a boxed JS array pushed one byte at a time, with `finish()`
   * copying the whole thing into a `Uint8Array`. A CPU profile of 40
   * steady-state test262 compiles put `byte()` at **5.1% of total compile
   * time** — the largest non-GC entry — with the garbage collector at 10.2%,
   * fed largely by this array's repeated growth and the boxed elements.
   *
   * `section()` makes it worse than linear: it encodes into a sub-encoder,
   * finishes it, then copied the result back one byte at a time, so nested
   * sections re-copied their payload per level. `bytes()` is now a bulk
   * `set()`.
   */
  buf = new Uint8Array(1024);
  len = 0;
  sections = 0;
  ensure(extra) {
    const need = this.len + extra;
    if (need <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < need) cap *= 2;
    const next2 = new Uint8Array(cap);
    next2.set(this.buf.subarray(0, this.len));
    this.buf = next2;
  }
  byte(b) {
    if (this.len === this.buf.length) this.ensure(1);
    this.buf[this.len++] = b & 255;
  }
  bytes(bs) {
    this.ensure(bs.length);
    if (bs instanceof Uint8Array) {
      this.buf.set(bs, this.len);
      this.len += bs.length;
      return;
    }
    for (const b of bs) this.buf[this.len++] = b & 255;
  }
  /** Unsigned LEB128 */
  u32(value) {
    if (!Number.isInteger(value) || value < 0 || value > 4294967295) {
      throw new RangeError(`u32 out of range: ${value}`);
    }
    do {
      let b = value & 127;
      value >>>= 7;
      if (value !== 0) b |= 128;
      this.byte(b);
    } while (value !== 0);
  }
  /** Unsigned LEB128 padded to the fixed 5 bytes a relocation patches in place. */
  u32Padded(value) {
    if (!Number.isInteger(value) || value < 0 || value > 4294967295) {
      throw new RangeError(`u32 out of range: ${value}`);
    }
    for (let i = 0; i < 4; i++) this.byte(((value >>> (7 * i)) & 127) | 128);
    this.byte(value >>> 28);
  }
  /** Signed LEB128 */
  i32(value) {
    let more = true;
    while (more) {
      let b = value & 127;
      value >>= 7;
      if ((value === 0 && (b & 64) === 0) || (value === -1 && (b & 64) !== 0)) {
        more = false;
      } else {
        b |= 128;
      }
      this.byte(b);
    }
  }
  /** Signed LEB128 i64 — truncate to 64 bits to prevent overflow */
  i64(value) {
    value = BigInt.asIntN(64, value);
    let more = true;
    while (more) {
      let b = Number(value & 0x7fn);
      value >>= 7n;
      if ((value === 0n && (b & 64) === 0) || (value === -1n && (b & 64) !== 0)) {
        more = false;
      } else {
        b |= 128;
      }
      this.byte(b);
    }
  }
  /** IEEE 754 f64 little-endian */
  f64(value) {
    const buf = new ArrayBuffer(8);
    new Float64Array(buf)[0] = value;
    this.bytes(new Uint8Array(buf));
  }
  /** IEEE 754 f32 little-endian */
  f32(value) {
    const buf = new ArrayBuffer(4);
    new Float32Array(buf)[0] = value;
    this.bytes(new Uint8Array(buf));
  }
  /** v128 constant — 16 bytes little-endian */
  v128(bytes) {
    if (bytes.length !== 16) throw new Error("v128 must be exactly 16 bytes");
    this.bytes(bytes);
  }
  /** UTF-8 string with length prefix */
  name(s) {
    const encoded = NAME_ENCODER.encode(s);
    this.u32(encoded.length);
    this.bytes(encoded);
  }
  /** Section: id + length-prefixed content */
  section(id, content) {
    const sub = new _WasmEncoder();
    content(sub);
    const data3 = sub.finish();
    this.sections++;
    this.byte(id);
    this.u32(data3.length);
    this.bytes(data3);
  }
  /** Vector: u32 count + items */
  vector(items, encode) {
    this.u32(items.length);
    for (const item of items) encode(item, this);
  }
  /** Sections written so far with `section()`. */
  get sectionCount() {
    return this.sections;
  }
  /** Get current buffer length */
  get length() {
    return this.len;
  }
  /** Get current write position (alias for length, used by relocation tracking) */
  get position() {
    return this.len;
  }
  /**
   * A COPY of the bytes written so far. Deliberately `slice`, not `subarray`:
   * the previous implementation returned a fresh array, and callers (notably
   * `section()`) keep using the encoder afterwards, so a view would alias.
   */
  finish() {
    return this.buf.slice(0, this.len);
  }
};

// src/emit/debug-names.ts
function withoutSymbolIds(name) {
  return name.replace(/__@([^@]+)@\d+/g, "__@$1");
}

// src/emit/opcodes.ts
var OP = {
  unreachable: 0,
  nop: 1,
  block: 2,
  loop: 3,
  if: 4,
  else: 5,
  try: 6,
  catch: 7,
  throw: 8,
  rethrow: 9,
  end: 11,
  br: 12,
  br_if: 13,
  br_table: 14,
  return: 15,
  call: 16,
  call_indirect: 17,
  return_call: 18,
  return_call_indirect: 19,
  delegate: 24,
  catch_all: 25,
  drop: 26,
  select: 27,
  try_table: 31,
  local_get: 32,
  local_set: 33,
  local_tee: 34,
  global_get: 35,
  global_set: 36,
  table_get: 37,
  table_set: 38,
  i32_load: 40,
  i32_load8_s: 44,
  i32_load8_u: 45,
  i32_load16_u: 47,
  i32_store: 54,
  i64_store: 55,
  i32_store8: 58,
  i32_store16: 59,
  f32_load: 42,
  f64_load: 43,
  f32_store: 56,
  f64_store: 57,
  i32_const: 65,
  i64_const: 66,
  f32_const: 67,
  f64_const: 68,
  i32_eqz: 69,
  i32_eq: 70,
  i32_ne: 71,
  i32_lt_s: 72,
  i32_lt_u: 73,
  i32_gt_s: 74,
  i32_gt_u: 75,
  i32_le_s: 76,
  i32_le_u: 77,
  i32_ge_s: 78,
  i32_ge_u: 79,
  i32_add: 106,
  i32_sub: 107,
  i32_mul: 108,
  i32_div_s: 109,
  i32_div_u: 110,
  i32_rem_s: 111,
  i32_rem_u: 112,
  i32_and: 113,
  i32_or: 114,
  i32_xor: 115,
  i32_shl: 116,
  i32_shr_s: 117,
  i32_shr_u: 118,
  i32_clz: 103,
  f64_eq: 97,
  f64_ne: 98,
  f64_lt: 99,
  f64_gt: 100,
  f64_le: 101,
  f64_ge: 102,
  f64_abs: 153,
  f64_neg: 154,
  f64_ceil: 155,
  f64_floor: 156,
  f64_trunc: 157,
  f64_nearest: 158,
  f64_sqrt: 159,
  f64_add: 160,
  f64_sub: 161,
  f64_mul: 162,
  f64_div: 163,
  f64_min: 164,
  f64_max: 165,
  f64_copysign: 166,
  i32_wrap_i64: 167,
  i32_trunc_f64_s: 170,
  i32_trunc_f64_u: 171,
  f32_demote_f64: 182,
  f64_promote_f32: 187,
  // i64 comparison
  i64_eqz: 80,
  i64_eq: 81,
  i64_ne: 82,
  i64_lt_s: 83,
  i64_lt_u: 84,
  i64_gt_s: 85,
  i64_gt_u: 86,
  i64_le_s: 87,
  i64_le_u: 88,
  i64_ge_s: 89,
  i64_ge_u: 90,
  // i64 arithmetic
  i64_add: 124,
  i64_sub: 125,
  i64_mul: 126,
  i64_div_s: 127,
  i64_div_u: 128,
  i64_rem_s: 129,
  i64_rem_u: 130,
  i64_and: 131,
  i64_or: 132,
  i64_xor: 133,
  i64_shl: 134,
  i64_shr_s: 135,
  i64_shr_u: 136,
  // i64 conversions
  i64_extend_i32_s: 172,
  i64_extend_i32_u: 173,
  i64_trunc_f64_s: 176,
  f64_convert_i64_s: 185,
  f64_convert_i64_u: 186,
  // (#3173) DataView getBigUint64 — unsigned i64 → f64
  f64_convert_i32_s: 183,
  f64_convert_i32_u: 184,
  // reinterpret (bit-cast) conversions
  i32_reinterpret_f32: 188,
  i64_reinterpret_f64: 189,
  f32_reinterpret_i32: 190,
  f64_reinterpret_i64: 191,
  ref_null: 208,
  ref_is_null: 209,
  ref_eq: 211,
  ref_as_non_null: 212,
  ref_func: 210,
  call_ref: 20,
  return_call_ref: 21,
  memory_size: 63,
  memory_grow: 64,
  misc_prefix: 252,
  i32_trunc_sat_f64_s: 2,
  i32_trunc_sat_f64_u: 3,
  i64_trunc_sat_f64_s: 6,
  i64_trunc_sat_f64_u: 7,
  /** SIMD prefix byte — all SIMD instructions start with 0xFD */
  simd_prefix: 253,
};
var SIMD = {
  // Memory operations
  v128_load: 0,
  v128_load8x8_s: 1,
  v128_load8x8_u: 2,
  v128_load16x4_s: 3,
  v128_load16x4_u: 4,
  v128_load32x2_s: 5,
  v128_load32x2_u: 6,
  v128_load8_splat: 7,
  v128_load16_splat: 8,
  v128_load32_splat: 9,
  v128_load64_splat: 10,
  v128_store: 11,
  // Constants
  v128_const: 12,
  // Shuffle / swizzle
  i8x16_shuffle: 13,
  i8x16_swizzle: 14,
  // Splat
  i8x16_splat: 15,
  i16x8_splat: 16,
  i32x4_splat: 17,
  i64x2_splat: 18,
  f32x4_splat: 19,
  f64x2_splat: 20,
  // Extract / replace lane
  i8x16_extract_lane_s: 21,
  i8x16_extract_lane_u: 22,
  i8x16_replace_lane: 23,
  i16x8_extract_lane_s: 24,
  i16x8_extract_lane_u: 25,
  i16x8_replace_lane: 26,
  i32x4_extract_lane: 27,
  i32x4_replace_lane: 28,
  i64x2_extract_lane: 29,
  i64x2_replace_lane: 30,
  f32x4_extract_lane: 31,
  f32x4_replace_lane: 32,
  f64x2_extract_lane: 33,
  f64x2_replace_lane: 34,
  // i8x16 comparisons
  i8x16_eq: 35,
  i8x16_ne: 36,
  i8x16_lt_s: 37,
  i8x16_lt_u: 38,
  i8x16_gt_s: 39,
  i8x16_gt_u: 40,
  i8x16_le_s: 41,
  i8x16_le_u: 42,
  i8x16_ge_s: 43,
  i8x16_ge_u: 44,
  // i16x8 comparisons
  i16x8_eq: 45,
  i16x8_ne: 46,
  i16x8_lt_s: 47,
  i16x8_lt_u: 48,
  i16x8_gt_s: 49,
  i16x8_gt_u: 50,
  i16x8_le_s: 51,
  i16x8_le_u: 52,
  i16x8_ge_s: 53,
  i16x8_ge_u: 54,
  // i32x4 comparisons
  i32x4_eq: 55,
  i32x4_ne: 56,
  i32x4_lt_s: 57,
  i32x4_lt_u: 58,
  i32x4_gt_s: 59,
  i32x4_gt_u: 60,
  i32x4_le_s: 61,
  i32x4_le_u: 62,
  i32x4_ge_s: 63,
  i32x4_ge_u: 64,
  // f32x4 comparisons
  f32x4_eq: 65,
  f32x4_ne: 66,
  f32x4_lt: 67,
  f32x4_gt: 68,
  f32x4_le: 69,
  f32x4_ge: 70,
  // f64x2 comparisons
  f64x2_eq: 71,
  f64x2_ne: 72,
  f64x2_lt: 73,
  f64x2_gt: 74,
  f64x2_le: 75,
  f64x2_ge: 76,
  // v128 bitwise
  v128_not: 77,
  v128_and: 78,
  v128_andnot: 79,
  v128_or: 80,
  v128_xor: 81,
  v128_bitselect: 82,
  v128_any_true: 83,
  // i8x16 arithmetic
  i8x16_abs: 96,
  i8x16_neg: 97,
  i8x16_popcnt: 98,
  i8x16_all_true: 99,
  i8x16_bitmask: 100,
  i8x16_narrow_i16x8_s: 101,
  i8x16_narrow_i16x8_u: 102,
  i8x16_shl: 107,
  i8x16_shr_s: 108,
  i8x16_shr_u: 109,
  i8x16_add: 110,
  i8x16_add_sat_s: 111,
  i8x16_add_sat_u: 112,
  i8x16_sub: 113,
  i8x16_sub_sat_s: 114,
  i8x16_sub_sat_u: 115,
  i8x16_min_s: 118,
  i8x16_min_u: 119,
  i8x16_max_s: 120,
  i8x16_max_u: 121,
  // i16x8 arithmetic
  i16x8_abs: 128,
  i16x8_neg: 129,
  i16x8_all_true: 131,
  i16x8_bitmask: 132,
  i16x8_narrow_i32x4_s: 133,
  i16x8_narrow_i32x4_u: 134,
  i16x8_extend_low_i8x16_s: 135,
  i16x8_extend_high_i8x16_s: 136,
  i16x8_extend_low_i8x16_u: 137,
  i16x8_extend_high_i8x16_u: 138,
  i16x8_shl: 139,
  i16x8_shr_s: 140,
  i16x8_shr_u: 141,
  i16x8_add: 142,
  i16x8_add_sat_s: 143,
  i16x8_add_sat_u: 144,
  i16x8_sub: 145,
  i16x8_sub_sat_s: 146,
  i16x8_sub_sat_u: 147,
  i16x8_mul: 149,
  i16x8_min_s: 150,
  i16x8_min_u: 151,
  i16x8_max_s: 152,
  i16x8_max_u: 153,
  // i32x4 arithmetic
  i32x4_abs: 160,
  i32x4_neg: 161,
  i32x4_all_true: 163,
  i32x4_bitmask: 164,
  i32x4_extend_low_i16x8_s: 167,
  i32x4_extend_high_i16x8_s: 168,
  i32x4_extend_low_i16x8_u: 169,
  i32x4_extend_high_i16x8_u: 170,
  i32x4_shl: 171,
  i32x4_shr_s: 172,
  i32x4_shr_u: 173,
  i32x4_add: 174,
  i32x4_sub: 177,
  i32x4_mul: 181,
  i32x4_min_s: 182,
  i32x4_min_u: 183,
  i32x4_max_s: 184,
  i32x4_max_u: 185,
  // i64x2 arithmetic
  i64x2_abs: 192,
  i64x2_neg: 193,
  i64x2_all_true: 195,
  i64x2_bitmask: 196,
  i64x2_shl: 203,
  i64x2_shr_s: 204,
  i64x2_shr_u: 205,
  i64x2_add: 206,
  i64x2_sub: 209,
  i64x2_mul: 213,
  i64x2_eq: 214,
  i64x2_ne: 215,
  i64x2_lt_s: 216,
  i64x2_gt_s: 217,
  i64x2_le_s: 218,
  i64x2_ge_s: 219,
  // f32x4 arithmetic
  f32x4_abs: 224,
  f32x4_neg: 225,
  f32x4_sqrt: 227,
  f32x4_add: 228,
  f32x4_sub: 229,
  f32x4_mul: 230,
  f32x4_div: 231,
  f32x4_min: 232,
  f32x4_max: 233,
  f32x4_pmin: 234,
  f32x4_pmax: 235,
  // f64x2 arithmetic
  f64x2_abs: 236,
  f64x2_neg: 237,
  f64x2_sqrt: 239,
  f64x2_add: 240,
  f64x2_sub: 241,
  f64x2_mul: 242,
  f64x2_div: 243,
  f64x2_min: 244,
  f64x2_max: 245,
  f64x2_pmin: 246,
  f64x2_pmax: 247,
  // Conversions
  i32x4_trunc_sat_f32x4_s: 248,
  i32x4_trunc_sat_f32x4_u: 249,
  f32x4_convert_i32x4_s: 250,
  f32x4_convert_i32x4_u: 251,
  i32x4_trunc_sat_f64x2_s_zero: 252,
  i32x4_trunc_sat_f64x2_u_zero: 253,
  f64x2_convert_low_i32x4_s: 254,
  f64x2_convert_low_i32x4_u: 255,
  // Load lane / store lane (multi-byte opcodes)
  v128_load8_lane: 84,
  v128_load16_lane: 85,
  v128_load32_lane: 86,
  v128_load64_lane: 87,
  v128_store8_lane: 88,
  v128_store16_lane: 89,
  v128_store32_lane: 90,
  v128_store64_lane: 91,
  v128_load32_zero: 92,
  v128_load64_zero: 93,
};
var GC = {
  prefix: 251,
  struct_new: 0,
  struct_new_default: 1,
  struct_get: 2,
  struct_get_s: 3,
  struct_get_u: 4,
  struct_set: 5,
  array_new: 6,
  array_new_default: 7,
  array_new_fixed: 8,
  array_get: 11,
  array_get_s: 12,
  array_get_u: 13,
  array_set: 14,
  array_len: 15,
  array_fill: 16,
  array_copy: 17,
  ref_test: 20,
  ref_test_null: 21,
  ref_cast: 22,
  ref_cast_null: 23,
  any_convert_extern: 26,
  extern_convert_any: 27,
  ref_i31: 28,
  i31_get_s: 29,
};
var TYPE = {
  i32: 127,
  i64: 126,
  f32: 125,
  f64: 124,
  funcref: 112,
  externref: 111,
  struct: 95,
  array: 94,
  func: 96,
  rec: 78,
  sub: 80,
  sub_final: 79,
  ref: 100,
  ref_null: 99,
  any: 110,
  eq: 109,
  i31: 108,
  struct_ht: 107,
  array_ht: 106,
  // #1842 — WasmGC abstract bottom heap types. `none` is the bottom of the
  // `any` hierarchy and MUST be 0x71; it previously aliased `any` (0x6e), which
  // would mis-encode any future bottom-type emission. `noextern`/`nofunc`
  // (bottoms of the extern/func hierarchies) were absent entirely.
  none: 113,
  noextern: 114,
  nofunc: 115,
  v128: 123,
  i8: 120,
  i16: 119,
  const_field: 0,
  mut_field: 1,
};
var SECTION = {
  custom: 0,
  type: 1,
  import: 2,
  function: 3,
  table: 4,
  memory: 5,
  global: 6,
  export: 7,
  start: 8,
  element: 9,
  code: 10,
  data: 11,
  /**
   * Data-count section (#4540). Must be emitted BETWEEN element (9) and code
   * (10) when any body uses `memory.init` / `data.drop` — validation is
   * single-pass and needs the segment count before it validates code.
   */
  dataCount: 12,
  tag: 13,
};
var RELOC = {
  R_WASM_FUNCTION_INDEX_LEB: 0,
  R_WASM_TABLE_INDEX_SLEB: 1,
  R_WASM_TABLE_INDEX_I32: 2,
  R_WASM_MEMORY_ADDR_LEB: 3,
  R_WASM_MEMORY_ADDR_SLEB: 4,
  R_WASM_MEMORY_ADDR_I32: 5,
  R_WASM_TYPE_INDEX_LEB: 6,
  R_WASM_GLOBAL_INDEX_LEB: 7,
  R_WASM_FUNCTION_OFFSET_I32: 8,
  R_WASM_SECTION_OFFSET_I32: 9,
  // #1843 — LLVM canonical for the tag-index relocation is 10 (historically
  // R_WASM_EVENT_INDEX_LEB). This was 11, so a tag relocation written by the
  // emitter was parsed as unknown by `src/link/reader.ts` (which uses 10).
  R_WASM_TAG_INDEX_LEB: 10,
};

// src/env.ts
function readEnv(name) {
  return globalThis.process?.env?.[name];
}

// src/emit/binary.ts
var valCtx = null;
var relocationSink = null;
var layout = null;
var instrArrayEmitCache = null;
function fIdx(h) {
  return layout ? layout.func(h) : h;
}
function gIdx(h) {
  return layout ? layout.global(h) : h;
}
function makeValidationCtx(mod) {
  let numImportFuncs = 0;
  let numImportGlobals = 0;
  let numImportTags = 0;
  let numImportTables = 0;
  let numImportMemories = 0;
  for (const imp of mod.imports) {
    if (imp.desc.kind === "func") numImportFuncs++;
    else if (imp.desc.kind === "global") numImportGlobals++;
    else if (imp.desc.kind === "tag") numImportTags++;
    else if (imp.desc.kind === "table") numImportTables++;
    else if (imp.desc.kind === "memory") numImportMemories++;
  }
  const flatTypes = indexPhysicalTypes(mod.types).entries.map((entry) => entry.definition);
  const numTypes = flatTypes.length;
  const dumpTypesPath = readEnv("JS2WASM_DUMP_TYPES");
  if (dumpTypesPath) {
    const lines = flatTypes.map((t, i) => {
      const inner = t.kind === "sub" ? t.type : t;
      const name = inner.name ?? "";
      const detail = inner.kind === "struct" ? JSON.stringify(inner.fields.slice(0, 8)) : inner.kind;
      return `${i}	${inner.kind}	${name}	${detail}`;
    });
    writeFileSync(dumpTypesPath, lines.join("\n"));
    const dumpWatFunctions = readEnv("JS2WASM_DUMP_WAT_FN");
    if (dumpWatFunctions) {
      writeFileSync(`${dumpTypesPath}.wat`, emitWat(mod, { onlyFunctions: new Set(dumpWatFunctions.split(",")) }));
    }
  }
  return {
    numFuncs: numImportFuncs + mod.functions.length,
    numTypes,
    numGlobals: numImportGlobals + mod.globals.length,
    numTags: numImportTags + mod.tags.length,
    numTables: numImportTables + mod.tables.length,
    numMemories: numImportMemories + (mod.memories ? mod.memories.length : 0),
    flatTypes,
    where: "module",
    maxLocals: -1,
  };
}
function failIndex(space, value, max) {
  throw new RangeError(
    `Codegen error: ${space} index out of range \u2014 ${String(value)} (valid: [0, ${max})) at ${valCtx ? valCtx.where : "?"}. This is the late-import index-shift class (#2043): a captured index went stale across a deferred flushLateImportShifts/addUnionImports/addStringImports shift, or a map lookup failed and baked -1/undefined. Re-resolve the index by name AFTER the last shift, or make the producer refuse loudly.`,
  );
}
function vIdx(space, value, max) {
  if (!Number.isInteger(value) || value < 0 || value >= max) failIndex(space, value, max);
}
function vHeapType(value) {
  const max = valCtx.numTypes;
  if (!Number.isInteger(value) || value >= max || value < -64 || value === -1) {
    failIndex("heap type", value, max);
  }
}
function resolveTypeDefAt(typeIdx) {
  const types = valCtx.flatTypes;
  if (!types || typeIdx < 0 || typeIdx >= types.length) return void 0;
  let t = types[typeIdx];
  while (t && t.kind === "sub") t = t.type;
  return t;
}
function resolveParamCount(typeIdx) {
  const sig = resolveTypeDefAt(typeIdx);
  return sig && sig.kind === "func" ? sig.params.length : -1;
}
function vSignature(typeIdx) {
  vIdx("type", typeIdx, valCtx.numTypes);
  const type = resolveTypeDefAt(typeIdx);
  if (!type || type.kind !== "func") throw new Error(`type ${typeIdx} is not a function signature`);
}
function vStructField(typeIdx, fieldIdx, op) {
  vIdx("type", typeIdx, valCtx.numTypes);
  const td = resolveTypeDefAt(typeIdx);
  if (td && td.kind === "struct" && (!Number.isInteger(fieldIdx) || fieldIdx < 0 || fieldIdx >= td.fields.length)) {
    const saved = valCtx.where;
    valCtx.where = `${saved} (${op} on type ${typeIdx})`;
    try {
      failIndex("struct field", fieldIdx, td.fields.length);
    } finally {
      valCtx.where = saved;
    }
  }
}
function emitBinary(mod) {
  return emitBinaryInternal(mod, "plain").binary;
}
function emitBinaryInternal(mod, encoding) {
  const relocations = [];
  try {
    relocationSink = encoding === "relocatable" ? relocations : null;
    valCtx = readEnv("JS2WASM_SKIP_INDEX_VALIDATION") ? null : makeValidationCtx(mod);
    const finalLayout = resolveLayout(mod);
    layout = finalLayout;
    instrArrayEmitCache = null;
    const emitted = emitBinaryWithSourceMapUnguarded(mod, encoding !== "plain");
    return { ...emitted, relocations, layout: finalLayout };
  } finally {
    relocationSink = null;
    valCtx = null;
    layout = null;
    instrArrayEmitCache = null;
  }
}
function emitBinaryWithSourceMapUnguarded(mod, recordBodies) {
  const enc = new WasmEncoder();
  const sourceMapEntries = [];
  let codeSectionIndex;
  enc.bytes([0, 97, 115, 109]);
  enc.bytes([1, 0, 0, 0]);
  const numImportFuncs = mod.imports.filter((i) => i.desc.kind === "func").length;
  if (mod.types.length > 0) {
    const forcedGroups = mod.canonicalRuntimeRecGroup
      ? [[mod.canonicalRuntimeRecGroup.start, mod.canonicalRuntimeRecGroup.end]]
      : [];
    const table2 = indexPhysicalTypes(mod.types);
    const { groups } = planPhysicalTypeSection(table2, forcedGroups);
    enc.section(SECTION.type, (s) => {
      s.u32(groups.length);
      for (const { start, end, recursive } of groups) {
        if (recursive) {
          s.byte(TYPE.rec);
          s.u32(end - start + 1);
        }
        for (let i = start; i <= end; i++) {
          if (valCtx) valCtx.where = `type definition #${i}`;
          encodeTypeDef(table2.entries[i].definition, s);
        }
      }
    });
  }
  if (mod.imports.length > 0) {
    enc.section(SECTION.import, (s) => {
      s.vector(mod.imports, (imp, e) => {
        if (valCtx) valCtx.where = `import '${imp.module}.${imp.name}'`;
        encodeImport(imp, e);
      });
    });
  }
  if (mod.functions.length > 0) {
    enc.section(SECTION.function, (s) => {
      s.vector(mod.functions, (f, e) => {
        if (valCtx) {
          valCtx.where = `function '${f.name || "?"}' signature`;
          vSignature(f.typeIdx);
        }
        e.u32(f.typeIdx);
      });
    });
  }
  if (mod.tables.length > 0) {
    enc.section(SECTION.table, (s) => {
      s.vector(mod.tables, (t, e) => {
        e.byte(t.elementType === "funcref" ? TYPE.funcref : TYPE.externref);
        if (t.max !== void 0) {
          e.byte(1);
          e.u32(t.min);
          e.u32(t.max);
        } else {
          e.byte(0);
          e.u32(t.min);
        }
      });
    });
  }
  if (mod.memories && mod.memories.length > 0) {
    enc.section(SECTION.memory, (s) => {
      s.u32(mod.memories.length);
      for (const mem of mod.memories) {
        if (mem.max !== void 0) {
          s.byte(1);
          s.u32(mem.min);
          s.u32(mem.max);
        } else {
          s.byte(0);
          s.u32(mem.min);
        }
      }
    });
  }
  if (mod.tags.length > 0) {
    enc.section(SECTION.tag, (s) => {
      s.vector(mod.tags, (tag, e) => {
        if (valCtx) {
          valCtx.where = `tag '${tag.name}'`;
          vSignature(tag.typeIdx);
        }
        e.byte(0);
        e.u32(tag.typeIdx);
      });
    });
  }
  if (mod.globals.length > 0) {
    enc.section(SECTION.global, (s) => {
      s.vector(mod.globals, (g, e) => {
        if (valCtx) {
          valCtx.where = `global '${g.name || "?"}' init`;
          valCtx.maxLocals = -1;
        }
        encodeGlobal(g, e);
      });
    });
  }
  if (mod.exports.length > 0) {
    enc.section(SECTION.export, (s) => {
      s.vector(mod.exports, (exp, e) => {
        if (valCtx) valCtx.where = `export '${exp.name}'`;
        encodeExport(exp, e, numImportFuncs);
      });
    });
  }
  if (mod.startFuncIdx !== void 0) {
    enc.section(SECTION.start, (s) => {
      const start = fIdx(mod.startFuncIdx);
      if (valCtx) {
        valCtx.where = "start function";
        vIdx("function", start, valCtx.numFuncs);
      }
      s.u32(start);
    });
  }
  const hasActiveElems = mod.elements.length > 0;
  const hasDeclaredRefs = mod.declaredFuncRefs.length > 0;
  if (hasActiveElems || hasDeclaredRefs) {
    enc.section(SECTION.element, (s) => {
      const totalSegments = mod.elements.length + (hasDeclaredRefs ? 1 : 0);
      s.u32(totalSegments);
      for (const elem of mod.elements) {
        const explicitTable = elem.tableIdx !== 0;
        s.byte(explicitTable ? 2 : 0);
        if (explicitTable) {
          if (valCtx) {
            valCtx.where = "element-segment table";
            vIdx("table", elem.tableIdx, valCtx.numTables);
          }
          s.u32(elem.tableIdx);
        }
        if (valCtx) {
          valCtx.where = "element-segment offset";
          valCtx.maxLocals = -1;
        }
        for (const instr of elem.offset) encodeInstr(instr, s);
        s.byte(OP.end);
        if (explicitTable) s.byte(0);
        s.u32(elem.funcIndices.length);
        if (valCtx) valCtx.where = "element-segment function list";
        for (const h of elem.funcIndices) {
          const resolved = fIdx(h);
          if (valCtx) vIdx("function", resolved, valCtx.numFuncs);
          s.u32(resolved);
        }
      }
      if (hasDeclaredRefs) {
        s.byte(3);
        s.byte(0);
        s.u32(mod.declaredFuncRefs.length);
        if (valCtx) valCtx.where = "declared func ref";
        const resolvedDeclaredRefs = mod.declaredFuncRefs.map((h) => fIdx(h)).sort((a, b) => a - b);
        for (const resolved of resolvedDeclaredRefs) {
          if (valCtx) vIdx("function", resolved, valCtx.numFuncs);
          s.u32(resolved);
        }
      }
    });
  }
  if (mod.dataSegments?.some((seg) => seg.passive)) {
    enc.section(SECTION.dataCount, (s) => {
      s.u32(mod.dataSegments.length);
    });
  }
  if (mod.functions.length > 0) {
    const codeSectionBody = new WasmEncoder();
    const funcRelativeEntries = [];
    codeSectionBody.u32(mod.functions.length);
    const definedNameCounts = /* @__PURE__ */ new Map();
    for (const f of mod.functions) definedNameCounts.set(f.name, (definedNameCounts.get(f.name) ?? 0) + 1);
    if (typeof process !== "undefined" && readEnv("JS2WASM_EMIT_DUMP")) {
      const bodyOwners = /* @__PURE__ */ new Map();
      for (const [position, f] of mod.functions.entries()) {
        bodyOwners.set(f.body, [...(bodyOwners.get(f.body) ?? []), position]);
      }
      for (const [, positions] of bodyOwners) {
        if (positions.length < 2) continue;
        const named = positions.map((p) => `${p}:${mod.functions[p].name}`).join(", ");
        process.stderr.write(`[js2:emit] SHARED BODY ARRAY across ${positions.length} functions: ${named}
`);
      }
    }
    if (typeof process !== "undefined" && readEnv("JS2WASM_EMIT_DUMP")) {
      const lines = mod.functions.map((f, position) => {
        const params = resolveParamCount(f.typeIdx);
        return `[js2:emit] ${position}	${params >= 0 ? params + f.locals.length : "?"}	${f.name}`;
      });
      process.stderr.write(`${lines.join("\n")}
`);
    }
    for (const [functionPosition, f] of mod.functions.entries()) {
      if (valCtx) {
        const sharing = definedNameCounts.get(f.name) ?? 1;
        valCtx.where =
          `function '${f.name || "?"}' (position ${functionPosition}, ${f.locals.length} declared local${f.locals.length === 1 ? "" : "s"}` +
          (sharing > 1 ? `, NAME SHARED BY ${sharing} DEFINED FUNCTIONS` : "") +
          `)`;
        const params = resolveParamCount(f.typeIdx);
        valCtx.maxLocals = params >= 0 ? params + f.locals.length : -1;
      }
      const bodyStartInSection = codeSectionBody.length;
      if (recordBodies) {
        encodeRecordedFunction(f, codeSectionBody, bodyStartInSection, funcRelativeEntries);
      } else {
        instrArrayEmitCache = makeInstrArrayEmitCache(f.body);
        try {
          encodeFunction(f, codeSectionBody);
        } finally {
          instrArrayEmitCache = null;
        }
      }
    }
    const codeSectionData = codeSectionBody.finish();
    codeSectionIndex = enc.sectionCount;
    enc.byte(SECTION.code);
    enc.u32(codeSectionData.length);
    const codeSectionPayloadStart = enc.length;
    enc.bytes(codeSectionData);
    for (const entry of funcRelativeEntries) {
      sourceMapEntries.push({
        wasmOffset: codeSectionPayloadStart + entry.instrOffset,
        sourcePos: entry.sourcePos,
      });
    }
  }
  if (mod.dataSegments && mod.dataSegments.length > 0) {
    enc.section(SECTION.data, (s) => {
      s.u32(mod.dataSegments.length);
      for (const seg of mod.dataSegments) {
        if (seg.passive) {
          s.byte(1);
        } else {
          s.byte(0);
          s.byte(OP.i32_const);
          s.i32(seg.offset);
          s.byte(OP.end);
        }
        s.u32(seg.bytes.length);
        s.bytes(seg.bytes);
      }
    });
  }
  {
    const nameEntries = [];
    let funcIdx = 0;
    for (const imp of mod.imports) {
      if (imp.desc.kind === "func") {
        nameEntries.push({ index: funcIdx, name: imp.name.replace(/_import$/, "") });
        funcIdx++;
      }
    }
    for (const f of mod.functions) {
      if (f.name) nameEntries.push({ index: funcIdx, name: withoutSymbolIds(f.name) });
      funcIdx++;
    }
    if (nameEntries.length > 0) {
      enc.section(SECTION.custom, (s) => {
        s.name("name");
        const sub = new WasmEncoder();
        sub.u32(nameEntries.length);
        for (const entry of nameEntries) {
          sub.u32(entry.index);
          sub.name(entry.name);
        }
        const subData = sub.finish();
        s.byte(1);
        s.u32(subData.length);
        s.bytes(subData);
      });
    }
  }
  return { binary: enc.finish(), sourceMapEntries, codeSectionIndex };
}
function encodeLocalDecls(f, body) {
  body.vector(groupLocals(f.locals), (group, e) => {
    e.u32(group.count);
    encodeValType(group.type, e);
  });
}
function encodeFunction(f, enc) {
  const body = new WasmEncoder();
  encodeLocalDecls(f, body);
  encodeInstrArray(f.body, body);
  body.byte(OP.end);
  const bodyBytes = body.finish();
  enc.u32(bodyBytes.length);
  enc.bytes(bodyBytes);
}
var bodyRecording;
function encodeRecordedFunction(f, enc, bodyStartInSection, entries) {
  const body = new WasmEncoder();
  const recording = {
    encoder: body,
    entries: [],
    activeArrays: /* @__PURE__ */ new Set(),
    relocations: relocationSink ? [] : void 0,
  };
  const previousRecording = bodyRecording;
  bodyRecording = recording;
  try {
    encodeLocalDecls(f, body);
    encodeInstrArray(f.body, body);
    body.byte(OP.end);
  } finally {
    bodyRecording = previousRecording;
  }
  const bodyBytes = body.finish();
  const u32PrefixSize = leb128UnsignedSize(bodyBytes.length);
  for (const entry of recording.entries)
    entries.push({
      bodyOffset: bodyStartInSection,
      instrOffset: bodyStartInSection + u32PrefixSize + entry.instrOffset,
      sourcePos: entry.sourcePos,
    });
  for (const r of recording.relocations ?? [])
    relocationSink.push({ ...r, offset: bodyStartInSection + u32PrefixSize + r.offset });
  enc.u32(bodyBytes.length);
  enc.bytes(bodyBytes);
}
function relocationsFor(enc) {
  return bodyRecording?.encoder === enc ? bodyRecording.relocations : void 0;
}
function indexImmediate(enc, type, index) {
  const relocations = relocationsFor(enc);
  if (!relocations) {
    enc.u32(index);
    return;
  }
  relocations.push({ type, offset: enc.length, index });
  enc.u32Padded(index);
}
function heapTypeImmediate(enc, typeIdx) {
  if (typeIdx >= 0 && relocationsFor(enc)) indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, typeIdx);
  else enc.i32(typeIdx);
}
function encodeInstrWithSourceMap(instr, enc, recording) {
  if (instr.sourcePos) recording.entries.push({ instrOffset: enc.length, sourcePos: instr.sourcePos });
  encodeInstr(instr, enc);
}
function leb128UnsignedSize(value) {
  let size = 0;
  do {
    value >>>= 7;
    size++;
  } while (value !== 0);
  return size;
}
function encodeTypeDef(t, enc) {
  switch (t.kind) {
    case "func":
      enc.byte(TYPE.func);
      enc.vector(t.params, (p, e) => encodeValType(p, e));
      enc.vector(t.results, (r, e) => encodeValType(r, e));
      break;
    case "struct":
      if (t.superTypeIdx !== void 0) {
        enc.byte(t.final ? TYPE.sub_final : TYPE.sub);
        if (t.superTypeIdx >= 0) {
          if (valCtx) vIdx("supertype", t.superTypeIdx, valCtx.numTypes);
          enc.u32(1);
          enc.u32(t.superTypeIdx);
        } else {
          enc.u32(0);
        }
        enc.byte(TYPE.struct);
        enc.vector(t.fields, (f, e) => encodeFieldDef(f, e));
      } else {
        enc.byte(TYPE.struct);
        enc.vector(t.fields, (f, e) => encodeFieldDef(f, e));
      }
      break;
    case "array":
      enc.byte(TYPE.array);
      encodeStorageType(t.element, enc);
      enc.byte(t.mutable ? TYPE.mut_field : TYPE.const_field);
      break;
    case "rec":
      enc.byte(TYPE.rec);
      enc.u32(t.types.length);
      for (const sub of t.types) encodeTypeDef(sub, enc);
      break;
    case "sub":
      if (t.superType !== null) {
        if (valCtx) vIdx("supertype", t.superType, valCtx.numTypes);
        enc.byte(t.final ? TYPE.sub_final : TYPE.sub);
        enc.u32(1);
        enc.u32(t.superType);
      } else if (!t.final) {
        enc.byte(TYPE.sub);
        enc.u32(0);
      }
      if (t.superType !== null || !t.final) {
        encodeTypeDef(t.type, enc);
      } else {
        encodeTypeDef(t.type, enc);
      }
      break;
  }
}
function encodeFieldDef(f, enc) {
  encodeStorageType(f.type, enc);
  enc.byte(f.mutable ? TYPE.mut_field : TYPE.const_field);
}
function encodeStorageType(t, enc) {
  if (t.kind === "i8") {
    enc.byte(TYPE.i8);
    return;
  }
  if (t.kind === "i16") {
    enc.byte(TYPE.i16);
    return;
  }
  encodeValType(t, enc);
}
function encodeValType(t, enc) {
  switch (t.kind) {
    case "i32":
      enc.byte(TYPE.i32);
      break;
    case "i64":
      enc.byte(TYPE.i64);
      break;
    case "f32":
      enc.byte(TYPE.f32);
      break;
    case "f64":
      enc.byte(TYPE.f64);
      break;
    case "v128":
      enc.byte(TYPE.v128);
      break;
    case "funcref":
      enc.byte(TYPE.funcref);
      break;
    case "externref":
      enc.byte(TYPE.externref);
      break;
    case "ref_extern":
      enc.byte(TYPE.ref);
      enc.byte(TYPE.externref);
      break;
    case "ref":
      if (valCtx) vHeapType(t.typeIdx);
      enc.byte(TYPE.ref);
      heapTypeImmediate(enc, t.typeIdx);
      break;
    case "ref_null":
      if (valCtx) vHeapType(t.typeIdx);
      enc.byte(TYPE.ref_null);
      heapTypeImmediate(enc, t.typeIdx);
      break;
    case "eqref":
      enc.byte(TYPE.ref_null);
      enc.byte(TYPE.eq);
      break;
    case "anyref":
      enc.byte(TYPE.ref_null);
      enc.byte(TYPE.any);
      break;
    case "i8":
    case "i16":
      throw new Error(
        `encodeValType: packed storage type "${t.kind}" is not valid in a value position (only struct fields / array elements) \u2014 a packed type leaked into a param/result/local/global`,
      );
  }
}
function encodeImport(imp, enc) {
  enc.name(imp.module);
  enc.name(imp.name);
  switch (imp.desc.kind) {
    case "func":
      if (valCtx) vSignature(imp.desc.typeIdx);
      enc.byte(0);
      enc.u32(imp.desc.typeIdx);
      break;
    case "table":
      enc.byte(1);
      enc.byte(imp.desc.elementType === "funcref" ? TYPE.funcref : TYPE.externref);
      if (imp.desc.max !== void 0) {
        enc.byte(1);
        enc.u32(imp.desc.min);
        enc.u32(imp.desc.max);
      } else {
        enc.byte(0);
        enc.u32(imp.desc.min);
      }
      break;
    case "memory":
      enc.byte(2);
      if (imp.desc.max !== void 0) {
        enc.byte(1);
        enc.u32(imp.desc.min);
        enc.u32(imp.desc.max);
      } else {
        enc.byte(0);
        enc.u32(imp.desc.min);
      }
      break;
    case "global":
      enc.byte(3);
      encodeValType(imp.desc.type, enc);
      enc.byte(imp.desc.mutable ? 1 : 0);
      break;
    case "tag":
      if (valCtx) vSignature(imp.desc.typeIdx);
      enc.byte(4);
      enc.byte(0);
      enc.u32(imp.desc.typeIdx);
      break;
  }
}
function encodeGlobal(g, enc) {
  encodeValType(g.type, enc);
  enc.byte(g.mutable ? 1 : 0);
  for (const instr of g.init) encodeInstr(instr, enc);
  enc.byte(OP.end);
}
function encodeExport(exp, enc, _numImportFuncs) {
  const k = exp.desc.kind;
  const resolved = k === "func" ? fIdx(exp.desc.index) : k === "global" ? gIdx(exp.desc.index) : exp.desc.index;
  if (valCtx) {
    if (k === "func") vIdx("function", resolved, valCtx.numFuncs);
    else if (k === "global") vIdx("global", resolved, valCtx.numGlobals);
    else if (k === "table") vIdx("table", resolved, valCtx.numTables);
    else if (k === "tag") vIdx("exception tag", resolved, valCtx.numTags);
    else vIdx("memory", resolved, valCtx.numMemories);
  }
  enc.name(exp.name);
  const kindByte =
    exp.desc.kind === "func"
      ? 0
      : exp.desc.kind === "table"
        ? 1
        : exp.desc.kind === "memory"
          ? 2
          : exp.desc.kind === "tag"
            ? 4
            : 3;
  enc.byte(kindByte);
  enc.u32(resolved);
}
function groupLocals(locals) {
  const groups = [];
  for (const local5 of locals) {
    const last = groups[groups.length - 1];
    if (last && valTypeEq(last.type, local5.type)) {
      last.count++;
    } else {
      groups.push({ count: 1, type: local5.type });
    }
  }
  return groups;
}
function valTypeEq(a, b) {
  if (a.kind !== b.kind) return false;
  if ((a.kind === "ref" || a.kind === "ref_null") && (b.kind === "ref" || b.kind === "ref_null")) {
    return a.typeIdx === b.typeIdx;
  }
  return true;
}
function encodeBlockType(bt, enc) {
  switch (bt.kind) {
    case "empty":
      enc.byte(64);
      break;
    case "val":
      encodeValType(bt.type, enc);
      break;
    case "type":
      if (valCtx) {
        vIdx("block type", bt.typeIdx, valCtx.numTypes);
        vSignature(bt.typeIdx);
      }
      heapTypeImmediate(enc, bt.typeIdx);
      break;
  }
}
function makeInstrArrayEmitCache(root) {
  const parentCounts = /* @__PURE__ */ new Map();
  parentCounts.set(root, 1);
  const visited = /* @__PURE__ */ new Set();
  const pending = [root];
  const recordChild = (child) => {
    parentCounts.set(child, (parentCounts.get(child) ?? 0) + 1);
    if (!visited.has(child)) pending.push(child);
  };
  while (pending.length > 0) {
    const instrs = pending.pop();
    if (visited.has(instrs)) continue;
    visited.add(instrs);
    for (const instr of instrs) {
      switch (instr.op) {
        case "block":
        case "loop":
        case "try_table":
          recordChild(instr.body);
          break;
        case "if":
          recordChild(instr.then);
          if (instr.else && instr.else.length > 0) recordChild(instr.else);
          break;
        case "try":
          recordChild(instr.body);
          for (const clause of instr.catches) recordChild(clause.body);
          if (instr.catchAll) recordChild(instr.catchAll);
          break;
      }
    }
  }
  const shared = /* @__PURE__ */ new Set();
  const remainingUses = /* @__PURE__ */ new Map();
  for (const [instrs, count] of parentCounts) {
    if (count > 1) {
      shared.add(instrs);
      remainingUses.set(instrs, count);
    }
  }
  return { shared, bytes: /* @__PURE__ */ new WeakMap(), encoding: /* @__PURE__ */ new WeakSet(), remainingUses };
}
function finishInstrArrayUse(cache2, instrs) {
  const remaining = (cache2.remainingUses.get(instrs) ?? 1) - 1;
  if (remaining > 0) {
    cache2.remainingUses.set(instrs, remaining);
    return;
  }
  cache2.remainingUses.delete(instrs);
  cache2.bytes.delete(instrs);
}
function encodeInstrArray(instrs, enc) {
  const recording = bodyRecording;
  if (recording?.encoder === enc) {
    if (recording.activeArrays.has(instrs))
      throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
    recording.activeArrays.add(instrs);
    try {
      for (const instr of instrs) encodeInstrWithSourceMap(instr, enc, recording);
    } finally {
      recording.activeArrays.delete(instrs);
    }
    return;
  }
  const cache2 = instrArrayEmitCache;
  if (!cache2 || !cache2.shared.has(instrs)) {
    for (const instr of instrs) encodeInstr(instr, enc);
    return;
  }
  const cached = cache2.bytes.get(instrs);
  if (cached) {
    enc.bytes(cached);
    finishInstrArrayUse(cache2, instrs);
    return;
  }
  if (cache2.encoding.has(instrs)) {
    throw new Error("Codegen error: cyclic instruction-array graph cannot be emitted");
  }
  cache2.encoding.add(instrs);
  try {
    const child = new WasmEncoder();
    for (const instr of instrs) encodeInstr(instr, child);
    const bytes = child.finish();
    cache2.bytes.set(instrs, bytes);
    enc.bytes(bytes);
    finishInstrArrayUse(cache2, instrs);
  } finally {
    cache2.encoding.delete(instrs);
  }
}
function encodeInstr(instr, enc) {
  switch (instr.op) {
    case "unreachable":
      enc.byte(OP.unreachable);
      break;
    case "nop":
      enc.byte(OP.nop);
      break;
    case "block":
      enc.byte(OP.block);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.body, enc);
      enc.byte(OP.end);
      break;
    case "loop":
      enc.byte(OP.loop);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.body, enc);
      enc.byte(OP.end);
      break;
    case "if": {
      enc.byte(OP.if);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.then, enc);
      const hasElse = instr.else && instr.else.length > 0;
      const needsElse = hasElse || instr.blockType.kind === "val";
      if (needsElse) {
        enc.byte(OP.else);
        if (hasElse) {
          encodeInstrArray(instr.else, enc);
        } else {
          enc.byte(OP.unreachable);
        }
      }
      enc.byte(OP.end);
      break;
    }
    case "br":
      enc.byte(OP.br);
      enc.u32(instr.depth);
      break;
    case "br_if":
      enc.byte(OP.br_if);
      enc.u32(instr.depth);
      break;
    case "return":
      enc.byte(OP.return);
      break;
    case "call": {
      const target2 = fIdx(instr.funcIdx);
      if (valCtx) vIdx("function", target2, valCtx.numFuncs);
      enc.byte(OP.call);
      indexImmediate(enc, RELOC.R_WASM_FUNCTION_INDEX_LEB, target2);
      break;
    }
    case "return_call": {
      const target2 = fIdx(instr.funcIdx);
      if (valCtx) vIdx("function", target2, valCtx.numFuncs);
      enc.byte(OP.return_call);
      indexImmediate(enc, RELOC.R_WASM_FUNCTION_INDEX_LEB, target2);
      break;
    }
    case "call_indirect":
      if (valCtx) {
        vSignature(instr.typeIdx);
        vIdx("table", instr.tableIdx, valCtx.numTables);
      }
      enc.byte(OP.call_indirect);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.tableIdx);
      break;
    case "drop":
      enc.byte(OP.drop);
      break;
    case "select":
      enc.byte(OP.select);
      break;
    case "local.get":
      if (valCtx && valCtx.maxLocals >= 0) vIdx(`local (${instr.op})`, instr.index, valCtx.maxLocals);
      enc.byte(OP.local_get);
      enc.u32(instr.index);
      break;
    case "local.set":
      if (valCtx && valCtx.maxLocals >= 0) vIdx(`local (${instr.op})`, instr.index, valCtx.maxLocals);
      enc.byte(OP.local_set);
      enc.u32(instr.index);
      break;
    case "local.tee":
      if (valCtx && valCtx.maxLocals >= 0) vIdx(`local (${instr.op})`, instr.index, valCtx.maxLocals);
      enc.byte(OP.local_tee);
      enc.u32(instr.index);
      break;
    case "global.get": {
      const g = gIdx(instr.index);
      if (valCtx) vIdx("global", g, valCtx.numGlobals);
      enc.byte(OP.global_get);
      indexImmediate(enc, RELOC.R_WASM_GLOBAL_INDEX_LEB, g);
      break;
    }
    case "global.set": {
      const g = gIdx(instr.index);
      if (valCtx) vIdx("global", g, valCtx.numGlobals);
      enc.byte(OP.global_set);
      indexImmediate(enc, RELOC.R_WASM_GLOBAL_INDEX_LEB, g);
      break;
    }
    case "i32.const":
      enc.byte(OP.i32_const);
      enc.i32(instr.value);
      break;
    case "i64.const":
      enc.byte(OP.i64_const);
      enc.i64(instr.value);
      break;
    case "i64.add":
      enc.byte(OP.i64_add);
      break;
    case "i64.sub":
      enc.byte(OP.i64_sub);
      break;
    case "i64.mul":
      enc.byte(OP.i64_mul);
      break;
    case "i64.div_s":
      enc.byte(OP.i64_div_s);
      break;
    case "i64.div_u":
      enc.byte(OP.i64_div_u);
      break;
    case "i64.rem_s":
      enc.byte(OP.i64_rem_s);
      break;
    case "i64.rem_u":
      enc.byte(OP.i64_rem_u);
      break;
    case "i64.eq":
      enc.byte(OP.i64_eq);
      break;
    case "i64.ne":
      enc.byte(OP.i64_ne);
      break;
    case "i64.lt_s":
      enc.byte(OP.i64_lt_s);
      break;
    case "i64.lt_u":
      enc.byte(OP.i64_lt_u);
      break;
    case "i64.le_s":
      enc.byte(OP.i64_le_s);
      break;
    case "i64.le_u":
      enc.byte(OP.i64_le_u);
      break;
    case "i64.gt_s":
      enc.byte(OP.i64_gt_s);
      break;
    case "i64.gt_u":
      enc.byte(OP.i64_gt_u);
      break;
    case "i64.ge_s":
      enc.byte(OP.i64_ge_s);
      break;
    case "i64.ge_u":
      enc.byte(OP.i64_ge_u);
      break;
    case "i64.eqz":
      enc.byte(OP.i64_eqz);
      break;
    case "i64.and":
      enc.byte(OP.i64_and);
      break;
    case "i64.or":
      enc.byte(OP.i64_or);
      break;
    case "i64.xor":
      enc.byte(OP.i64_xor);
      break;
    case "i64.shl":
      enc.byte(OP.i64_shl);
      break;
    case "i64.shr_s":
      enc.byte(OP.i64_shr_s);
      break;
    case "i64.shr_u":
      enc.byte(OP.i64_shr_u);
      break;
    case "i64.extend_i32_s":
      enc.byte(OP.i64_extend_i32_s);
      break;
    case "i64.extend_i32_u":
      enc.byte(OP.i64_extend_i32_u);
      break;
    case "i64.trunc_f64_s":
      enc.byte(OP.i64_trunc_f64_s);
      break;
    case "f64.convert_i64_s":
      enc.byte(OP.f64_convert_i64_s);
      break;
    case "f64.convert_i64_u":
      enc.byte(OP.f64_convert_i64_u);
      break;
    case "i64.reinterpret_f64":
      enc.byte(OP.i64_reinterpret_f64);
      break;
    case "f64.reinterpret_i64":
      enc.byte(OP.f64_reinterpret_i64);
      break;
    case "i32.reinterpret_f32":
      enc.byte(OP.i32_reinterpret_f32);
      break;
    case "f32.reinterpret_i32":
      enc.byte(OP.f32_reinterpret_i32);
      break;
    case "f64.const":
      enc.byte(OP.f64_const);
      enc.f64(instr.value);
      break;
    case "f32.const":
      enc.byte(OP.f32_const);
      enc.f32(instr.value);
      break;
    case "i32.eqz":
      enc.byte(OP.i32_eqz);
      break;
    case "i32.eq":
      enc.byte(OP.i32_eq);
      break;
    case "i32.ne":
      enc.byte(OP.i32_ne);
      break;
    case "i32.lt_s":
      enc.byte(OP.i32_lt_s);
      break;
    case "i32.le_s":
      enc.byte(OP.i32_le_s);
      break;
    case "i32.gt_s":
      enc.byte(OP.i32_gt_s);
      break;
    case "i32.ge_s":
      enc.byte(OP.i32_ge_s);
      break;
    case "i32.ge_u":
      enc.byte(OP.i32_ge_u);
      break;
    case "i32.add":
      enc.byte(OP.i32_add);
      break;
    case "i32.sub":
      enc.byte(OP.i32_sub);
      break;
    case "i32.mul":
      enc.byte(OP.i32_mul);
      break;
    case "i32.and":
      enc.byte(OP.i32_and);
      break;
    case "i32.or":
      enc.byte(OP.i32_or);
      break;
    case "i32.xor":
      enc.byte(OP.i32_xor);
      break;
    case "i32.shl":
      enc.byte(OP.i32_shl);
      break;
    case "i32.shr_s":
      enc.byte(OP.i32_shr_s);
      break;
    case "i32.shr_u":
      enc.byte(OP.i32_shr_u);
      break;
    case "i32.clz":
      enc.byte(OP.i32_clz);
      break;
    case "i32.trunc_sat_f64_s":
      enc.byte(OP.misc_prefix);
      enc.byte(OP.i32_trunc_sat_f64_s);
      break;
    case "i32.trunc_sat_f64_u":
      enc.byte(OP.misc_prefix);
      enc.byte(OP.i32_trunc_sat_f64_u);
      break;
    case "i64.trunc_sat_f64_s":
      enc.byte(OP.misc_prefix);
      enc.byte(OP.i64_trunc_sat_f64_s);
      break;
    case "f64.eq":
      enc.byte(OP.f64_eq);
      break;
    case "f64.ne":
      enc.byte(OP.f64_ne);
      break;
    case "f64.lt":
      enc.byte(OP.f64_lt);
      break;
    case "f64.le":
      enc.byte(OP.f64_le);
      break;
    case "f64.gt":
      enc.byte(OP.f64_gt);
      break;
    case "f64.ge":
      enc.byte(OP.f64_ge);
      break;
    case "f64.abs":
      enc.byte(OP.f64_abs);
      break;
    case "f64.neg":
      enc.byte(OP.f64_neg);
      break;
    case "f64.ceil":
      enc.byte(OP.f64_ceil);
      break;
    case "f64.floor":
      enc.byte(OP.f64_floor);
      break;
    case "f64.trunc":
      enc.byte(OP.f64_trunc);
      break;
    case "f64.nearest":
      enc.byte(OP.f64_nearest);
      break;
    case "f64.sqrt":
      enc.byte(OP.f64_sqrt);
      break;
    case "f64.add":
      enc.byte(OP.f64_add);
      break;
    case "f64.sub":
      enc.byte(OP.f64_sub);
      break;
    case "f64.mul":
      enc.byte(OP.f64_mul);
      break;
    case "f64.div":
      enc.byte(OP.f64_div);
      break;
    case "f64.min":
      enc.byte(OP.f64_min);
      break;
    case "f64.max":
      enc.byte(OP.f64_max);
      break;
    case "f64.copysign":
      enc.byte(OP.f64_copysign);
      break;
    case "i32.wrap_i64":
      enc.byte(OP.i32_wrap_i64);
      break;
    case "i32.trunc_f64_s":
      enc.byte(OP.i32_trunc_f64_s);
      break;
    case "i32.trunc_f64_u":
      enc.byte(OP.i32_trunc_f64_u);
      break;
    case "f64.convert_i32_s":
      enc.byte(OP.f64_convert_i32_s);
      break;
    case "f64.convert_i32_u":
      enc.byte(OP.f64_convert_i32_u);
      break;
    case "ref.null":
      if (valCtx) vHeapType(instr.typeIdx);
      enc.byte(OP.ref_null);
      heapTypeImmediate(enc, instr.typeIdx);
      break;
    case "ref.null.extern":
      enc.byte(OP.ref_null);
      enc.byte(TYPE.externref);
      break;
    case "ref.null.eq":
      enc.byte(OP.ref_null);
      enc.byte(TYPE.eq);
      break;
    case "ref.null.func":
      enc.byte(OP.ref_null);
      enc.byte(TYPE.funcref);
      break;
    case "ref.is_null":
      enc.byte(OP.ref_is_null);
      break;
    case "ref.as_non_null":
      enc.byte(OP.ref_as_non_null);
      break;
    case "ref.eq":
      enc.byte(OP.ref_eq);
      break;
    case "ref.cast":
      if (valCtx) vHeapType(instr.typeIdx);
      enc.byte(GC.prefix);
      enc.byte(GC.ref_cast);
      heapTypeImmediate(enc, instr.typeIdx);
      break;
    case "ref.cast_null":
      if (valCtx) vHeapType(instr.typeIdx);
      enc.byte(GC.prefix);
      enc.byte(GC.ref_cast_null);
      heapTypeImmediate(enc, instr.typeIdx);
      break;
    case "any.convert_extern":
      enc.byte(GC.prefix);
      enc.byte(GC.any_convert_extern);
      break;
    case "ref.i31":
      enc.byte(GC.prefix);
      enc.byte(GC.ref_i31);
      break;
    case "i31.get_s":
      enc.byte(GC.prefix);
      enc.byte(GC.i31_get_s);
      break;
    case "extern.convert_any":
      enc.byte(GC.prefix);
      enc.byte(GC.extern_convert_any);
      break;
    case "ref.test":
      if (valCtx) vHeapType(instr.typeIdx);
      enc.byte(GC.prefix);
      enc.byte(GC.ref_test);
      heapTypeImmediate(enc, instr.typeIdx);
      break;
    case "struct.new":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.struct_new);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "struct.get":
      if (valCtx) vStructField(instr.typeIdx, instr.fieldIdx, "struct.get");
      enc.byte(GC.prefix);
      enc.byte(GC.struct_get);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.fieldIdx);
      break;
    case "struct.set":
      if (valCtx) vStructField(instr.typeIdx, instr.fieldIdx, "struct.set");
      enc.byte(GC.prefix);
      enc.byte(GC.struct_set);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.fieldIdx);
      break;
    case "array.new":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_new);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "array.new_fixed":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_new_fixed);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      enc.u32(instr.length);
      break;
    case "array.new_default":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_new_default);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "array.get":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_get);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "array.get_s":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_get_s);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "array.get_u":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_get_u);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "array.set":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_set);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "array.len":
      enc.byte(GC.prefix);
      enc.byte(GC.array_len);
      break;
    case "array.copy":
      if (valCtx) {
        vIdx("type", instr.dstTypeIdx, valCtx.numTypes);
        vIdx("type", instr.srcTypeIdx, valCtx.numTypes);
      }
      enc.byte(GC.prefix);
      enc.byte(GC.array_copy);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.dstTypeIdx);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.srcTypeIdx);
      break;
    case "array.fill":
      if (valCtx) vIdx("type", instr.typeIdx, valCtx.numTypes);
      enc.byte(GC.prefix);
      enc.byte(GC.array_fill);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "ref.func": {
      const target2 = fIdx(instr.funcIdx);
      if (valCtx) vIdx("function", target2, valCtx.numFuncs);
      enc.byte(OP.ref_func);
      indexImmediate(enc, RELOC.R_WASM_FUNCTION_INDEX_LEB, target2);
      break;
    }
    case "call_ref":
      if (valCtx) vSignature(instr.typeIdx);
      enc.byte(OP.call_ref);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "return_call_ref":
      if (valCtx) vSignature(instr.typeIdx);
      enc.byte(OP.return_call_ref);
      indexImmediate(enc, RELOC.R_WASM_TYPE_INDEX_LEB, instr.typeIdx);
      break;
    case "memory.size":
      enc.byte(OP.memory_size);
      enc.byte(0);
      break;
    case "memory.grow":
      enc.byte(OP.memory_grow);
      enc.byte(0);
      break;
    // Bulk memory (#4540). Both are `0xFC <u32 subopcode> …`; the module MUST
    // also carry a data-count section (id 12) or a validator rejects
    // `memory.init` before it ever reads the data section — see emitBinary.
    case "memory.init":
      enc.byte(OP.misc_prefix);
      enc.u32(8);
      enc.u32(instr.dataIdx);
      enc.byte(0);
      break;
    case "data.drop":
      enc.byte(OP.misc_prefix);
      enc.u32(9);
      enc.u32(instr.dataIdx);
      break;
    // `memory.copy` carries TWO memory indices (dst then src) and `memory.fill`
    // one. Neither needs the data-count section — that requirement is specific
    // to the two opcodes above, which name a data segment.
    case "memory.copy":
      enc.byte(OP.misc_prefix);
      enc.u32(10);
      enc.byte(0);
      enc.byte(0);
      break;
    case "memory.fill":
      enc.byte(OP.misc_prefix);
      enc.u32(11);
      enc.byte(0);
      break;
    case "throw":
      if (valCtx) vIdx("exception tag", instr.tagIdx, valCtx.numTags);
      enc.byte(OP.throw);
      indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, instr.tagIdx);
      break;
    case "rethrow":
      enc.byte(OP.rethrow);
      enc.u32(instr.depth);
      break;
    case "try_table": {
      enc.byte(OP.try_table);
      encodeBlockType(instr.blockType, enc);
      enc.u32(instr.catches.length);
      for (const clause of instr.catches) {
        switch (clause.kind) {
          case "catch":
            enc.byte(0);
            if (clause.tagIdx === void 0) throw new Error("try_table catch is missing a tag index");
            if (valCtx) vIdx("exception tag", clause.tagIdx, valCtx.numTags);
            indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, clause.tagIdx);
            enc.u32(clause.depth);
            break;
          case "catch_ref":
            enc.byte(1);
            if (clause.tagIdx === void 0) throw new Error("try_table catch_ref is missing a tag index");
            if (valCtx) vIdx("exception tag", clause.tagIdx, valCtx.numTags);
            indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, clause.tagIdx);
            enc.u32(clause.depth);
            break;
          case "catch_all":
            enc.byte(2);
            enc.u32(clause.depth);
            break;
          case "catch_all_ref":
            enc.byte(3);
            enc.u32(clause.depth);
            break;
        }
      }
      encodeInstrArray(instr.body, enc);
      enc.byte(OP.end);
      break;
    }
    case "try": {
      enc.byte(OP.try);
      encodeBlockType(instr.blockType, enc);
      encodeInstrArray(instr.body, enc);
      for (const c of instr.catches) {
        if (valCtx) vIdx("exception tag", c.tagIdx, valCtx.numTags);
        enc.byte(OP.catch);
        indexImmediate(enc, RELOC.R_WASM_TAG_INDEX_LEB, c.tagIdx);
        encodeInstrArray(c.body, enc);
      }
      if (instr.catchAll) {
        enc.byte(OP.catch_all);
        encodeInstrArray(instr.catchAll, enc);
      }
      enc.byte(OP.end);
      break;
    }
    // Memory load/store (linear memory)
    case "i32.load":
      enc.byte(OP.i32_load);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "i32.load8_u":
      enc.byte(OP.i32_load8_u);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "i32.load8_s":
      enc.byte(OP.i32_load8_s);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "i32.load16_u":
      enc.byte(OP.i32_load16_u);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "i32.store":
      enc.byte(OP.i32_store);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "i64.store":
      enc.byte(OP.i64_store);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "i32.store8":
      enc.byte(OP.i32_store8);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "i32.store16":
      enc.byte(OP.i32_store16);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    // Integer division and remainder
    case "i32.div_s":
      enc.byte(OP.i32_div_s);
      break;
    case "i32.div_u":
      enc.byte(OP.i32_div_u);
      break;
    case "i32.rem_s":
      enc.byte(OP.i32_rem_s);
      break;
    case "i32.rem_u":
      enc.byte(OP.i32_rem_u);
      break;
    // Unsigned comparisons
    case "i32.lt_u":
      enc.byte(OP.i32_lt_u);
      break;
    case "i32.le_u":
      enc.byte(OP.i32_le_u);
      break;
    case "i32.gt_u":
      enc.byte(OP.i32_gt_u);
      break;
    // f64 memory load/store
    case "f64.load":
      enc.byte(OP.f64_load);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "f64.store":
      enc.byte(OP.f64_store);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    // f32 memory load/store and conversion
    case "f32.load":
      enc.byte(OP.f32_load);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "f32.store":
      enc.byte(OP.f32_store);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "f32.demote_f64":
      enc.byte(OP.f32_demote_f64);
      break;
    case "f64.promote_f32":
      enc.byte(OP.f64_promote_f32);
      break;
    // ---- SIMD v128 instructions ----
    case "v128.const":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_const);
      enc.v128(instr.bytes);
      break;
    case "v128.load":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_load);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.store":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_store);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.not":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_not);
      break;
    case "v128.and":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_and);
      break;
    case "v128.andnot":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_andnot);
      break;
    case "v128.or":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_or);
      break;
    case "v128.xor":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_xor);
      break;
    case "v128.bitselect":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_bitselect);
      break;
    case "v128.any_true":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_any_true);
      break;
    // i8x16
    case "i8x16.splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_splat);
      break;
    case "i8x16.extract_lane_s":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_extract_lane_s);
      enc.byte(instr.lane);
      break;
    case "i8x16.extract_lane_u":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_extract_lane_u);
      enc.byte(instr.lane);
      break;
    case "i8x16.replace_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_replace_lane);
      enc.byte(instr.lane);
      break;
    case "i8x16.eq":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_eq);
      break;
    case "i8x16.ne":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_ne);
      break;
    case "i8x16.all_true":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_all_true);
      break;
    case "i8x16.bitmask":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_bitmask);
      break;
    case "i8x16.swizzle":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_swizzle);
      break;
    case "i8x16.shuffle":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_shuffle);
      for (const lane of instr.lanes) enc.byte(lane);
      break;
    case "i8x16.add":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_add);
      break;
    case "i8x16.sub":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_sub);
      break;
    case "i8x16.min_u":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_min_u);
      break;
    case "i8x16.max_u":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i8x16_max_u);
      break;
    // i16x8
    case "i16x8.splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_splat);
      break;
    case "i16x8.extract_lane_s":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_extract_lane_s);
      enc.byte(instr.lane);
      break;
    case "i16x8.extract_lane_u":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_extract_lane_u);
      enc.byte(instr.lane);
      break;
    case "i16x8.replace_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_replace_lane);
      enc.byte(instr.lane);
      break;
    case "i16x8.eq":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_eq);
      break;
    case "i16x8.ne":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_ne);
      break;
    case "i16x8.lt_s":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_lt_s);
      break;
    case "i16x8.gt_s":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_gt_s);
      break;
    case "i16x8.all_true":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_all_true);
      break;
    case "i16x8.bitmask":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_bitmask);
      break;
    case "i16x8.add":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_add);
      break;
    case "i16x8.sub":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_sub);
      break;
    case "i16x8.mul":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_mul);
      break;
    case "i16x8.shl":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_shl);
      break;
    case "i16x8.shr_u":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i16x8_shr_u);
      break;
    // i32x4
    case "i32x4.splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_splat);
      break;
    case "i32x4.extract_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_extract_lane);
      enc.byte(instr.lane);
      break;
    case "i32x4.replace_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_replace_lane);
      enc.byte(instr.lane);
      break;
    case "i32x4.eq":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_eq);
      break;
    case "i32x4.ne":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_ne);
      break;
    case "i32x4.all_true":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_all_true);
      break;
    case "i32x4.bitmask":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_bitmask);
      break;
    case "i32x4.add":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_add);
      break;
    case "i32x4.sub":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_sub);
      break;
    case "i32x4.mul":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_mul);
      break;
    case "i32x4.shl":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_shl);
      break;
    case "i32x4.shr_s":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_shr_s);
      break;
    case "i32x4.shr_u":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i32x4_shr_u);
      break;
    // i64x2
    case "i64x2.splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_splat);
      break;
    case "i64x2.extract_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_extract_lane);
      enc.byte(instr.lane);
      break;
    case "i64x2.replace_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_replace_lane);
      enc.byte(instr.lane);
      break;
    case "i64x2.add":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_add);
      break;
    case "i64x2.sub":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_sub);
      break;
    case "i64x2.mul":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_mul);
      break;
    case "i64x2.eq":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_eq);
      break;
    case "i64x2.ne":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.i64x2_ne);
      break;
    // f32x4
    case "f32x4.splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_splat);
      break;
    case "f32x4.extract_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_extract_lane);
      enc.byte(instr.lane);
      break;
    case "f32x4.replace_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_replace_lane);
      enc.byte(instr.lane);
      break;
    case "f32x4.eq":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_eq);
      break;
    case "f32x4.add":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_add);
      break;
    case "f32x4.sub":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_sub);
      break;
    case "f32x4.mul":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_mul);
      break;
    case "f32x4.div":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f32x4_div);
      break;
    // f64x2
    case "f64x2.splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_splat);
      break;
    case "f64x2.extract_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_extract_lane);
      enc.byte(instr.lane);
      break;
    case "f64x2.replace_lane":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_replace_lane);
      enc.byte(instr.lane);
      break;
    case "f64x2.eq":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_eq);
      break;
    case "f64x2.ne":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_ne);
      break;
    case "f64x2.add":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_add);
      break;
    case "f64x2.sub":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_sub);
      break;
    case "f64x2.mul":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_mul);
      break;
    case "f64x2.div":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.f64x2_div);
      break;
    // SIMD load splat variants
    case "v128.load8_splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_load8_splat);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.load16_splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_load16_splat);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.load32_splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_load32_splat);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.load64_splat":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_load64_splat);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.load32_zero":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_load32_zero);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "v128.load64_zero":
      enc.byte(OP.simd_prefix);
      enc.u32(SIMD.v128_load64_zero);
      enc.u32(instr.align);
      enc.u32(instr.offset);
      break;
    case "end":
      enc.byte(OP.end);
      break;
    case "br_table":
      enc.byte(OP.br_table);
      enc.u32(instr.targets.length);
      for (const t of instr.targets) enc.u32(t);
      enc.u32(instr.defaultDepth);
      break;
    // #1939 — fail loud on an op with no encoding case. The `never` binding is
    // a compile-time exhaustiveness check over the real Instr union, so a new
    // union variant without a matching encoding case is a type error here rather
    // than a silent omission from the binary (the worst failure shape: it
    // surfaces far downstream as an opaque wasm validation error with no link to
    // the source op). The runtime throw is the belt-and-braces backstop for any
    // remaining `as Instr` assertion that injects an off-union op string. The
    // double-cast `as unknown as Instr` form (#1095) has been eliminated.
    default: {
      const unknown = instr;
      throw new Error(`encodeInstr: unknown op "${unknown.op ?? "<no op>"}"`);
    }
  }
}

// src/shared/contracts/prepared-ir-program-errors.ts
var PreparedIrProgramInvariantError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "PreparedIrProgramInvariantError";
  }
};

// src/wasm/physical/validate-module.ts
function fail(detail) {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", detail);
}
function checkIndex(index, count, kind) {
  if (!Number.isInteger(index) || index < 0 || index >= count) fail(`unresolved ${kind} index ${index}`);
}
function importCount(module, kind) {
  return module.imports.filter((record) => record.desc.kind === kind).length;
}
function physicalFunctionIndex(module, handle) {
  if (handle >= STABLE_FUNC_BASE) {
    const position = module.funcOrdinalToPosition[handle - STABLE_FUNC_BASE];
    if (position === void 0) fail(`unresolved function handle ${handle}`);
    checkIndex(position, module.functions.length, "defined function");
    return importCount(module, "func") + position;
  }
  checkIndex(handle, importCount(module, "func") + module.functions.length, "function");
  return handle;
}
function directCallMatcher(module) {
  return (op, target2) => op?.op === "call" && physicalFunctionIndex(module, op.funcIdx) === target2;
}

// src/backend/wasmgc/program/canonical-gc-types.ts
function canonicalTypes(types, groups, next2) {
  const table2 = indexPhysicalTypes(types);
  const ids = [];
  for (const { start, end } of planPhysicalTypeSection(table2).groups) {
    const ref2 = (index) => (index >= start ? `r${index - start}` : ids[index]);
    const value = (type) =>
      type.kind === "ref" || type.kind === "ref_null" ? [type.kind, ref2(type.typeIdx)] : type.kind;
    const members2 = table2.entries.slice(start, end + 1).map(({ definition: d }) => {
      const t = d.kind === "sub" ? d.type : d;
      const parent = d.kind === "sub" ? d.superType : d.kind === "struct" ? d.superTypeIdx : null;
      const final = d.kind === "sub" ? d.final : d.kind === "struct" && d.superTypeIdx !== void 0 ? !!d.final : true;
      const shape =
        t.kind === "func"
          ? [t.params.map(value), t.results.map(value)]
          : t.kind === "struct"
            ? t.fields.map((f) => [value(f.type), f.mutable])
            : [value(t.element), t.mutable];
      return [final, parent == null || parent < 0 ? null : ref2(parent), t.kind, shape];
    });
    const key2 = JSON.stringify(members2);
    let canonical = groups.get(key2);
    if (!canonical) groups.set(key2, (canonical = members2.map(() => next2.id++)));
    ids.push(...canonical);
  }
  return ids;
}

// src/backend/wasmgc/program/predicate-flow.ts
var bit = { kind: "i32" };
function predicateFlow(mod, helpers, predicate) {
  const calls = directCallMatcher(mod);
  const check = physicalFunctionIndex(mod, helpers.check);
  const box = physicalFunctionIndex(mod, helpers.box);
  return (fn, arity) => {
    let candidate2 = false;
    walkInstructionDag(fn.body, (op) => {
      candidate2 ||= predicate(op);
    });
    if (!candidate2) return fn;
    const exposed = /* @__PURE__ */ new Set();
    const invalid = /* @__PURE__ */ new Set();
    const tested = /* @__PURE__ */ new Set();
    const sources = /* @__PURE__ */ new Map();
    const lists = /* @__PURE__ */ new Map([[fn.body, []]]);
    const parents = /* @__PURE__ */ new Map();
    const transfers = /* @__PURE__ */ new Set();
    for (const ops of lists.keys()) {
      for (const [j, op] of ops.entries()) {
        if (op.op === "local.get") {
          const prev = ops[j - 1];
          if (prev?.op !== "local.set" || prev.index !== op.index) exposed.add(op.index);
          if (calls(ops[j + 1], check)) tested.add(op.index);
          else invalid.add(op.index);
        } else if (op.op === "local.tee") invalid.add(op.index);
        else if (op.op === "local.set" && j > 0) {
          const values = sources.get(op.index) ?? [];
          values.push(ops[j - 1]);
          sources.set(op.index, values);
        }
        if ("depth" in op || op.op === "br_table" || op.op === "try_table") transfers.add(ops);
        walkChildren(op, (child) => {
          const edges = parents.get(child) ?? [];
          edges.push(ops);
          parents.set(child, edges);
          if (!lists.has(child)) lists.set(child, []);
        });
      }
    }
    for (const child of transfers) {
      for (const parent of parents.get(child) ?? []) transfers.add(parent);
    }
    function spill(ops, at) {
      const set3 = ops[at],
        get6 = ops[at + 1];
      return (
        set3?.op === "local.set" && get6?.op === "local.get" && set3.index === get6.index && !exposed.has(set3.index)
      );
    }
    const endsInPredicate = (ops) => {
      const last = ops.at(spill(ops, ops.length - 2) ? -3 : -1);
      return !!last && predicate(last);
    };
    function join(op) {
      if (
        op?.op !== "if" ||
        op.blockType.kind !== "val" ||
        op.blockType.type.kind !== "anyref" ||
        !op.else ||
        !(endsInPredicate(op.then) || endsInPredicate(op.else))
      )
        return false;
      return !transfers.has(op.then) && !transfers.has(op.else);
    }
    const bits = /* @__PURE__ */ new Set();
    for (const index of tested) {
      if (invalid.has(index) || fn.locals[index - arity]?.type.kind !== "anyref") continue;
      if (sources.get(index)?.some((op) => predicate(op) || join(op) || calls(op, box))) bits.add(index);
    }
    const checkUse = { op: "call", funcIdx: helpers.check };
    const demanded = /* @__PURE__ */ new Map();
    function demand(out) {
      if (calls(out.at(-1), box)) {
        out.pop();
        out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
      } else out.push(checkUse);
    }
    function arm(source) {
      const result = demanded.get(source) ?? [];
      demanded.set(source, result);
      return result;
    }
    const original = (child) => lists.get(child);
    for (const [ops, out] of lists) {
      for (let j = 0; j < ops.length; j++) {
        const op = ops[j];
        if (op.op === "local.get" && bits.has(op.index)) {
          out.push(op);
          j++;
        } else if (op.op === "local.set" && bits.has(op.index)) {
          const prev = ops[j - 1];
          if (join(prev)) {
            out.pop();
            out.push({ ...prev, blockType: { kind: "val", type: bit }, then: arm(prev.then), else: arm(prev.else) });
          } else demand(out);
          out.push(op);
        } else if (op.op === "local.set" && spill(ops, j) && j > 0 && predicate(ops[j - 1])) {
          j++;
        } else if (calls(op, check) && calls(out.at(-1), box)) demand(out);
        else out.push(rewriteChildren(op, original));
      }
    }
    for (const [ops, out] of demanded) {
      for (const op of original(ops)) out.push(op);
      demand(out);
    }
    return {
      ...fn,
      locals: fn.locals.map((local5, i) => (bits.has(i + arity) ? { ...local5, type: bit } : local5)),
      body: original(fn.body),
    };
  };
}

// src/backend/wasmgc/program/predicate-entries.ts
var bit2 = { kind: "i32" };
function predicateShape(mod, body, arity, helpers) {
  const check = physicalFunctionIndex(mod, helpers.check);
  const box = physicalFunctionIndex(mod, helpers.box);
  const calls = directCallMatcher(mod);
  const parameters = /* @__PURE__ */ new Set();
  const invalid = /* @__PURE__ */ new Set();
  const repeated = /* @__PURE__ */ new Set();
  let returns = 0,
    tail = false;
  let boxed = body.at(-1)?.op === "return" || body.at(-1)?.op === "unreachable";
  const depths = /* @__PURE__ */ new WeakMap();
  function visit(ops, depth2) {
    if ((depths.get(ops) ?? Infinity) <= depth2) return;
    depths.set(ops, depth2);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j];
      if (isLocalAccess(op) && op.index > 0 && op.index <= arity) {
        if (op.op === "local.get" && calls(ops[j + 1], check)) {
          if (parameters.has(op.index)) repeated.add(op.index);
          parameters.add(op.index);
        } else invalid.add(op.index);
      }
      if (op.op === "return") {
        returns++;
        if (!calls(ops[j - 1], box)) boxed = false;
      }
      if (op.op === "return_call" || op.op === "return_call_ref") tail = true;
      if (op.op === "try" || op.op === "try_table" || op.op === "br_table" || ("depth" in op && op.depth >= depth2))
        boxed = false;
      walkChildren(op, (child) => visit(child, depth2 + 1));
    }
  }
  visit(body, 0);
  if (tail) return;
  for (const i of invalid) parameters.delete(i);
  const result = boxed && returns > 0;
  if (!result && !parameters.size) return;
  return {
    parameters,
    repeated: [...parameters].some((i) => repeated.has(i)),
    result,
    check,
    box,
    boxedInput: (arity2, prev) => parameters.has(arity2) && calls(prev, box),
    consumes: (op) => result && calls(op, check),
  };
}
function movePredicate(fn, sig, shape, index) {
  const { parameters, result, check, box } = shape;
  const cache2 = /* @__PURE__ */ new WeakMap();
  function project(ops) {
    const prior = cache2.get(ops);
    if (prior) return prior;
    const out = [];
    cache2.set(ops, out);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j];
      if (op.op === "local.get" && parameters.has(op.index)) {
        out.push(op);
        j++;
      } else if (result && op.op === "call" && ops[j + 1]?.op === "return") {
        out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
      } else out.push(rewriteChildren(op, project));
    }
    return out;
  }
  const adapter = [];
  for (const i of sig.params.keys()) {
    adapter.push({ op: "local.get", index: i });
    if (parameters.has(i)) adapter.push({ op: "call", funcIdx: check });
  }
  adapter.push({ op: "call", funcIdx: index });
  if (result) adapter.push({ op: "call", funcIdx: box });
  const type = {
    kind: "func",
    params: sig.params.map((p, i) => (parameters.has(i) ? bit2 : p)),
    results: result ? [bit2] : sig.results,
  };
  return { adapter: { ...fn, body: adapter, locals: [] }, type, body: project(fn.body) };
}

// src/backend/wasmgc/program/guarded-prototype-methods.ts
var privateTags = /* @__PURE__ */ new WeakMap();
var privateMethodTag = (allocation2) => privateTags.get(allocation2);
function methodEntries(functions, undefinedGlobal, append) {
  const signatures = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  function resolve2(call2, before, next2) {
    const { plan, index, variants, arity, abi } = call2;
    const { shape } = plan;
    const input = shape?.boxedInput(arity, before) ?? false;
    const consume = shape?.consumes(next2) ?? false;
    const mode = Number(consume) + 2 * Number(input);
    const key2 = 4 * arity + mode;
    const old = variants.get(key2);
    if (old !== void 0) return { funcIdx: old, input, consume };
    let typeIdx = call2.typeIdx;
    if (mode) {
      const typeKey = 4 * typeIdx + mode;
      typeIdx =
        signatures.get(typeKey) ??
        append({
          kind: "func",
          params: input ? [...abi.params.slice(0, -1), { kind: "i32" }] : abi.params,
          results: consume ? [{ kind: "i32" }] : abi.results,
        });
      signatures.set(typeKey, typeIdx);
    }
    if (shape && plan.entry === void 0 && (mode || shape.repeated || [...shape.parameters].some((i) => i > arity))) {
      plan.entry = functions.length;
      functions.push(functions[index]);
    }
    const funcIdx = functions.length;
    functions.push(functions[index]);
    pending.set(funcIdx, () =>
      methodWrapper(
        call2,
        typeIdx,
        undefinedGlobal,
        shape && plan.entry !== void 0 ? { ...shape, entry: plan.entry, consume, input } : void 0,
      ),
    );
    variants.set(key2, funcIdx);
    return { funcIdx, input, consume };
  }
  return {
    resolve: resolve2,
    finish() {
      for (const [index, emit] of pending) functions[index] = emit();
    },
  };
}
function guardedEntrySites(resources) {
  const allocations = /* @__PURE__ */ new Map();
  const uses = /* @__PURE__ */ new Map();
  function inspect2(op) {
    if (op.op === "struct.new" && op.sourceClosure?.method) {
      const id = op.sourceClosure.method;
      const previous = allocations.get(id);
      allocations.set(id, previous === void 0 || previous === op ? op : null);
    }
    if (op.op === "call" && op.prototypeMethod) {
      const sites = uses.get(op.prototypeMethod) ?? /* @__PURE__ */ new Set();
      sites.add(op);
      uses.set(op.prototypeMethod, sites);
    }
  }
  return { resources, allocations, uses, inspect: inspect2 };
}
function guardSourceEntries(mod, { resources, allocations, uses }, masks, helpers) {
  if (!allocations.size || !uses.size) return mod;
  const targets = new Map(resources.targets.map((t) => [physicalFunctionIndex(mod, t.handle), t]));
  const dispatchers = new Map(resources.dispatchers.map((t) => [physicalFunctionIndex(mod, t.handle), t]));
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types],
    functions = [...mod.functions];
  const tagged = /* @__PURE__ */ new Map();
  const replacements = /* @__PURE__ */ new Map();
  const plans = /* @__PURE__ */ new Map();
  const calls = /* @__PURE__ */ new Map();
  let nextType = entries.length;
  for (const [id, allocation2] of allocations) {
    const sites = uses.get(id);
    if (!sites || !allocation2) continue;
    const hint = allocation2.sourceClosure;
    const index = physicalFunctionIndex(mod, hint.target);
    const target2 = targets.get(index);
    if (!target2 || target2.allocation !== allocation2.typeIdx) continue;
    const td = entries[target2.allocation].definition;
    const base = td.kind === "sub" ? td.type : td;
    if (base.kind !== "struct" || (td.kind === "sub" ? td.final : base.final || base.superTypeIdx === void 0)) continue;
    const fd = entries[mod.functions[index].typeIdx].definition;
    const sig = fd.kind === "sub" ? fd.type : fd;
    if (sig.kind !== "func" || sig.results.length !== 1 || sig.results[0].kind !== "anyref") continue;
    const self = sig.params[0];
    if ((self?.kind !== "ref" && self?.kind !== "ref_null") || self.typeIdx !== target2.self) continue;
    const mask = masks[index];
    const hidden = [...(mask & 1 ? ["anyref"] : []), ...(mask & 2 ? ["i32"] : []), ...(mask & 4 ? ["anyref"] : [])];
    if (
      sig.params.length !== 1 + target2.arity + hidden.length ||
      sig.params.slice(1, 1 + target2.arity).some((t) => t.kind !== "anyref") ||
      hidden.some((kind, i) => sig.params[1 + target2.arity + i].kind !== kind)
    )
      continue;
    const plan = plans.get(index) ?? {
      sig,
      shape: helpers && predicateShape(mod, mod.functions[index].body, target2.arity, helpers),
    };
    plans.set(index, plan);
    const variants = /* @__PURE__ */ new Map();
    for (const site of sites) {
      const position = physicalFunctionIndex(mod, site.funcIdx);
      const dispatcher = dispatchers.get(position);
      if (!dispatcher || dispatcher.arity > target2.arity) continue;
      const typeIdx = mod.functions[position].typeIdx;
      const fallback = entries[typeIdx].definition;
      const abi = fallback.kind === "sub" ? fallback.type : fallback;
      if (
        abi.kind !== "func" ||
        abi.params.length !== dispatcher.arity + 2 ||
        abi.params.some((p) => p.kind !== "anyref") ||
        abi.results.length !== 1 ||
        abi.results[0].kind !== "anyref"
      )
        continue;
      let carrier = tagged.get(target2.allocation);
      if (!carrier) {
        carrier = { type: nextType++, field: base.fields.length };
        types.push({
          kind: "sub",
          name: "__method_tag",
          superType: target2.allocation,
          final: true,
          type: {
            kind: "struct",
            name: "__method_tag",
            fields: [...base.fields, { name: "__method", type: { kind: "i32" }, mutable: false }],
          },
        });
        tagged.set(target2.allocation, carrier);
      }
      calls.set(site, {
        target: target2,
        index,
        mask,
        carrier,
        arity: dispatcher.arity,
        dispatcher: site.funcIdx,
        typeIdx,
        abi,
        plan,
        variants,
      });
      const taggedAllocation = { ...allocation2, typeIdx: carrier.type };
      privateTags.set(taggedAllocation, { ...carrier, tag: index });
      replacements.set(allocation2, [{ op: "i32.const", value: index }, taggedAllocation]);
    }
  }
  if (!replacements.size) return mod;
  const ids = canonicalTypes(types, /* @__PURE__ */ new Map(), { id: 0 });
  const originals = new Set(ids.slice(0, entries.length));
  if (ids.slice(entries.length).some((id) => originals.has(id))) return mod;
  const methods = methodEntries(functions, resources.undefinedGlobal, (type) => {
    types.push(type);
    return nextType++;
  });
  const cache2 = /* @__PURE__ */ new WeakMap();
  function rewrite(ops) {
    const previous = cache2.get(ops);
    if (previous) return previous;
    const out = [];
    cache2.set(ops, out);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j];
      const replacement = replacements.get(op);
      const call2 = calls.get(op);
      if (replacement) out.push(...replacement);
      else if (call2 && op.op === "call") {
        const { funcIdx, consume, input } = methods.resolve(call2, ops[j - 1], ops[j + 1]);
        if (input) {
          out.pop();
          out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
        }
        out.push({ ...op, funcIdx });
        if (consume) j++;
      } else out.push(rewriteChildren(op, rewrite));
    }
    return out;
  }
  const flow = helpers && predicateFlow(mod, helpers, (op) => !!calls.get(op)?.plan.shape?.result);
  for (const [i, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    const source = flow && sig?.kind === "func" ? flow(fn, sig.params.length) : fn;
    functions[i] = { ...source, body: rewrite(source.body) };
  }
  methods.finish();
  const names = new Set(functions.map((fn) => fn.name));
  for (const [i, { entry, shape, sig }] of plans) {
    if (entry === void 0 || !shape) continue;
    const fn = functions[i];
    const projected = movePredicate(fn, sig, shape, entry);
    let name = fn.name + "__bits";
    while (names.has(name)) name += "_";
    names.add(name);
    functions[i] = projected.adapter;
    functions[entry] = { ...fn, name, exported: false, typeIdx: nextType++, body: projected.body };
    types.push(projected.type);
  }
  return { ...mod, types, functions };
}
function methodWrapper({ target: target2, index, mask, carrier, arity, dispatcher }, typeIdx, undefinedGlobal, typed) {
  const get6 = (l) => ({ op: "local.get", index: l });
  const fast = [get6(1), { op: "ref.cast", typeIdx: target2.self }];
  for (let i = 0; i < target2.arity; i++) {
    if (!typed?.parameters.has(i + 1))
      fast.push(i < arity ? get6(i + 2) : { op: "global.get", index: undefinedGlobal });
    else if (typed.input && i === arity - 1) fast.push(get6(i + 2));
    else if (i < arity) fast.push(get6(i + 2), { op: "call", funcIdx: typed.check });
    else fast.push({ op: "i32.const", value: 0 });
  }
  if (mask & 1) fast.push(get6(0));
  if (mask & 2) fast.push({ op: "i32.const", value: arity });
  if (mask & 4) fast.push({ op: "ref.null.eq" });
  fast.push({ op: "call", funcIdx: typed?.entry ?? target2.handle });
  if (typed?.result && !typed.consume) fast.push({ op: "call", funcIdx: typed.box });
  fast.push({ op: "return" });
  return {
    name:
      "__guarded_method_" + index + "_" + arity + (typed?.consume ? "__truth" : "") + (typed?.input ? "__input" : ""),
    typeIdx,
    exported: false,
    locals: [],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get6(1),
          { op: "ref.test", typeIdx: carrier.type },
          { op: "i32.eqz" },
          { op: "br_if", depth: 0 },
          get6(1),
          { op: "ref.cast", typeIdx: carrier.type },
          { op: "struct.get", typeIdx: carrier.type, fieldIdx: carrier.field },
          { op: "i32.const", value: index },
          { op: "i32.ne" },
          { op: "br_if", depth: 0 },
          ...fast,
        ],
      },
      ...Array.from({ length: arity + 2 }, (_, i) => get6(i)),
      ...(typed?.input ? [{ op: "call", funcIdx: typed.box }] : []),
      { op: "call", funcIdx: dispatcher },
      ...(typed?.consume ? [{ op: "call", funcIdx: typed.check }] : []),
    ],
  };
}

// src/backend/wasmgc/program/invocation-scope.ts
function invocationExpression(body, globals) {
  const saved = /* @__PURE__ */ new Map();
  let cursor2 = 0;
  while (body[cursor2]?.op === "global.get") {
    const read = body[cursor2],
      write = body[cursor2 + 1];
    if (read.op !== "global.get" || !globals.includes(read.index) || write?.op !== "local.set") return;
    if (saved.has(read.index) || [...saved.values()].includes(write.index)) return;
    saved.set(read.index, write.index);
    cursor2 += 2;
  }
  if (saved.size !== globals.length) return;
  const boundary = body[cursor2++];
  function restores(ops) {
    if (ops.length !== 2 * saved.size) return false;
    const remaining = new Map(saved);
    for (let i = 0; i < ops.length; i += 2) {
      const read = ops[i],
        write = ops[i + 1];
      if (read.op !== "local.get" || write.op !== "global.set" || remaining.get(write.index) !== read.index)
        return false;
      remaining.delete(write.index);
    }
    return true;
  }
  const returned = body.at(-1);
  if (returned?.op !== "local.get" || !restores(body.slice(cursor2, -1))) return;
  if (boundary?.op !== "block") return;
  const inner = boundary.body[0],
    join = boundary.body.at(-1),
    rethrow = boundary.body.at(-2);
  if (
    inner?.op !== "block" ||
    inner.body.length !== 2 ||
    rethrow?.op !== "throw" ||
    join?.op !== "br" ||
    join.depth !== 0 ||
    !restores(boundary.body.slice(1, -2))
  )
    return;
  const [guard, skip] = inner.body;
  if (guard?.op !== "try_table" || skip?.op !== "br" || skip.depth !== 1 || guard.catches.length !== 1) return;
  const clause = guard.catches[0];
  if (clause.kind !== "catch" || clause.tagIdx !== rethrow.tagIdx || clause.depth !== 0) return;
  const protectedBody = guard.body;
  const result = protectedBody.at(-1);
  if (result?.op !== "local.set" || !result.nativeInvocationResult || returned.index !== result.index) return;
  const saveLocals = new Set(saved.values());
  if (saveLocals.has(result.index)) return;
  const expression = protectedBody.slice(0, -1);
  const visited = /* @__PURE__ */ new Map();
  function closed(ops, depth2) {
    let seen = visited.get(depth2);
    if (!seen) visited.set(depth2, (seen = /* @__PURE__ */ new WeakSet()));
    if (seen.has(ops)) return true;
    seen.add(ops);
    return ops.every((op) => {
      if ((op.op === "local.get" || op.op === "local.set" || op.op === "local.tee") && saveLocals.has(op.index))
        return false;
      if (op.op === "return" || op.op === "return_call" || op.op === "return_call_ref") return false;
      if ((op.op === "br" || op.op === "br_if" || op.op === "rethrow") && op.depth >= depth2) return false;
      if (op.op === "br_table" && [op.defaultDepth, ...op.targets].some((d) => d >= depth2)) return false;
      if (op.op === "try_table" && op.catches.some((c) => c.depth >= depth2)) return false;
      let internal = true;
      walkChildren(op, (child) => {
        if (!closed(child, depth2 + 1)) internal = false;
      });
      return internal;
    });
  }
  return closed(expression, 0) ? expression : void 0;
}
function incomingContext(ops, globals, visit) {
  const cache2 = Array.from({ length: 8 }, () => /* @__PURE__ */ new WeakSet());
  function scan(body, mask) {
    const seen = cache2[mask];
    if (seen.has(body)) return;
    seen.add(body);
    for (const i of body) {
      visit(i, mask);
      if (i.op === "global.set") {
        const field7 = globals.indexOf(i.index);
        if (field7 >= 0) mask &= ~(1 << field7);
      } else walkChildren(i, (child) => scan(child, mask));
    }
  }
  scan(ops, 7);
}
function usesAfterCall(ops, consumes, reads2) {
  let unsafe = 0;
  const seen = Array.from({ length: 8 }, () => /* @__PURE__ */ new WeakMap());
  function scan(body, after) {
    const memo = seen[after],
      cached = memo.get(body);
    if (cached !== void 0) return cached;
    for (let n2 = body.length - 1; n2 >= 0; n2--) {
      const i = body[n2];
      if (consumes(i)) unsafe |= after;
      let next2 = after;
      if (i.op === "loop")
        walkInstructionDag(i.body, (op) => {
          next2 |= reads2(op);
        });
      if (i.op === "try") {
        for (const c of i.catches) next2 |= scan(c.body, after);
        if (i.catchAll) next2 |= scan(i.catchAll, after);
      }
      let children = 0;
      walkChildren(i, (child) => {
        children |= scan(child, next2);
      });
      after |= reads2(i) | children;
    }
    memo.set(body, after);
    return after;
  }
  scan(ops, 0);
  return unsafe;
}
function consumesArguments(body, globals) {
  const resets = /* @__PURE__ */ new Set();
  for (let i = 1; i < body.length; i++) {
    const op = body[i],
      value = body[i - 1];
    if (op.op !== "global.set") continue;
    if (
      (op.index === globals[1] && value.op === "i32.const" && value.value === -1) ||
      (op.index === globals[2] && value.op === "ref.null")
    )
      resets.add(op);
  }
  if (resets.size !== 2 || new Set([...resets].map((i) => (i.op === "global.set" ? i.index : -1))).size !== 2)
    return false;
  let valid = true;
  const allowed = /* @__PURE__ */ new Set([
    "global.get",
    "local.get",
    "local.set",
    "local.tee",
    "if",
    "unreachable",
    "drop",
    "ref.null",
    "ref.is_null",
    "ref.as_non_null",
    "struct.get",
    "i32.const",
    "i32.eq",
    "i32.add",
    "f64.convert_i32_s",
  ]);
  walkInstructionDag(body, (i) => {
    if (!resets.has(i) && !allowed.has(i.op)) valid = false;
  });
  return valid;
}

// src/backend/wasmgc/program/invocation-context-plan.ts
function planInvocationContext(mod, slots2) {
  if (mod.tags.length !== 1) return;
  const entries = indexPhysicalTypes(mod.types).entries;
  if (
    entries.some(
      ({ definition: t }) => t.kind === "sub" && t.type.kind === "func" && (!t.final || t.superType !== null),
    )
  )
    return;
  const identities = canonicalTypes(mod.types, /* @__PURE__ */ new Map(), { id: 0 });
  const n2 = mod.functions.length,
    family = (t) => n2 + identities[t];
  const target2 = (i) => {
    if (i.op === "call" || i.op === "return_call") return physicalFunctionIndex(mod, i.funcIdx);
    if (i.op === "call_ref" || i.op === "return_call_ref" || i.op === "call_indirect") return family(i.typeIdx);
    return -1;
  };
  const callers = Array.from({ length: n2 + entries.length }, () => /* @__PURE__ */ new Map());
  const edge = (from, to, mask) => callers[from].set(to, (callers[from].get(to) ?? 0) | mask);
  const used = callers.map(() => 0),
    local5 = used.slice(),
    directUsers = /* @__PURE__ */ new Set(),
    address = /* @__PURE__ */ new Set();
  const addr = (t) => address.add(physicalFunctionIndex(mod, t));
  mod.declaredFuncRefs.forEach(addr);
  for (const elem of mod.elements) elem.funcIndices.forEach(addr);
  const scoped = new Set(slots2.adapters.map((h) => physicalFunctionIndex(mod, h)));
  const consumers = new Set(
    (slots2.argumentHelpers ?? [])
      .map((h) => physicalFunctionIndex(mod, h))
      .filter((f) => consumesArguments(mod.functions[f].body, slots2.globals)),
  );
  const ownedBodies = /* @__PURE__ */ new Map();
  let privateMask = 7;
  const entrySites = slots2.sourceMethods && guardedEntrySites(slots2.sourceMethods);
  const immutableSignatures = new Set(mod.tags.map((t) => t.typeIdx));
  for (const g of mod.globals)
    walkInstructionDag(g.init, (i) => {
      if (i.op === "ref.func") addr(i.funcIdx);
      if (i.op === "global.get") {
        const field7 = slots2.globals.indexOf(i.index);
        if (field7 >= 0) privateMask &= ~(1 << field7);
      }
    });
  const external = /* @__PURE__ */ new Set();
  for (const e of mod.exports) {
    if (e.desc.kind === "func") external.add(physicalFunctionIndex(mod, e.desc.index));
    if (e.desc.kind === "global") {
      const field7 = slots2.globals.indexOf(e.desc.index);
      if (field7 >= 0) privateMask &= ~(1 << field7);
    }
  }
  if (mod.startFuncIdx !== void 0) external.add(physicalFunctionIndex(mod, mod.startFuncIdx));
  for (const [f, fn] of mod.functions.entries()) {
    const expr = scoped.has(f) ? invocationExpression(fn.body, slots2.globals) : void 0;
    if (scoped.has(f) && !expr) return;
    if (expr) {
      ownedBodies.set(f, expr);
      local5[f] = 7;
    }
    const inspect2 = (i, mask) => {
      entrySites?.inspect(i);
      if (i.op === "ref.func") addr(i.funcIdx);
      if ("blockType" in i && i.blockType.kind === "type") immutableSignatures.add(i.blockType.typeIdx);
      const callee = target2(i);
      if (callee >= 0) {
        edge(callee, f, mask);
        if (consumers.has(callee)) directUsers.add(f);
      }
      if (i.op !== "global.get" && i.op !== "global.set") return;
      const field7 = slots2.globals.indexOf(i.index);
      if (field7 < 0) return;
      if (i.op === "global.get") used[f] |= mask & (1 << field7);
      else if (!scoped.has(f) && !(consumers.has(f) && field7 !== 0)) privateMask &= ~(1 << field7);
    };
    if (expr) incomingContext(expr, slots2.globals, inspect2);
    else walkInstructionDag(fn.body, (i) => inspect2(i, 7));
  }
  if (!privateMask) return;
  for (const f of address) {
    const group = family(mod.functions[f].typeIdx);
    edge(f, group, 7);
  }
  const need = used.slice();
  const queue = need.flatMap((m, i) => (m ? [i] : []));
  for (let i = 0; i < queue.length; i++) {
    const callee = queue[i];
    for (const [caller, mask] of callers[callee]) {
      const delta = need[callee] & mask & ~need[caller];
      if (delta) {
        need[caller] |= delta;
        queue.push(caller);
      }
    }
  }
  for (const f of external) privateMask &= ~need[f];
  if (consumers.size > 0 && privateMask & 6) {
    if (
      [...consumers].some((f) => address.has(f) || external.has(f)) ||
      [...directUsers].some((f) => external.has(f) || scoped.has(f))
    )
      privateMask &= 1;
    const affected = new Set(directUsers);
    for (const f of directUsers) if (address.has(f)) affected.add(family(mod.functions[f].typeIdx));
    for (const [f, fn] of mod.functions.entries()) {
      if (!(privateMask & 6)) break;
      let callsAffected = false;
      walkInstructionDag(fn.body, (i) => {
        if (affected.has(target2(i))) callsAffected = true;
      });
      if (!callsAffected) continue;
      const expr = ownedBodies.get(f);
      if (!expr) {
        privateMask &= 1;
        break;
      }
      const read = (i) => {
        if (i.op === "global.get") {
          const field7 = slots2.globals.indexOf(i.index);
          if (field7 >= 0) return 1 << field7;
        }
        return need[target2(i)] ?? 0;
      };
      privateMask &= ~(6 & usesAfterCall(expr, (i) => affected.has(target2(i)), read));
    }
  }
  const typeMasks = identities.map((_, t) => need[family(t)] & privateMask);
  if ([...immutableSignatures].some((t) => typeMasks[t])) return;
  const functionMasks = mod.functions.map(
    (fn, f) => (need[f] & privateMask) | (address.has(f) ? typeMasks[fn.typeIdx] : 0),
  );
  const adaptCalls = /* @__PURE__ */ new Set();
  for (const [f, mask] of functionMasks.entries()) {
    if (mask !== (need[f] & privateMask)) {
      for (const caller of callers[f].keys()) if (caller < n2) adaptCalls.add(caller);
    }
  }
  return {
    entries,
    entrySites,
    semanticMasks: need.slice(0, n2).map((m) => m & privateMask),
    adaptCalls,
    privateMask,
    local: local5.map((m) => m & privateMask),
    functionMasks,
    typeMasks,
    identities,
    ownedBodies,
    consumers,
  };
}

// src/backend/wasmgc/program/invocation-context.ts
var fields = [0, 1, 2];
var selected = (mask) => fields.filter((f) => (mask & (1 << f)) !== 0);
function liftInvocationContext(mod) {
  const slots2 = mod.invocationContext;
  if (!slots2) return mod;
  const plan = planInvocationContext(mod, slots2);
  if (!plan || !plan.functionMasks.some(Boolean)) return mod;
  const { entries, privateMask, local: local5, functionMasks, typeMasks } = plan;
  const fieldType = (f) => mod.globals[slots2.globals[f]].type;
  const carrier = (f) => (f === 2 ? { kind: "anyref" } : fieldType(f));
  const extended = (sig, mask) => ({
    ...sig,
    params: [...sig.params, ...selected(mask).map(carrier)],
  });
  const signature = (idx) => {
    const d = entries[idx].definition,
      t = d.kind === "sub" ? d.type : d;
    if (t.kind !== "func") throw new Error("expected invocation function signature");
    return t;
  };
  let next2 = 0;
  const definition = (t) => {
    if (t.kind === "rec") return { ...t, types: t.types.map(definition) };
    const mask = typeMasks[next2++];
    if (!mask) return t;
    if (t.kind === "func") return extended(t, mask);
    if (t.kind === "sub" && t.type.kind === "func") return { ...t, type: extended(t.type, mask) };
    throw new Error("non-callable type in an invocation family");
  };
  const types = mod.types.map(definition);
  const after = canonicalTypes(types, /* @__PURE__ */ new Map(), { id: 0 });
  const forward = /* @__PURE__ */ new Map(),
    backward = /* @__PURE__ */ new Map();
  for (const [i, a] of plan.identities.entries()) {
    const b = after[i];
    if ((forward.has(a) && forward.get(a) !== b) || (backward.has(b) && backward.get(b) !== a)) return mod;
    forward.set(a, b);
    backward.set(b, a);
  }
  const variants = /* @__PURE__ */ new Map();
  const variant = (t, mask) => {
    if (typeMasks[t] === mask) return t;
    const key2 = t + "/" + mask;
    if (!variants.has(key2)) {
      variants.set(key2, next2++);
      types.push({ ...extended(signature(t), mask), name: void 0 });
    }
    return variants.get(key2);
  };
  const functions = mod.functions.map((fn, f) => {
    const mask = functionMasks[f],
      own = local5[f];
    if (!(mask | own) && !plan.adaptCalls.has(f) && !plan.consumers.has(f))
      return { ...fn, typeIdx: variant(fn.typeIdx, 0) };
    const arity = signature(fn.typeIdx).params.length,
      params = selected(mask);
    const locals = [...fn.locals];
    const scratch = (type) => {
      locals.push({ name: "__context_" + locals.length, type });
      return arity + params.length + locals.length - 1;
    };
    const register = fields.map((field7) => {
      const i = params.indexOf(field7);
      return i >= 0 ? arity + i : own & (1 << field7) ? scratch(carrier(field7)) : -1;
    });
    const pass = (required, semantic = required) =>
      selected(required).map((field7) => {
        if (semantic & (1 << field7)) return { op: "local.get", index: register[field7] };
        return field7 === 1 ? { op: "i32.const", value: -1 } : { op: "ref.null.eq" };
      });
    const targets = /* @__PURE__ */ new Map();
    const memo = /* @__PURE__ */ new WeakMap();
    function body(ops) {
      const seen = memo.get(ops);
      if (seen) return seen;
      const out = [];
      memo.set(ops, out);
      for (let op of ops) {
        switch (op.op) {
          case "local.get":
          case "local.set":
          case "local.tee":
            if (op.index >= arity) op = { ...op, index: op.index + params.length };
            break;
          case "global.get":
          case "global.set": {
            const field7 = slots2.globals.indexOf(op.index);
            if (field7 < 0 || !(privateMask & (1 << field7))) break;
            const get6 = op.op === "global.get";
            if (!get6 && register[field7] < 0) {
              out.push({ op: "drop" });
              continue;
            }
            out.push({ ...op, op: get6 ? "local.get" : "local.set", index: register[field7] });
            const t = fieldType(field7);
            if (get6 && field7 === 2 && t.kind === "ref_null") out.push({ op: "ref.cast_null", typeIdx: t.typeIdx });
            continue;
          }
          case "call":
          case "return_call":
            {
              const callee = physicalFunctionIndex(mod, op.funcIdx);
              out.push(...pass(functionMasks[callee], plan.semanticMasks[callee]));
              if (op.op === "call" && plan.consumers.has(callee) && privateMask & 6) {
                out.push(op);
                if (privateMask & 2 && register[1] >= 0)
                  out.push({ op: "i32.const", value: -1 }, { op: "local.set", index: register[1] });
                if (privateMask & 4 && register[2] >= 0)
                  out.push({ op: "ref.null.eq" }, { op: "local.set", index: register[2] });
                continue;
              }
            }
            break;
          case "call_ref":
          case "return_call_ref":
          case "call_indirect": {
            const need = typeMasks[op.typeIdx];
            if (!need) break;
            const key2 = op.op === "call_indirect" ? -1 : op.typeIdx;
            if (!targets.has(key2))
              targets.set(key2, scratch(key2 < 0 ? { kind: "i32" } : { kind: "ref_null", typeIdx: key2 }));
            const index = targets.get(key2);
            out.push({ op: "local.set", index }, ...pass(need), { op: "local.get", index });
            break;
          }
          default:
            op = rewriteChildren(op, body);
        }
        out.push(op);
      }
      return out;
    }
    return {
      ...fn,
      typeIdx: variant(fn.typeIdx, mask),
      locals,
      body: body((privateMask === 7 && plan.ownedBodies.get(f)) || fn.body),
    };
  });
  const wrappers = /* @__PURE__ */ new Map();
  const functionNames = new Set(mod.functions.map((f) => f.name));
  const external = (handle) => {
    const f = physicalFunctionIndex(mod, handle),
      mask = functionMasks[f];
    if (!mask) return handle;
    if (wrappers.has(f)) return wrappers.get(f);
    const fn = mod.functions[f],
      sig = signature(fn.typeIdx);
    const index = functions.length;
    wrappers.set(f, index);
    let name = fn.name + "__public";
    while (functionNames.has(name)) name += "_";
    functionNames.add(name);
    functions.push({
      name,
      exported: true,
      typeIdx: variant(fn.typeIdx, 0),
      locals: [],
      body: [
        ...sig.params.map((_, index2) => ({ op: "local.get", index: index2 })),
        ...selected(mask).map((field7) => ({ op: "global.get", index: slots2.globals[field7] })),
        { op: "call", funcIdx: handle },
      ],
    });
    return index;
  };
  const exports = mod.exports.map((e) =>
    e.desc.kind === "func" ? { ...e, desc: { ...e.desc, index: external(e.desc.index) } } : e,
  );
  const startFuncIdx = mod.startFuncIdx === void 0 ? void 0 : external(mod.startFuncIdx);
  const groups = /* @__PURE__ */ new Map(),
    sequence = { id: 0 };
  const original = canonicalTypes(mod.types, groups, sequence);
  const projected = canonicalTypes(types, groups, sequence);
  for (const old of mod.exports) {
    if (old.desc.kind !== "func") continue;
    const index = physicalFunctionIndex(mod, old.desc.index);
    const was = mod.functions[index];
    const now = functions[wrappers.get(index) ?? index];
    if (original[was.typeIdx] !== projected[now.typeIdx]) return mod;
  }
  const lifted = {
    ...mod,
    functions,
    types,
    exports,
    ...(startFuncIdx !== void 0 && { startFuncIdx }),
  };
  return privateMask === 7 && plan.entrySites
    ? guardSourceEntries(lifted, plan.entrySites, functionMasks, slots2.booleanDemand)
    : lifted;
}

// src/backend/wasmgc/program/property-read-profile.ts
var SCHEMA = "wasmgc-own-data-reads-v1";
var counterExport = "__js2_pgo_read_count";
var siteCountPrefix = "__js2_pgo_read_sites_";
function hotOwnDataSites(profile, moduleSha256) {
  if (profile.schema !== SCHEMA || profile.moduleSha256 !== moduleSha256)
    throw new Error("WasmGC property-read profile belongs to a different compiler output");
  const rows = [];
  for (const [site, [reads2, hits]] of profile.sites.entries()) {
    if (!Number.isSafeInteger(reads2) || !Number.isSafeInteger(hits) || hits < 0 || hits > reads2)
      throw new Error("Invalid WasmGC property-read counter");
    if (reads2 >= 16 && hits >= 0.98 * reads2) rows.push({ site, hits });
  }
  rows.sort((a, b) => b.hits - a.hits || a.site - b.site);
  return new Set(rows.slice(0, 64).map(({ site }) => site));
}

// src/backend/wasmgc/program/inline-own-data-read.ts
var pureProbeOps = /* @__PURE__ */ new Set([
  "global.get",
  "i32.const",
  "i32.ne",
  "i32.eqz",
  "i32.and",
  "i32.sub",
  "ref.test",
  "ref.cast",
  "ref.as_non_null",
  "ref.is_null",
  "ref.eq",
  "struct.get",
  "array.get",
  "array.len",
]);
function ownDataProbe(fast, getter) {
  if (fast.blockType.kind !== "empty") return;
  const pos = fast.body.findIndex((op) => op.op === "block");
  const hit = fast.body[pos];
  if (hit?.op !== "block" || hit.blockType.kind !== "empty" || hit.body.at(-1)?.op !== "return") return;
  const prefix = fast.body.slice(0, pos);
  const successfulRead = hit.body.slice(0, -1);
  const scratches = /* @__PURE__ */ new Map();
  for (const op of [...prefix, ...successfulRead]) {
    if (isLocalAccess(op)) {
      if (op.op === "local.get" && (op.index === 0 || op.index === 1)) continue;
      const slot = getter.locals[op.index - 3];
      if (!slot) return;
      scratches.set(op.index, slot);
    } else if (!(op.op === "br_if" && op.depth === 0) && !pureProbeOps.has(op.op)) return;
  }
  return { prefix, successfulRead, scratches };
}
function normalizedOwnRead(fast, getter) {
  const probe2 = ownDataProbe(fast, getter);
  if (!probe2) return [];
  return [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [...probe2.prefix, ...probe2.successfulRead, { op: "return" }],
    },
  ];
}
function inlineOwnDataReads(fn, parameterCount, helper, probe2, rewriteChildren2, nextSite, selected2, counter) {
  const locals = [];
  const scratchLocal = /* @__PURE__ */ new Map();
  let inlined = false;
  const cache2 = /* @__PURE__ */ new WeakMap();
  const rewrite = (ops) => {
    const cached = cache2.get(ops);
    if (cached) return cached;
    const out = [];
    cache2.set(ops, out);
    for (let i = 0; i < ops.length; i++) {
      const receiver = ops[i],
        key2 = ops[i + 1],
        diag = ops[i + 2],
        call2 = ops[i + 3];
      if (
        receiver.op !== "local.get" ||
        key2?.op !== "global.get" ||
        diag?.op !== "i32.const" ||
        call2?.op !== "call" ||
        call2.funcIdx !== helper
      ) {
        out.push(rewriteChildren2(receiver, rewrite));
        continue;
      }
      const site = nextSite();
      if (selected2 && !selected2.has(site)) {
        out.push(receiver, key2, diag, call2);
        i += 3;
        continue;
      }
      if (!inlined) {
        inlined = true;
        for (const [index, slot] of probe2.scratches) {
          scratchLocal.set(index, parameterCount + fn.locals.length + locals.length);
          locals.push({ ...slot, name: "ownData_" + slot.name });
        }
      }
      const remap2 = (op) => {
        if (!isLocalAccess(op)) return op;
        if (op.index === 0) return receiver;
        if (op.index === 1) return key2;
        return { ...op, index: scratchLocal.get(op.index) };
      };
      out.push(...counter(2 * site), {
        op: "block",
        blockType: { kind: "val", type: { kind: "anyref" } },
        body: [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              ...probe2.prefix.map(remap2),
              {
                op: "block",
                blockType: { kind: "empty" },
                body: [...probe2.successfulRead.map(remap2), ...counter(2 * site + 1), { op: "br", depth: 2 }],
              },
            ],
          },
          receiver,
          key2,
          diag,
          call2,
        ],
      });
      i += 3;
    }
    return out;
  };
  const body = rewrite(fn.body);
  return inlined ? { ...fn, locals: [...fn.locals, ...locals], body } : fn;
}
function profileOwnDataReads(fused, training, reads2) {
  const digest = training.fingerprint(fused);
  const request = training.request;
  const selected2 = request.mode === "use" ? hotOwnDataSites(request.profile, digest) : void 0;
  const entries = indexPhysicalTypes(fused.types).entries;
  const counterArray = entries.length;
  const counterGlobal = fused.globals.length + fused.imports.filter((i) => i.desc.kind === "global").length;
  const n2 = (value) => ({ op: "i32.const", value });
  const address = () => ({ op: "global.get", index: counterGlobal });
  const tick = (slot) =>
    selected2
      ? []
      : [
          address(),
          n2(slot),
          address(),
          n2(slot),
          { op: "array.get", typeIdx: counterArray },
          { op: "f64.const", value: 1 },
          { op: "f64.add" },
          { op: "array.set", typeIdx: counterArray },
        ];
  let count = 0;
  const nextSite = () => count++;
  const probe2 = reads2 && ownDataProbe(reads2.fast, reads2.getter);
  const functions = fused.functions.map((fn, index) => {
    const type = entries[fn.typeIdx]?.definition;
    return reads2 && probe2 && reads2.owners.has(index) && type?.kind === "func"
      ? inlineOwnDataReads(
          fn,
          type.params.length,
          reads2.helper,
          probe2,
          reads2.rewriteChildren,
          nextSite,
          selected2,
          tick,
        )
      : fn;
  });
  if (request.mode === "use") {
    if (request.profile.sites.length !== count) throw new Error("WasmGC property-read site count mismatch");
    return { ...fused, functions };
  }
  if (fused.exports.some((e) => e.name === counterExport || e.name.startsWith(siteCountPrefix)))
    throw new Error("WasmGC property-read training export collision");
  const reader2 = functions.length;
  functions.push({
    name: counterExport,
    typeIdx: counterArray + 1,
    locals: [],
    body: [address(), { op: "local.get", index: 0 }, { op: "array.get", typeIdx: counterArray }],
    exported: true,
  });
  return {
    ...fused,
    functions,
    types: [
      ...fused.types,
      { kind: "array", name: "PropertyReadCounts", element: { kind: "f64" }, mutable: true },
      { kind: "func", params: [{ kind: "i32" }], results: [{ kind: "f64" }] },
    ],
    globals: [
      ...fused.globals,
      {
        name: "propertyReadCounts",
        type: { kind: "ref", typeIdx: counterArray },
        mutable: false,
        init: [n2(2 * count), { op: "array.new_default", typeIdx: counterArray }],
      },
      { name: "propertyReadSiteCount", type: { kind: "i32" }, mutable: false, init: [n2(count)] },
    ],
    exports: [
      ...fused.exports,
      { name: counterExport, desc: { kind: "func", index: reader2 } },
      { name: siteCountPrefix + digest, desc: { kind: "global", index: counterGlobal + 1 } },
    ],
  };
}

// src/runtime/contracts/builtin-brands.ts
var BUILTIN_BRAND_BASE = -1073741824;
var BUILTIN_BRAND_TABLE = {
  // ── RegExp / Array / TypedArray family ───────────────────────────────────
  RegExp: BUILTIN_BRAND_BASE + 1,
  Array: BUILTIN_BRAND_BASE + 2,
  "%TypedArray%": BUILTIN_BRAND_BASE + 3,
  Int8Array: BUILTIN_BRAND_BASE + 4,
  Uint8Array: BUILTIN_BRAND_BASE + 5,
  Uint8ClampedArray: BUILTIN_BRAND_BASE + 6,
  Int16Array: BUILTIN_BRAND_BASE + 7,
  Uint16Array: BUILTIN_BRAND_BASE + 8,
  Int32Array: BUILTIN_BRAND_BASE + 9,
  Uint32Array: BUILTIN_BRAND_BASE + 10,
  Float32Array: BUILTIN_BRAND_BASE + 11,
  Float64Array: BUILTIN_BRAND_BASE + 12,
  BigInt64Array: BUILTIN_BRAND_BASE + 13,
  BigUint64Array: BUILTIN_BRAND_BASE + 14,
  ArrayBuffer: BUILTIN_BRAND_BASE + 15,
  SharedArrayBuffer: BUILTIN_BRAND_BASE + 16,
  DataView: BUILTIN_BRAND_BASE + 17,
  // ── Core object model ────────────────────────────────────────────────────
  Object: BUILTIN_BRAND_BASE + 18,
  Function: BUILTIN_BRAND_BASE + 19,
  // ── Primitive wrappers ───────────────────────────────────────────────────
  String: BUILTIN_BRAND_BASE + 20,
  Number: BUILTIN_BRAND_BASE + 21,
  Boolean: BUILTIN_BRAND_BASE + 22,
  BigInt: BUILTIN_BRAND_BASE + 23,
  Symbol: BUILTIN_BRAND_BASE + 24,
  // ── Collections / misc builtins (reserved for later slices) ──────────────
  Map: BUILTIN_BRAND_BASE + 25,
  Set: BUILTIN_BRAND_BASE + 26,
  WeakMap: BUILTIN_BRAND_BASE + 27,
  WeakSet: BUILTIN_BRAND_BASE + 28,
  WeakRef: BUILTIN_BRAND_BASE + 29,
  Promise: BUILTIN_BRAND_BASE + 30,
  Date: BUILTIN_BRAND_BASE + 31,
  Iterator: BUILTIN_BRAND_BASE + 32,
  // ── Error family (reserved) ──────────────────────────────────────────────
  Error: BUILTIN_BRAND_BASE + 33,
  TypeError: BUILTIN_BRAND_BASE + 34,
  RangeError: BUILTIN_BRAND_BASE + 35,
  SyntaxError: BUILTIN_BRAND_BASE + 36,
  URIError: BUILTIN_BRAND_BASE + 37,
  EvalError: BUILTIN_BRAND_BASE + 38,
  ReferenceError: BUILTIN_BRAND_BASE + 39,
  // ── Resource-management / weak builtins ──────────────────────────────────
  FinalizationRegistry: BUILTIN_BRAND_BASE + 40,
  // (#2861) TC39 Explicit Resource Management stacks — `<Stack>.prototype`
  // value reads (use/adopt/defer/move/dispose[Async]/disposed getter). The
  // resource list lives on the INSTANCE, never the proto, so the proto value
  // object is pure (member CSV only).
  DisposableStack: BUILTIN_BRAND_BASE + 41,
  AsyncDisposableStack: BUILTIN_BRAND_BASE + 42,
  // (#2861) SuppressedError (ES2026 error aggregation) — an Error subclass, so
  // its `.prototype` value read reuses the shared NativeError glue shape
  // (`toString` member; constructor/name/message data props via the meta-fold).
  SuppressedError: BUILTIN_BRAND_BASE + 43,
  // ── #3236 S1: %GeneratorPrototype% (sync generator instance proto) ─────────
  // Not a global-constructor `.prototype` like the others — it is the intrinsic
  // %GeneratorPrototype% reached via `genFn.prototype` / `getPrototypeOf(genFn)
  // .prototype`. Reusing the native-proto glue gives its `next`/`return`/`throw`
  // members descriptor-carrying (§17 {w:T,e:F,c:T}) brand-checked callable
  // closure values for free (host-free). Invoking a member on a non-Generator
  // `this` degrades to the shared catchable TypeError (GeneratorValidate,
  // §27.5.1.2) — every GeneratorPrototype value-call test passes a non-generator
  // `this` and expects exactly that.
  GeneratorPrototype: BUILTIN_BRAND_BASE + 44,
  // AggregateError is a distinct NativeError constructor/prototype pair. Deno
  // snapshots it through a computed global lookup, so aliasing Error's brand
  // would collapse observable prototype identity.
  AggregateError: BUILTIN_BRAND_BASE + 45,
  // ── #5267 R3-2: the keyed-collection iterator prototypes ─────────────────
  // Like %GeneratorPrototype% above, these are intrinsics reached only through
  // `Object.getPrototypeOf(map.keys())`, not through a global constructor's
  // `.prototype`. They carry one own member, `next`, whose descriptor and
  // `name`/`length` metadata the `*IteratorPrototype/next/*` rows inspect.
  MapIterator: BUILTIN_BRAND_BASE + 46,
  SetIterator: BUILTIN_BRAND_BASE + 47,
  // (#6484 S1) %ArrayIteratorPrototype% — the same shape as the two above,
  // reached through `Object.getPrototypeOf([][Symbol.iterator]())`. Its one own
  // member is `next` (§23.1.5.2), whose descriptor and `name`/`length` the
  // `ArrayIteratorPrototype/next/*` rows inspect. A TypedArray iterator shares
  // it (§23.2.3.30 CreateArrayIterator), so there is no separate brand.
  ArrayIterator: BUILTIN_BRAND_BASE + 48,
  // Next free slot: BUILTIN_BRAND_BASE + 49 (append only).
};
function builtinBrandOffsetOf(name) {
  const brand = BUILTIN_BRAND_TABLE[name];
  return brand === void 0 ? void 0 : brand - BUILTIN_BRAND_BASE;
}

// src/runtime/wasmgc/values/prototype-receiver-bodies.ts
var I31_HEAP_TYPE = -20;
var EQ_HEAP_TYPE = -19;
var OBJ_OFF = builtinBrandOffsetOf("Object");
var ARR_OFF = builtinBrandOffsetOf("Array");
var FUN_OFF = builtinBrandOffsetOf("Function");
var REGEXP_OFF = builtinBrandOffsetOf("RegExp");
var DATE_OFF = builtinBrandOffsetOf("Date");
var ERROR_OFF = builtinBrandOffsetOf("Error");
var PROMISE_OFF = builtinBrandOffsetOf("Promise");
var STRING_OFF = builtinBrandOffsetOf("String");
var NUMBER_OFF = builtinBrandOffsetOf("Number");
var BOOLEAN_OFF = builtinBrandOffsetOf("Boolean");
var SYMBOL_OFF = builtinBrandOffsetOf("Symbol");
var SET_OFF = builtinBrandOffsetOf("Set");
var MAP_OFF = builtinBrandOffsetOf("Map");
var WEAKMAP_OFF = builtinBrandOffsetOf("WeakMap");
var WEAKSET_OFF = builtinBrandOffsetOf("WeakSet");

// src/backend/wasmgc/program/number-projection.ts
var slotsByTypes = /* @__PURE__ */ new WeakMap();
var get = (index) => ({ op: "local.get", index });
var bit3 = (value) => ({ op: "i32.const", value });
function projectionBody(box) {
  return [
    get(0),
    { op: "ref.test", typeIdx: I31_HEAP_TYPE },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        bit3(1),
        get(0),
        { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
        { op: "i31.get_s" },
        { op: "f64.convert_i32_s" },
        { op: "return" },
      ],
    },
    get(0),
    { op: "ref.test", typeIdx: box },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        bit3(1),
        get(0),
        { op: "ref.cast", typeIdx: box },
        { op: "struct.get", typeIdx: box, fieldIdx: 0 },
        { op: "return" },
      ],
    },
    bit3(0),
    { op: "f64.const", value: 0 },
  ];
}
function numericProjection(original, closed) {
  const slots2 = slotsByTypes.get(original.types);
  if (!slots2 || closed.imports.length) return;
  const entries = indexPhysicalTypes(closed.types).entries;
  const signature = (index) => {
    const fn = closed.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : void 0;
  };
  const unary = (index, result) => {
    const type = signature(index);
    return (
      type?.params.length === 1 &&
      type.params[0]?.kind === "anyref" &&
      type.results.length === 1 &&
      type.results[0]?.kind === result
    );
  };
  const box = entries[slots2.boxedNumber]?.definition;
  const primitive = /* @__PURE__ */ new Set([slots2.isNumber, ...slots2.primitiveTests]);
  if (
    box?.kind !== "struct" ||
    box.fields.length !== 1 ||
    box.fields[0]?.type.kind !== "f64" ||
    box.fields[0].mutable ||
    !unary(slots2.unboxNumber, "f64") ||
    ![...primitive].every((index) => unary(index, "i32"))
  )
    return;
  const call2 = directCallMatcher(closed);
  const boxer = slots2.boxNumber === void 0 ? void 0 : signature(slots2.boxNumber);
  const canBox =
    boxer?.params.length === 1 &&
    boxer.params[0]?.kind === "f64" &&
    boxer.results.length === 1 &&
    boxer.results[0]?.kind === "anyref";
  const target2 = closed.functions.length;
  let needed = false;
  return {
    signature,
    isBox: (op) => canBox && slots2.boxNumber !== void 0 && call2(op, slots2.boxNumber),
    isNumber: (op) => call2(op, slots2.isNumber),
    isUnbox: (op) => call2(op, slots2.unboxNumber),
    isPrimitiveTest: (op) =>
      op.op === "ref.is_null" || (op.op === "call" && primitive.has(physicalFunctionIndex(closed, op.funcIdx))),
    test: () => ({ op: "call", funcIdx: slots2.isNumber }),
    project: () => {
      needed = true;
      return { op: "call", funcIdx: target2 };
    },
    finish(functions) {
      if (!needed) return { ...closed, functions };
      const type = {
        kind: "func",
        params: [{ kind: "anyref" }],
        results: [{ kind: "i32" }, { kind: "f64" }],
      };
      functions.push({
        name: "__project_number",
        typeIdx: entries.length,
        exported: false,
        locals: [],
        body: projectionBody(slots2.boxedNumber),
      });
      return { ...closed, functions, types: [...closed.types, type] };
    },
  };
}

// src/backend/wasmgc/program/number-regions.ts
var get2 = (index) => ({ op: "local.get", index });
function conversion(ops, start, local5, native) {
  let k = start,
    count = 0,
    number = false;
  for (;;) {
    const arg = ops[k],
      test3 = ops[k + 1];
    if (arg?.op !== "local.get" || arg.index !== local5 || !test3 || !native.isPrimitiveTest(test3)) break;
    if (count && ops[k + 2]?.op !== "i32.or") break;
    number ||= native.isNumber(test3);
    k += count ? 3 : 2;
    count++;
  }
  const op = ops[k];
  if (
    !number ||
    count < 2 ||
    op?.op !== "if" ||
    op.blockType.kind !== "val" ||
    op.blockType.type.kind !== "f64" ||
    op.then.length !== 2 ||
    op.then[0]?.op !== "local.get" ||
    op.then[0].index !== local5 ||
    !native.isUnbox(op.then[1]) ||
    !op.else?.every((t) => t.op === "local.get" || t.op === "local.set" || t.op === "call")
  )
    return;
  return { op, end: k };
}
function localEffects(body, native) {
  const writes = /* @__PURE__ */ new WeakMap();
  const shared = /* @__PURE__ */ new WeakSet();
  const tested = /* @__PURE__ */ new Set();
  let boxesLiteral = false;
  function visit(ops) {
    const prior = writes.get(ops);
    if (prior) {
      shared.add(ops);
      return prior;
    }
    const targets = /* @__PURE__ */ new Set();
    writes.set(ops, targets);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op.op === "local.get" && native.isNumber(ops[i + 1])) tested.add(op.index);
      if (op.op === "f64.const" && native.isBox(ops[i + 1])) boxesLiteral = true;
      if (op.op === "local.set" || op.op === "local.tee") targets.add(op.index);
      walkChildren(op, (child) => {
        for (const index of visit(child)) targets.add(index);
      });
    }
    return targets;
  }
  visit(body);
  return {
    tested,
    boxesLiteral,
    shared,
    invalidate(op, facts) {
      if (op.op === "local.set" || op.op === "local.tee") facts.delete(op.index);
      walkChildren(op, (child) => {
        for (const index of writes.get(child)) facts.delete(index);
      });
    },
  };
}
function specialize(fn, paramCount, native) {
  const { tested, boxesLiteral, shared, invalidate } = localEffects(fn.body, native);
  if (!tested.size && !boxesLiteral) return fn;
  const locals = fn.locals.slice();
  function add(kind) {
    const index = paramCount + locals.length;
    locals.push({ name: "numberRegion" + index, type: { kind } });
    return index;
  }
  const cache2 = /* @__PURE__ */ new WeakMap();
  function rewrite(ops, incoming) {
    const old = cache2.get(ops);
    if (old) return old;
    const facts = shared.has(ops) ? /* @__PURE__ */ new Map() : new Map(incoming);
    const out = [];
    const producers = /* @__PURE__ */ new Map();
    function test3(index) {
      const known = facts.get(index);
      if (known) {
        out.push(known.proven ? { op: "i32.const", value: 1 } : get2((known.demand.flag ??= add("i32"))));
        return known;
      }
      const fact = { demand: {}, proven: false };
      facts.set(index, fact);
      out.push(get2(index));
      producers.set(out.length, fact.demand);
      out.push(native.test());
      return fact;
    }
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (
        op.op === "f64.const" &&
        native.isBox(ops[i + 1]) &&
        Number.isInteger(op.value) &&
        !Object.is(op.value, -0) &&
        op.value >= -1073741824 &&
        op.value < 1073741824
      ) {
        out.push({ op: "i32.const", value: op.value }, { op: "ref.i31" });
        i++;
        continue;
      }
      if (op.op === "local.get" && tested.has(op.index)) {
        const index = op.index;
        const known = facts.get(index);
        if (known?.proven && native.isUnbox(ops[i + 1])) {
          out.push(get2((known.demand.payload ??= add("f64"))));
          i++;
          continue;
        }
        const convert = conversion(ops, i, index, native);
        if (convert) {
          const { demand } = test3(index);
          out.push({
            op: "if",
            blockType: convert.op.blockType,
            then: [get2((demand.payload ??= add("f64")))],
            else: ops.slice(i, convert.end + 1),
          });
          invalidate(convert.op, facts);
          i = convert.end;
          continue;
        }
        if (native.isNumber(ops[i + 1])) {
          const fact = test3(index);
          const branch = ops[i + 2];
          if (branch?.op === "if") {
            const yes = new Map(facts);
            yes.set(index, { demand: fact.demand, proven: true });
            out.push({
              ...branch,
              then: rewrite(branch.then, yes),
              ...(branch.else && { else: rewrite(branch.else, facts) }),
            });
            invalidate(branch, facts);
            i += 2;
          } else i++;
          continue;
        }
      }
      if (op.op === "loop" || op.op === "try" || op.op === "try_table") invalidate(op, facts);
      out.push(rewriteChildren(op, (child) => rewrite(child, facts)));
      invalidate(op, facts);
    }
    const result = [];
    for (let i = 0; i < out.length; i++) {
      const demand = producers.get(i);
      if (demand?.payload !== void 0) result.push(native.project(), { op: "local.set", index: demand.payload });
      else result.push(out[i]);
      if (demand?.flag !== void 0) result.push({ op: "local.tee", index: demand.flag });
    }
    cache2.set(ops, result);
    return result;
  }
  const body = rewrite(fn.body, /* @__PURE__ */ new Map());
  return { ...fn, body, locals };
}
function specializeNumberRegions(original, closed) {
  const native = numericProjection(original, closed);
  if (!native) return closed;
  return native.finish(
    closed.functions.map((fn, index) => {
      const type = native.signature(index);
      return type ? specialize(fn, type.params.length, native) : fn;
    }),
  );
}

// src/shared/contracts/dynamic-operator-helpers.ts
var IR_DYN_LT_FN = "__ir_dyn_lt";
var IR_DYN_LE_FN = "__ir_dyn_le";
var IR_DYN_GT_FN = "__ir_dyn_gt";
var IR_DYN_GE_FN = "__ir_dyn_ge";
var RELATIONAL_OPERATORS = Object.freeze({
  "<": Object.freeze({ helper: IR_DYN_LT_FN, number: "f64.lt", sign: "i32.lt_s" }),
  "<=": Object.freeze({ helper: IR_DYN_LE_FN, number: "f64.le", sign: "i32.le_s" }),
  ">": Object.freeze({ helper: IR_DYN_GT_FN, number: "f64.gt", sign: "i32.gt_s" }),
  ">=": Object.freeze({ helper: IR_DYN_GE_FN, number: "f64.ge", sign: "i32.ge_s" }),
});
var SIGNED_COMPARISONS = new Map([
  ...Object.values(RELATIONAL_OPERATORS).map(({ number, sign }) => [number, sign]),
  ["f64.eq", "i32.eq"],
  ["f64.ne", "i32.ne"],
]);
var signedNumberComparison = (op) => SIGNED_COMPARISONS.get(op);

// src/backend/wasmgc/program/receiver-paths.ts
function receiverPaths(body, isRead) {
  const writes = /* @__PURE__ */ new Map();
  const visited = /* @__PURE__ */ new WeakSet();
  const exposedReads = /* @__PURE__ */ new Set();
  let containsGet = false;
  const scan = (ops) => {
    if (visited.has(ops)) return;
    visited.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.get") {
        const previous = ops[i - 1];
        if (previous?.op !== "local.set" || previous.index !== op.index) exposedReads.add(op.index);
      }
      if (op.op === "call" && isRead(op)) containsGet = true;
      if (op.op === "local.set" || op.op === "local.tee") {
        const defs = writes.get(op.index) ?? [];
        defs.push([ops, i - 1]);
        writes.set(op.index, defs);
      }
      walkChildren(op, scan);
    }
  };
  scan(body);
  if (!containsGet) return;
  const answers = [];
  const fromProperty = (ops, at, depth2 = 0) => {
    if (depth2 > 10) return false;
    const op = ops[at];
    if (!op) return false;
    if (op.op === "call") return isRead(op);
    if (op.op === "local.tee") return fromProperty(ops, at - 1, depth2 + 1);
    if (op.op === "local.get") {
      const level = (answers[depth2] ??= /* @__PURE__ */ new Map());
      const known = level.get(op.index);
      if (known !== void 0) return known;
      const sites = writes.get(op.index);
      const result = !!sites?.length && sites.every(([body2, i]) => fromProperty(body2, i, depth2 + 1));
      level.set(op.index, result);
      return result;
    }
    if (op.op === "block") return fromProperty(op.body, op.body.length - 1, depth2 + 1);
    if (op.op !== "if" || !op.else) return false;
    const input = ops[at - 2];
    const hit = op.else[0];
    if (
      ops[at - 1]?.op === "ref.is_null" &&
      input?.op === "local.get" &&
      op.else.length === 1 &&
      hit?.op === "local.get" &&
      input.index === hit.index
    )
      return fromProperty(op.else, 0, depth2 + 1);
    return (
      fromProperty(op.then, op.then.length - 1, depth2 + 1) && fromProperty(op.else, op.else.length - 1, depth2 + 1)
    );
  };
  return { fromProperty, exposedReads };
}
function readIdentityComparison(typeIdx, rule) {
  const get6 = (index) => ({ op: "local.get", index });
  const identity = [
    get6(0),
    { op: "ref.test", typeIdx: EQ_HEAP_TYPE },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        get6(0),
        { op: "ref.cast", typeIdx: EQ_HEAP_TYPE },
        get6(1),
        { op: "ref.cast", typeIdx: EQ_HEAP_TYPE },
        { op: "ref.eq" },
      ],
      else: [{ op: "i32.const", value: 0 }],
    },
  ];
  const fn = { name: "__same_read_builtin", typeIdx, exported: false, locals: [], body: identity };
  if (rule.kind === "proven") return fn;
  return {
    ...fn,
    name: "__same_read_object",
    body: [
      get6(1),
      { op: "ref.test", typeIdx: rule.object },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: identity,
        else: [get6(0), get6(1), { op: "call", funcIdx: rule.strictEq }],
      },
    ],
  };
}

// src/backend/wasmgc/program/fused-property-numbers.ts
function signedComparison(bound, compare) {
  if (bound?.op !== "f64.const" || !Object.is(bound.value, bound.value | 0) || !compare) return;
  const op = signedNumberComparison(compare.op);
  return op && [{ ...bound, op: "i32.const" }, { op }];
}
function fusePropertyConsumers(mod, slots2, getters, object2, children) {
  const tests = /* @__PURE__ */ new Set([slots2.isNumber, ...slots2.primitiveTests]);
  const index = (op) => physicalFunctionIndex(mod, op.funcIdx);
  const identity = slots2.methodIdentity;
  const extra = [];
  let builtin, field7;
  const append = (helper) => {
    const target2 = mod.functions.length + extra.length;
    extra.push(helper);
    return target2;
  };
  const entries = indexPhysicalTypes(mod.types).entries;
  const numberType = (target2) => {
    const fn = mod.functions[target2];
    const type = fn && entries[fn.typeIdx]?.definition;
    return (
      type?.kind === "func" &&
      type.params.length === 1 &&
      type.params[0]?.kind === "anyref" &&
      type.results.length === 1 &&
      type.results[0]?.kind === "f64"
    );
  };
  const shared = /* @__PURE__ */ new Map();
  const continuation = (input, tests2, predicates, op, exposed) => {
    const tail = op.else;
    const [arg, slow, set3, get6] = tail;
    if (arg?.op !== "local.get" || arg.index !== input.index || slow?.op !== "call") return;
    if (
      tail.length !== 2 &&
      !(
        tail.length === 4 &&
        set3?.op === "local.set" &&
        get6?.op === "local.get" &&
        set3.index === get6.index &&
        !exposed.has(set3.index)
      )
    )
      return;
    const convert = index(slow);
    if (!numberType(slots2.unboxNumber) || !numberType(convert)) return;
    const key2 = [convert, ...predicates].join(",");
    const known = shared.get(key2);
    if (!known) {
      const first = [...tests2, op];
      shared.set(key2, { first });
      return first;
    }
    if (known.target === void 0) {
      const arg0 = { op: "local.get", index: 0 };
      known.target = append({
        name: extra.some((fn) => fn.name === "__convert_read_number")
          ? `__convert_read_number_${extra.length}`
          : "__convert_read_number",
        typeIdx: mod.functions[slots2.unboxNumber].typeIdx,
        exported: false,
        locals: [],
        body: [
          ...tests2.map((test3) => (test3.op === "local.get" ? arg0 : test3)),
          { ...op, then: [arg0, op.then[1]], else: [arg0, slow] },
        ],
      });
      const firstInput = known.first[0];
      known.first.splice(0, known.first.length, firstInput, { op: "call", funcIdx: known.target });
    }
    return [input, { op: "call", funcIdx: known.target }];
  };
  const projected = {
    ...mod,
    functions: mod.functions.map((fn) => {
      const paths = receiverPaths(fn.body, (op) => getters.includes(index(op)));
      if (!paths) return fn;
      const { fromProperty, exposedReads } = paths;
      const cache2 = /* @__PURE__ */ new WeakMap();
      const rewrite = (ops) => {
        const hit = cache2.get(ops);
        if (hit) return hit;
        const out = [];
        cache2.set(ops, out);
        for (let i = 0; i < ops.length; i++) {
          const op = ops[i];
          const right = ops[i - 1];
          if (identity && op.op === "call" && index(op) === identity.strictEq) {
            const type = mod.functions[identity.strictEq].typeIdx;
            if (right?.op === "call" && identity.getters.has(index(right)) && fromProperty(ops, i - 2)) {
              builtin ??= append(readIdentityComparison(type, { kind: "proven" }));
              out.push({ ...op, funcIdx: builtin });
              continue;
            }
            const sig = entries[fn.typeIdx]?.definition;
            const parameter =
              right?.op === "local.get" && sig?.kind === "func" && sig.params[right.index]?.kind === "anyref";
            if (object2 !== void 0 && (fromProperty(ops, i - 1) || (parameter && fromProperty(ops, i - 2)))) {
              field7 ??= append(
                readIdentityComparison(type, { kind: "guarded", object: object2, strictEq: identity.strictEq }),
              );
              out.push({ ...op, funcIdx: field7 });
              continue;
            }
          }
          const use = op.op === "if" ? op.then[0] : void 0;
          const unbox = op.op === "if" ? op.then[1] : void 0;
          if (
            op.op === "if" &&
            op.blockType.kind === "val" &&
            op.blockType.type.kind === "f64" &&
            op.then.length === 2 &&
            use?.op === "local.get" &&
            unbox?.op === "call" &&
            index(unbox) === slots2.unboxNumber &&
            op.else
          ) {
            let cursor2 = i - 1;
            const predicates = [];
            const predicate = () => {
              const test3 = ops[cursor2--];
              const value = ops[cursor2--];
              if (value?.op !== "local.get" || value.index !== use.index) return false;
              if (test3?.op === "ref.is_null") {
                predicates.push("null");
                return true;
              }
              if (test3?.op !== "call") return false;
              const target2 = index(test3);
              predicates.push(target2);
              return tests.has(target2);
            };
            let matched = true;
            while (ops[cursor2]?.op === "i32.or") {
              cursor2--;
              if (!predicate()) {
                matched = false;
                break;
              }
            }
            if (matched && predicate() && predicates.includes(slots2.isNumber) && fromProperty(op.then, 0)) {
              const first = cursor2 + 1;
              const old = out.splice(out.length - (i - first));
              const input = { op: "local.get", index: use.index };
              const comparison = signedComparison(ops[i + 1], ops[i + 2]);
              out.push(
                input,
                { op: "ref.test", typeIdx: I31_HEAP_TYPE },
                {
                  op: "if",
                  blockType: comparison ? { kind: "val", type: { kind: "i32" } } : op.blockType,
                  then: [
                    input,
                    { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
                    { op: "i31.get_s" },
                    ...(comparison ?? [{ op: "f64.convert_i32_s" }]),
                  ],
                  else: [
                    input,
                    { op: "ref.test", typeIdx: slots2.boxedNumber },
                    {
                      op: "if",
                      blockType: op.blockType,
                      then: [
                        input,
                        { op: "ref.cast", typeIdx: slots2.boxedNumber },
                        { op: "struct.get", typeIdx: slots2.boxedNumber, fieldIdx: 0 },
                      ],
                      else: continuation(input, old, predicates, op, exposedReads) ?? [...old, children(op, rewrite)],
                    },
                    // Keep the original f64 comparison after either slow conversion at the same branch depth.
                    ...(comparison ? [ops[i + 1], ops[i + 2]] : []),
                  ],
                },
              );
              if (comparison) i += 2;
              continue;
            }
          }
          out.push(children(op, rewrite));
        }
        return out;
      };
      return { ...fn, body: rewrite(fn.body) };
    }),
  };
  projected.functions.push(...extra);
  return projected;
}

// src/runtime/wasmgc/values/emit-idioms.ts
function whileLoopInstrs(body) {
  return [blockLoop([...body, { op: "br", depth: 0 }])];
}
var localGet = (index) => ({ op: "local.get", index });
var localSet = (index) => ({ op: "local.set", index });
var localTee = (index) => ({ op: "local.tee", index });
var i32Const = (value) => ({ op: "i32.const", value });
function ifEmpty(then, otherwise = []) {
  return { op: "if", blockType: { kind: "empty" }, then, else: otherwise };
}
function blockLoop(body) {
  return { op: "block", blockType: { kind: "empty" }, body: [{ op: "loop", blockType: { kind: "empty" }, body }] };
}
function localSlotTable(base, table2) {
  const keys = Object.keys(table2);
  const at = {};
  keys.forEach((key2, offset) => {
    at[key2] = base + offset;
  });
  return { at, locals: keys.map((key2) => table2[key2]) };
}

// src/backend/wasmgc/program/receiver-arguments.ts
var local = (o, i) => o?.op === "local.get" && o.index === i;
var layoutType = (type, d) => type?.kind === "ref_null" && type.typeIdx === d.propMap;
function receiverView(fn, sig, d, target2) {
  const [arg, receiver, owner, base, test3, branch, save] = fn.body;
  const n2 = sig.params.length;
  if (
    arg?.op !== "local.get" ||
    sig.params[arg.index]?.kind !== "anyref" ||
    target2(receiver) !== d.receiver ||
    owner?.op !== "local.set" ||
    fn.locals[owner.index - n2]?.type.kind !== "anyref" ||
    !local(base, owner.index) ||
    test3?.op !== "ref.test" ||
    test3.typeIdx !== d.receiverType ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "val" ||
    !layoutType(branch.blockType.type, d) ||
    save?.op !== "local.set" ||
    !layoutType(fn.locals[save.index - n2]?.type, d)
  )
    return;
  const [a, c, f] = branch.then,
    miss10 = branch.else?.[0];
  if (
    branch.then.length !== 3 ||
    !local(a, owner.index) ||
    c?.op !== "ref.cast" ||
    c.typeIdx !== d.receiverType ||
    f?.op !== "struct.get" ||
    f.typeIdx !== d.receiverType ||
    f.fieldIdx !== d.field ||
    branch.else?.length !== 1 ||
    miss10?.op !== "global.get" ||
    miss10.index !== d.misses
  )
    return;
  const rest = fn.body.slice(7);
  let unsafe = false,
    used = false;
  walkInstructionDag(rest, (op) => {
    if (op.op === "return_call" || op.op === "return_call_ref") unsafe = true;
    if (!isLocalAccess(op)) return;
    if (op.op !== "local.get" && (op.index === owner.index || op.index === save.index || op.index === arg.index))
      unsafe = true;
    used ||= op.index === save.index;
  });
  if (unsafe || !used) return;
  return { fn, sig, owner: owner.index, argument: arg.index, layout: save.index, rest };
}
function guardedBridge(block, types) {
  const [arg, test3, eqz9, miss10, again, cast3, read, tag, ne, wrong] = block.body;
  if (
    block.blockType.kind !== "empty" ||
    !local(arg, 1) ||
    test3?.op !== "ref.test" ||
    eqz9?.op !== "i32.eqz" ||
    miss10?.op !== "br_if" ||
    miss10.depth !== 0 ||
    !local(again, 1) ||
    cast3?.op !== "ref.cast" ||
    cast3.typeIdx !== test3.typeIdx ||
    read?.op !== "struct.get" ||
    read.typeIdx !== test3.typeIdx ||
    tag?.op !== "i32.const" ||
    ne?.op !== "i32.ne" ||
    wrong?.op !== "br_if" ||
    wrong.depth !== 0
  )
    return false;
  const def = types[test3.typeIdx]?.definition;
  const carrier = def?.kind === "sub" ? def.type : def;
  const field7 = carrier?.kind === "struct" ? carrier.fields[read.fieldIdx] : void 0;
  return field7?.mutable === false && field7.type.kind === "i32";
}
function operand(ops, at, remaining, signature, target2) {
  for (let i = at - 1; i >= 0 && i >= at - 96; i--) {
    const op = ops[i];
    if (remaining === 1) return op.op === "local.get" ? op.index : void 0;
    switch (op.op) {
      case "local.get":
      case "global.get":
      case "i32.const":
      case "f64.const":
      case "i64.const":
      case "ref.null.eq":
      case "ref.null":
        remaining--;
        break;
      case "struct.get":
      case "local.tee":
      case "ref.cast":
      case "ref.test":
      case "ref.is_null":
      case "ref.as_non_null":
      case "i32.eqz":
      case "f64.convert_i32_s":
        break;
      case "array.get":
      case "i32.and":
      case "i32.ne":
      case "i32.eq":
      case "i32.add":
        remaining++;
        break;
      case "if":
        if (op.blockType.kind !== "val") return;
        break;
      case "block":
        if (op.blockType.kind !== "val") return;
        remaining--;
        break;
      case "call": {
        const id = target2(op);
        const sig = id === void 0 ? void 0 : signature(id);
        if (sig?.results.length !== 1) return;
        remaining += sig.params.length - 1;
        break;
      }
      default:
        return;
    }
  }
}
function rewriteBody(body, replace) {
  const result = [];
  const memo = new WeakMap([[body, result]]);
  const stack = [{ input: body, output: result, next: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.next === frame.input.length) {
      stack.pop();
      continue;
    }
    const at = frame.next++;
    const op = frame.input[at];
    if (replace(op, frame.input, at, frame.output)) continue;
    const depth2 = stack.length;
    frame.output.push(
      rewriteChildren(op, (input) => {
        const known = memo.get(input);
        if (known) return known;
        const output = [];
        memo.set(input, output);
        stack.splice(depth2, 0, { input, output, next: 0 });
        return output;
      }),
    );
  }
  return result;
}
function remap(ops, map) {
  return rewriteBody(ops, (op, _ops, _at, out) => {
    if (!isLocalAccess(op)) return false;
    out.push({ ...op, index: map(op.index) });
    return true;
  });
}
function findBridges(functions, types, views, signature, target2) {
  const bridges = /* @__PURE__ */ new Map();
  for (const [i, fn] of functions.entries()) {
    const block = fn.body[0],
      sig = signature(i);
    if (
      !fn.name.startsWith("__guarded_method_") ||
      fn.exported ||
      fn.locals.length ||
      block?.op !== "block" ||
      sig?.params[0]?.kind !== "anyref" ||
      !guardedBridge(block, types)
    )
      continue;
    let changed = false;
    walkInstructionDag(fn.body, (op) => {
      if (isLocalAccess(op) && op.index === 0 && op.op !== "local.get") changed = true;
    });
    if (changed) continue;
    for (const [call2, op] of block.body.entries()) {
      if (call2 < 10) continue;
      const entry = target2(op);
      if (entry === void 0) continue;
      const view = views.get(entry);
      if (!view || operand(block.body, call2, view.sig.params.length - view.argument, signature, target2) !== 0)
        continue;
      bridges.set(i, { entry, call: call2, block, sig });
      break;
    }
  }
  return bridges;
}
function passReceiverArguments(mod, d) {
  const functions = mod.functions;
  const normalizer = functions[d.receiver]?.body;
  if (mod.imports.length || normalizer?.length !== 1 || !local(normalizer[0], 0)) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const receiver = types[d.receiverType]?.definition;
  const slot = receiver?.kind === "struct" ? receiver.fields[d.field] : void 0;
  const misses = mod.globals[d.misses];
  if (
    slot?.mutable !== false ||
    !layoutType(slot.type, d) ||
    misses?.mutable !== false ||
    misses.type.kind !== "ref" ||
    misses.type.typeIdx !== d.propMap
  )
    return;
  const target2 = (o) => (o?.op === "call" ? physicalFunctionIndex(mod, o.funcIdx) : void 0);
  const signature = (i) => {
    const fn = functions[i];
    const t = fn && types[fn.typeIdx]?.definition;
    return t?.kind === "func" ? t : void 0;
  };
  const norm = signature(d.receiver);
  if (
    norm?.params.length !== 1 ||
    norm.params[0]?.kind !== "anyref" ||
    norm.results.length !== 1 ||
    norm.results[0]?.kind !== "anyref"
  )
    return;
  const views = /* @__PURE__ */ new Map();
  for (const [i, fn] of functions.entries()) {
    const sig = signature(i);
    if (!sig) continue;
    const v = receiverView(fn, sig, d, target2);
    if (v) views.set(i, v);
  }
  const bridges = findBridges(functions, types, views, signature, target2);
  if (!bridges.size) return;
  let next2 = types.length;
  const entries = /* @__PURE__ */ new Map(),
    wrappers = /* @__PURE__ */ new Map();
  const projected = /* @__PURE__ */ new Map();
  const extensions = /* @__PURE__ */ new Map();
  const extend = (sig) => {
    const prev = extensions.get(sig);
    if (prev !== void 0) return prev;
    extensions.set(sig, next2);
    mod.types.push({ kind: "func", params: [...sig.params, slot.type], results: sig.results });
    return next2++;
  };
  for (const [caller, v] of views) {
    let changed = false;
    const body = rewriteBody(v.rest, (op, ops, k, out) => {
      const id = target2(op),
        bridge = id === void 0 ? void 0 : bridges.get(id);
      if (id === void 0 || !bridge || operand(ops, k, bridge.sig.params.length, signature, target2) !== v.owner) {
        return false;
      }
      let wrapper = wrappers.get(id);
      if (wrapper === void 0) {
        let entry = entries.get(bridge.entry);
        if (entry === void 0) {
          entry = functions.push(views.get(bridge.entry).fn) - 1;
          entries.set(bridge.entry, entry);
        }
        const fn = functions[id],
          body2 = [...bridge.block.body];
        body2.splice(bridge.call, 1, localGet(bridge.sig.params.length), { op: "call", funcIdx: entry });
        wrapper =
          functions.push({
            ...fn,
            name: fn.name + "__views",
            typeIdx: extend(bridge.sig),
            body: [{ ...bridge.block, body: body2 }, ...fn.body.slice(1)],
          }) - 1;
        wrappers.set(id, wrapper);
      }
      out.push(localGet(v.layout), { op: "call", funcIdx: wrapper });
      changed = true;
      return true;
    });
    if (changed) projected.set(caller, body);
  }
  for (const [i, body] of projected) {
    if (entries.has(i)) continue;
    const v = views.get(i);
    functions[i] = { ...v.fn, body: [...v.fn.body.slice(0, 7), ...body] };
  }
  for (const [i, entry] of entries) {
    const v = views.get(i),
      n2 = v.sig.params.length;
    const extra = [v.owner, v.layout];
    functions[entry] = {
      ...v.fn,
      name: v.fn.name + "__views",
      exported: false,
      typeIdx: extend(v.sig),
      body: remap(projected.get(i) ?? v.rest, (l) =>
        l < n2 ? l : l === v.owner ? v.argument : l === v.layout ? n2 : l + 1,
      ),
    };
    functions[i] = {
      ...v.fn,
      locals: extra.map((l) => v.fn.locals[l - n2]),
      body: [
        ...remap(v.fn.body.slice(0, 7), (l) => (l < n2 ? l : n2 + extra.indexOf(l))),
        ...v.sig.params.map((_, j) => localGet(j)),
        localGet(n2 + 1),
        { op: "call", funcIdx: entry },
      ],
    };
  }
  const inlined = /* @__PURE__ */ new Map();
  for (const [id, wrapper] of wrappers) {
    const bridge = bridges.get(id);
    const entry = entries.get(bridge.entry);
    const view = views.get(bridge.entry);
    const replacement = inlinePredicate(functions[wrapper], bridge.sig, functions[entry], view.sig, entry, target2);
    if (!replacement) continue;
    functions[wrapper] = replacement;
    inlined.set(wrapper, entry);
  }
  return { entries, inlined };
}
function inlinePredicate(wrapper, caller, method, callee, entry, target2) {
  const block = wrapper.body[0];
  if (
    block?.op !== "block" ||
    caller.results.length !== 1 ||
    caller.results[0]?.kind !== "i32" ||
    callee.results.length !== 1 ||
    callee.results[0]?.kind !== "i32" ||
    block.body.at(-1)?.op !== "return" ||
    target2(block.body.at(-2)) !== entry ||
    method.locals.length > 16 ||
    (method.body.at(-1)?.op !== "unreachable" && method.body.at(-1)?.op !== "return")
  )
    return;
  const n2 = callee.params.length + 1,
    m = caller.params.length + 1;
  const args = block.body.slice(12, -2);
  if (!local(block.body[10], 1) || block.body[11]?.op !== "ref.cast" || args.length !== n2 - 1) return;
  const map = [-1];
  for (const arg of args) {
    if (arg.op !== "local.get" || arg.index >= m) return;
    map.push(arg.index);
  }
  const pending = [method.body];
  let budget = 80;
  while (pending.length) {
    for (const op of pending.pop()) {
      if (
        --budget < 0 ||
        "depth" in op ||
        op.op === "br_table" ||
        op.op === "try" ||
        op.op === "try_table" ||
        op.op === "return_call" ||
        op.op === "return_call_ref" ||
        op.op === "loop"
      )
        return;
      if (isLocalAccess(op) && (op.index === 0 || (op.index < n2 && op.op !== "local.get"))) return;
      walkChildren(op, (child) => pending.push(child));
    }
  }
  const hit = remap(method.body, (l) => (l < n2 ? map[l] : m + l - n2));
  const body = [...block.body.slice(0, 12), { op: "drop" }, ...hit];
  return { ...wrapper, locals: method.locals, body: [{ ...block, body }, ...wrapper.body.slice(1)] };
}

// src/shared/contracts/descriptor-word.ts
var DESCRIPTOR_WORD = Object.freeze({
  writable: 1,
  enumerable: 2,
  configurable: 4,
  writableSpecified: 8,
  enumerableSpecified: 16,
  configurableSpecified: 32,
  hasValue: 128,
  getterSpecified: 256,
  setterSpecified: 512,
});
var FULL_DATA_DESCRIPTOR =
  DESCRIPTOR_WORD.writable |
  DESCRIPTOR_WORD.enumerable |
  DESCRIPTOR_WORD.configurable |
  DESCRIPTOR_WORD.writableSpecified |
  DESCRIPTOR_WORD.enumerableSpecified |
  DESCRIPTOR_WORD.configurableSpecified |
  DESCRIPTOR_WORD.hasValue;
var NON_ENUMERABLE_DATA_DESCRIPTOR = FULL_DATA_DESCRIPTOR & ~DESCRIPTOR_WORD.enumerable;

// src/shared/contracts/date-now.ts
var DATE_NOW_METHOD = "now";
var DATE_NOW_ID = "%Date.now%";

// src/shared/contracts/date-utc.ts
var DATE_UTC_DEFAULTS = [NaN, 0, 1, 0, 0, 0, 0];
var DATE_UTC_METHOD = "UTC";
var DATE_UTC_ID = "%Date.UTC%";

// src/shared/contracts/date-components.ts
var DATE_COMPONENT_GETTERS = {
  getFullYear: "year",
  getUTCFullYear: "year",
  getMonth: "month",
  getUTCMonth: "month",
  getDate: "date",
  getUTCDate: "date",
  getDay: "day",
  getUTCDay: "day",
  getHours: "hours",
  getUTCHours: "hours",
  getMinutes: "minutes",
  getUTCMinutes: "minutes",
  getSeconds: "seconds",
  getUTCSeconds: "seconds",
  getMilliseconds: "milliseconds",
  getUTCMilliseconds: "milliseconds",
  getTimezoneOffset: "timezoneOffset",
  getYear: "year",
};
var DATE_SET_YEAR = "setYear";
var DATE_FIELD_METHODS = [...Object.keys(DATE_COMPONENT_GETTERS), DATE_SET_YEAR];

// src/shared/contracts/keyed-collections.ts
var LOOKUPS = [
  ["delete", 1],
  ["has", 1],
];
var ITERATION = [
  ["clear", 0],
  ["entries", 0],
  ["forEach", 1],
  ["values", 0],
];
var KEYED = [
  ["get", 1],
  ["getOrInsert", 2],
  ["getOrInsertComputed", 2],
  ["set", 2],
];
var SET_ALGEBRA = [
  "difference",
  "intersection",
  "isDisjointFrom",
  "isSubsetOf",
  "isSupersetOf",
  "symmetricDifference",
  "union",
].map((name) => [name, 1]);
var KEYED_COLLECTIONS = Object.freeze([
  {
    name: "Map",
    keyed: true,
    weak: false,
    members: [...LOOKUPS, ...ITERATION, ...KEYED, ["keys", 0]],
    native: ["clear", "delete", "entries", "forEach", "get", "has", "keys", "set", "values"],
  },
  {
    name: "Set",
    keyed: false,
    weak: false,
    members: [...LOOKUPS, ...ITERATION, ["add", 1], ...SET_ALGEBRA],
    native: ["add", "clear", "delete", "entries", "forEach", "has", "values"],
    aliases: [["keys", "values"]],
  },
  {
    name: "WeakMap",
    keyed: true,
    weak: true,
    members: [...LOOKUPS, ...KEYED],
    native: ["delete", "get", "has", "set"],
  },
  { name: "WeakSet", keyed: false, weak: true, members: [...LOOKUPS, ["add", 1]], native: ["add", "delete", "has"] },
]);
var collectionSizeGetterId = (name) => `%get ${name}.prototype.size%`;
var SIZED_COLLECTIONS = Object.freeze(KEYED_COLLECTIONS.filter(({ weak }) => !weak));

// src/shared/contracts/console-output.ts
var CONSOLE_METHODS = ["log", "warn", "error", "info", "debug"];
var CONSOLE_METHOD_NAMES = new Set(CONSOLE_METHODS);

// src/shared/contracts/math-extrema.ts
var MATH_EXTREMA_NAMES = Object.freeze(["min", "max"]);

// src/shared/contracts/math-methods.ts
var NUMERIC_MATH_METHODS = {
  abs: { arity: 1, intrinsic: "math.abs", op: "f64.abs" },
  sqrt: { arity: 1, intrinsic: "math.sqrt", op: "f64.sqrt" },
  floor: { arity: 1, intrinsic: "math.floor", op: "f64.floor" },
  fround: { arity: 1, intrinsic: "math.fround", sequence: "f64.fround" },
  ceil: { arity: 1, intrinsic: "math.ceil", op: "f64.ceil" },
  clz32: { arity: 1, intrinsic: "math.clz32", composite: "math.clz32" },
  imul: { arity: 2, intrinsic: "math.imul", composite: "math.imul" },
  max: { arity: 2, intrinsic: "math.max", composite: "math.max" },
  min: { arity: 2, intrinsic: "math.min", composite: "math.min" },
  trunc: { arity: 1, intrinsic: "math.trunc", op: "f64.trunc" },
  asin: { arity: 1, intrinsic: "math.asin" },
  acos: { arity: 1, intrinsic: "math.acos" },
  asinh: { arity: 1, intrinsic: "math.asinh" },
  acosh: { arity: 1, intrinsic: "math.acosh" },
  atan: { arity: 1, intrinsic: "math.atan" },
  atanh: { arity: 1, intrinsic: "math.atanh" },
  cbrt: { arity: 1, intrinsic: "math.cbrt" },
  round: { arity: 1, intrinsic: "math.round" },
  sign: { arity: 1, intrinsic: "math.sign" },
  sin: { arity: 1, intrinsic: "math.sin" },
  cos: { arity: 1, intrinsic: "math.cos" },
  tan: { arity: 1, intrinsic: "math.tan" },
  sinh: { arity: 1, intrinsic: "math.sinh" },
  cosh: { arity: 1, intrinsic: "math.cosh" },
  tanh: { arity: 1, intrinsic: "math.tanh" },
  exp: { arity: 1, intrinsic: "math.exp" },
  expm1: { arity: 1, intrinsic: "math.expm1" },
  log: { arity: 1, intrinsic: "math.log" },
  log10: { arity: 1, intrinsic: "math.log10" },
  log1p: { arity: 1, intrinsic: "math.log1p" },
  log2: { arity: 1, intrinsic: "math.log2" },
  pow: { arity: 2, intrinsic: "math.pow" },
  atan2: { arity: 2, intrinsic: "math.atan2" },
};
var MATH_METHOD_LENGTHS = Object.freeze({
  ...Object.fromEntries(Object.entries(NUMERIC_MATH_METHODS).map(([name, plan]) => [name, plan.arity])),
  f16round: 1,
  hypot: 2,
  random: 0,
  sumPrecise: 1,
});

// src/shared/contracts/promise-members.ts
var CAPABILITY = ["NewPromiseCapability", "Call"];
var COMBINATOR = [...CAPABILITY, "GetPromiseResolve", "GetIterator", "IteratorStep", "Invoke"];
var STATICS = [
  ["all", 1, COMBINATOR],
  ["allSettled", 1, COMBINATOR],
  ["any", 1, [...COMBINATOR, "AggregateError"]],
  ["race", 1, COMBINATOR],
  ["reject", 1, CAPABILITY],
  ["resolve", 1, ["PromiseResolve"]],
  ["try", 1, CAPABILITY],
  ["withResolvers", 0, ["NewPromiseCapability"]],
];
var METHODS = [
  ["catch", 1, ["Invoke"]],
  ["finally", 1, ["SpeciesConstructor", "Invoke"]],
  ["then", 2, ["IsPromise", "SpeciesConstructor", "NewPromiseCapability", "PerformPromiseThen"]],
];
var PROMISE_FAMILY = Object.freeze([
  "Promise",
  1,
  ["IsCallable", "OrdinaryCreateFromConstructor", "CreateResolvingFunctions"],
  STATICS,
  METHODS,
]);
var NATIVE_PROMISE_METHODS = Object.freeze(["catch", "finally", "then"]);
var NATIVE_PROMISE_STATICS = Object.freeze(["all", "allSettled", "any", "race", "reject", "resolve"]);
var PROMISE_ABSTRACT_FUNCTIONS = Object.freeze({
  resolve: { id: "%PromiseResolveFunctions%", length: 1 },
  reject: { id: "%PromiseRejectFunctions%", length: 1 },
  executor: { id: "%GetCapabilitiesExecutorFunctions%", length: 2 },
  allResolveElement: { id: "%PromiseAllResolveElementFunctions%", length: 1 },
  allSettledResolveElement: { id: "%PromiseAllSettledResolveElementFunctions%", length: 1 },
  allSettledRejectElement: { id: "%PromiseAllSettledRejectElementFunctions%", length: 1 },
  anyRejectElement: { id: "%PromiseAnyRejectElementFunctions%", length: 1 },
  thenFinally: { id: "%PromiseThenFinallyFunctions%", length: 1 },
  catchFinally: { id: "%PromiseCatchFinallyFunctions%", length: 1 },
  valueThunk: { id: "%PromiseValueThunkFunctions%", length: 0 },
  thrower: { id: "%PromiseThrowerFunctions%", length: 0 },
});
var PROMISE_STATE = Object.freeze({ pending: 0, fulfilled: 1, rejected: 2, none: -1 });

// src/shared/contracts/reflect-methods.ts
var REFLECT_METHODS = {
  apply: { length: 3, requires: ["IsCallable", "CreateListFromArrayLike", "Call"], native: true },
  construct: { length: 2, requires: ["IsConstructor", "CreateListFromArrayLike", "Construct"], native: true },
  defineProperty: {
    length: 3,
    requires: ["ToPropertyKey", "ToPropertyDescriptor", "[[DefineOwnProperty]]"],
    native: true,
  },
  deleteProperty: { length: 2, requires: ["ToPropertyKey", "[[Delete]]"], native: true },
  get: { length: 2, requires: ["ToPropertyKey", "[[Get]]"], native: true },
  getOwnPropertyDescriptor: { length: 2, requires: ["ToPropertyKey", "FromPropertyDescriptor"], native: true },
  getPrototypeOf: { length: 1, requires: ["[[GetPrototypeOf]]"], native: true },
  has: { length: 2, requires: ["ToPropertyKey", "[[HasProperty]]"], native: true },
  isExtensible: { length: 1, requires: ["[[IsExtensible]]"], native: true },
  ownKeys: { length: 1, requires: ["[[OwnPropertyKeys]]", "CreateArrayFromList"], native: true },
  preventExtensions: { length: 1, requires: ["[[PreventExtensions]]"], native: true },
  set: { length: 3, requires: ["ToPropertyKey", "[[Set]]"], native: true },
  setPrototypeOf: { length: 2, requires: ["[[SetPrototypeOf]]"], native: false },
};
var NATIVE_REFLECT_METHODS = Object.freeze(Object.keys(REFLECT_METHODS).filter((name) => REFLECT_METHODS[name].native));
var REFLECT_OBJECT = Object.freeze({
  name: "Reflect",
  methods: Object.entries(REFLECT_METHODS).map(([name, { length, requires }]) => [name, length, requires]),
  tagged: true,
  nativeMethods: NATIVE_REFLECT_METHODS,
});

// src/shared/contracts/intl-services.ts
var SUPPORTED_LOCALES_OF = ["supportedLocalesOf", 1, ["CanonicalizeLocaleList", "SupportedLocales"]];
var RESOLVED_OPTIONS = ["resolvedOptions", 0, ["RequireInternalSlot", "CreateDataPropertyOrThrow"]];
var FORMAT_PARTS_AND_RANGES = ["formatToParts", "formatRange", "formatRangeToParts"];
var INTL_NAMESPACE = "Intl";
var INTL_SERVICE_LENGTH = 0;
var INTL_SERVICE_REQUIRES = ["OrdinaryCreateFromConstructor", "CanonicalizeLocaleList", "ResolveLocale"];
var INTL_SERVICE_STATICS = [SUPPORTED_LOCALES_OF];
var INTL_SERVICES = Object.freeze([
  { name: "Collator", methods: [RESOLVED_OPTIONS], bound: "compare", unmodelled: [] },
  { name: "NumberFormat", methods: [RESOLVED_OPTIONS], bound: "format", unmodelled: FORMAT_PARTS_AND_RANGES },
  { name: "DateTimeFormat", methods: [RESOLVED_OPTIONS], bound: "format", unmodelled: FORMAT_PARTS_AND_RANGES },
]);
var INTL_KEYS = [
  "getCanonicalLocales",
  "supportedValuesOf",
  "Collator",
  "DateTimeFormat",
  "DisplayNames",
  "DurationFormat",
  "ListFormat",
  "Locale",
  "NumberFormat",
  "PluralRules",
  "RelativeTimeFormat",
  "Segmenter",
];
var intlServicePath = (name) => `${INTL_NAMESPACE}.${name}`;
var INTL_ID = `%${INTL_NAMESPACE}%`;
var intlBoundGetterId = ({ name, bound }) => `%get ${intlServicePath(name)}.prototype.${bound}%`;

// src/shared/contracts/proxy.ts
var PROXY_ID = "%Proxy%";
var PROXY_LENGTH = 2;
var PROXY_STATICS = [["revocable", 2, ["ProxyCreate", "CreateBuiltinFunction"]]];
var OBJECT_TRAPS = [
  "getPrototypeOf",
  "isExtensible",
  "preventExtensions",
  "getOwnPropertyDescriptor",
  "defineProperty",
];
var PROXY_TRAPS = ["has", "get", "set", "deleteProperty", ...OBJECT_TRAPS];

// src/shared/contracts/realm-species.ts
var SPECIES_CONSTRUCTORS = Object.freeze(["Array", "ArrayBuffer", "Map", "Promise", "RegExp", "Set", "TypedArray"]);
var speciesGetterId = (name) => `%get ${name}[@@species]%`;

// src/runtime/contracts/regexp-bytecode.ts
var RE_FLAG_G = 1;
var RE_FLAG_I = 2;
var RE_FLAG_M = 4;
var RE_FLAG_S = 8;
var RE_FLAG_U = 16;
var RE_FLAG_Y = 32;
var RE_FLAG_D = 64;
var RE_FLAG_V = 128;
var RE_FLAGS = [
  ["hasIndices", "d", RE_FLAG_D],
  ["global", "g", RE_FLAG_G],
  ["ignoreCase", "i", RE_FLAG_I],
  ["multiline", "m", RE_FLAG_M],
  ["dotAll", "s", RE_FLAG_S],
  ["unicode", "u", RE_FLAG_U],
  ["unicodeSets", "v", RE_FLAG_V],
  ["sticky", "y", RE_FLAG_Y],
];

// src/runtime/contracts/well-known-symbols.ts
var WELL_KNOWN_SYMBOL_IDS = Object.freeze({
  iterator: 1,
  hasInstance: 2,
  toPrimitive: 3,
  toStringTag: 4,
  species: 5,
  isConcatSpreadable: 6,
  match: 7,
  replace: 8,
  search: 9,
  split: 10,
  unscopables: 11,
  asyncIterator: 12,
  dispose: 13,
  asyncDispose: 14,
  matchAll: 15,
});

// src/runtime/contracts/iterator-objects.ts
var ITERATION_KINDS = ["keys", "values", "entries"];
var ITERATOR_OBJECT_METHODS = ["next"];
var ITERATOR_OBJECTS = {
  Array: {
    prototype: "ArrayIteratorPrototype",
    tag: "Array Iterator",
    brand: "arrayIterator",
    create: "js.object.create-array-iterator",
  },
  Map: {
    prototype: "MapIteratorPrototype",
    tag: "Map Iterator",
    brand: "mapIterator",
    create: "js.object.create-map-iterator",
  },
  Set: {
    prototype: "SetIteratorPrototype",
    tag: "Set Iterator",
    brand: "setIterator",
    create: "js.object.create-set-iterator",
  },
  String: {
    prototype: "StringIteratorPrototype",
    tag: "String Iterator",
    brand: "stringIterator",
    create: "js.object.create-string-iterator",
  },
};
var ITERATOR_OBJECT_KINDS = Object.keys(ITERATOR_OBJECTS);
var COLLECTION_ITERATOR_KINDS = ["Map", "Set"];
var COLLECTION_DEFAULT_ITERATION = { Map: "entries", Set: "values" };
var iteratorPrototypeId = (kind) => `%${ITERATOR_OBJECTS[kind].prototype}%`;

// src/runtime/contracts/realm-buffer-family.ts
var BUFFER_CONSTRUCTORS = Object.freeze(["ArrayBuffer", "DataView"]);
var ARRAY_BUFFER_IS_VIEW = "isView";
var ELEMENT_SIZE = Object.freeze({
  Int8: 1,
  Uint8: 1,
  Int16: 2,
  Uint16: 2,
  Int32: 4,
  Uint32: 4,
  Float32: 4,
  Float64: 8,
  Uint8Clamped: 1,
});
var TYPED_ARRAY_ELEMENTS = Object.freeze(Object.keys(ELEMENT_SIZE));
var DATA_VIEW_ELEMENTS = Object.freeze(TYPED_ARRAY_ELEMENTS.filter((element) => element !== "Uint8Clamped"));
var DATA_VIEW_ACCESSES = Object.freeze(
  Object.fromEntries(
    DATA_VIEW_ELEMENTS.flatMap((element, selector) => [
      [`get${element}`, { selector, stores: false }],
      [`set${element}`, { selector, stores: true }],
    ]),
  ),
);
var DATA_VIEW_METHODS = Object.freeze(Object.keys(DATA_VIEW_ACCESSES));
var DATA_VIEW_METHOD_ROWS = DATA_VIEW_METHODS.map((name) => [
  name,
  name.startsWith("set") ? 2 : 1,
  ["ToIndex", "ToNumber", "ToBoolean", name.startsWith("set") ? "SetViewValue" : "GetViewValue"],
]);
var ARRAY_BUFFER_STATICS = [[ARRAY_BUFFER_IS_VIEW, 1, []]];
var BUFFER_CONTRACTS = Object.freeze([
  "js.object.to-index",
  "js.object.create-array-buffer",
  "js.object.create-data-view",
  "js.object.data-view-length",
  "js.object.data-view-get",
  "js.object.data-view-set",
  "js.object.buffer-slice-length",
  "js.object.buffer-slice-copy",
  "js.object.detach-array-buffer",
]);
var TYPED_ARRAY_CONSTRUCTORS = Object.freeze(TYPED_ARRAY_ELEMENTS.map((element) => `${element}Array`));
var TYPED_ARRAY_ID = "%TypedArray%";
var TYPED_ARRAY_PROTOTYPE_ID = "%TypedArray.prototype%";
var TYPED_ARRAY_CONTRACTS = Object.freeze([
  "js.object.create-typed-array",
  "js.object.create-typed-array-view",
  "js.object.typed-array-length",
  "js.object.typed-array-set",
  "js.object.typed-array-key",
  "js.object.typed-array-tag",
  "js.object.typed-array-count",
  "js.object.typed-array-element",
  "js.object.typed-array-buffer",
  "js.object.typed-array-byte-offset",
  "js.object.typed-array-out-of-bounds",
]);
var BUFFER_FAMILY_CONTRACTS = Object.freeze([...BUFFER_CONTRACTS, ...TYPED_ARRAY_CONTRACTS]);
var BUFFER_ACCESSORS = Object.freeze({
  ArrayBuffer: Object.freeze(["byteLength"]),
  DataView: Object.freeze(["buffer", "byteLength", "byteOffset"]),
  TypedArray: Object.freeze(["buffer", "byteLength", "byteOffset", "length", "Symbol.toStringTag"]),
});
var bufferGetterId = (owner, name) => `%get ${owner}.prototype.${name}%`;
var BUFFER_UNMODELLED = {
  ArrayBuffer: ["transfer", "transferToFixedLength", "detached", "maxByteLength", "resizable"],
  DataView: ["getBigInt64", "getBigUint64", "getFloat16", "setBigInt64", "setBigUint64", "setFloat16"],
  TypedArray: [],
};
var TYPED_ARRAY_METHOD_LENGTHS = Object.freeze({
  ...{ at: 1, copyWithin: 2, entries: 0, every: 1, fill: 1, filter: 1, find: 1, findIndex: 1, findLast: 1 },
  ...{ findLastIndex: 1, forEach: 1, includes: 1, indexOf: 1, join: 1, keys: 0, lastIndexOf: 1, map: 1, reduce: 1 },
  ...{ reduceRight: 1, reverse: 0, set: 1, slice: 2, some: 1, sort: 1, subarray: 2, toLocaleString: 0 },
  ...{ toReversed: 0, toSorted: 1, values: 0, with: 2 },
});
var TYPED_ARRAY_METHODS = Object.freeze(Object.keys(TYPED_ARRAY_METHOD_LENGTHS));
var TYPED_ARRAY_STATIC_LENGTHS = Object.freeze({ from: 1, of: 0 });
var TYPED_ARRAY_STATICS = Object.freeze(Object.keys(TYPED_ARRAY_STATIC_LENGTHS));
var bufferGetterIds = (owners) =>
  owners.flatMap((owner) => BUFFER_ACCESSORS[owner].map((name) => bufferGetterId(owner, name)));
var BUFFER_GETTER_IDS = bufferGetterIds(BUFFER_CONSTRUCTORS);
var TYPED_ARRAY_GETTER_IDS = bufferGetterIds(["TypedArray"]);
var TYPED_ARRAY_BASE_IDS = Object.freeze([
  ...["TypedArray", ...TYPED_ARRAY_CONSTRUCTORS].flatMap((name) => [`%${name}%`, `%${name}.prototype%`]),
  ...TYPED_ARRAY_GETTER_IDS,
]);
var TYPED_ARRAY_ROW_IDS = Object.freeze([
  ...TYPED_ARRAY_BASE_IDS,
  ...TYPED_ARRAY_STATICS.map((name) => `%TypedArray.${name}%`),
  ...TYPED_ARRAY_METHODS.map((name) => `%TypedArray.prototype.${name}%`),
]);

// src/runtime/contracts/native-realm-catalog.ts
var objectPrototype = "%Object.prototype%";
var functionPrototype = "%Function.prototype%";
var throwTypeError = "%ThrowTypeError%";
var key = (value) => ({ kind: "string", value });
function data(name, value, writable = true, configurable = true, enumerable = false) {
  return { key: key(name), kind: "data", value, writable, enumerable, configurable };
}
function reference(name, id, writable = true, configurable = true, enumerable = false) {
  return data(name, { kind: "intrinsic", id }, writable, configurable, enumerable);
}
function accessor(name, get6, set3) {
  return {
    key: key(name),
    kind: "accessor",
    get: get6,
    ...(set3 === void 0 ? {} : { set: set3 }),
    enumerable: false,
    configurable: true,
  };
}
function callable(
  id,
  initialName,
  length,
  algorithm,
  requires,
  properties = [],
  constructible = false,
  implementation = "unavailable",
  legacy = false,
) {
  const restricted = id === throwTypeError;
  return {
    id,
    aliases: [id],
    prototype: id === functionPrototype ? objectPrototype : functionPrototype,
    extensible: !restricted,
    immutablePrototype: false,
    constructible,
    normativeOptional: legacy,
    legacy,
    callable: { initialName, length, algorithm, implementation, requires },
    properties: [
      data("length", { kind: "number", value: length }, false, !restricted),
      data("name", { kind: "string", value: initialName }, false, !restricted),
      ...properties,
    ],
  };
}
var objectStatics = [
  ["assign", 2, ["ToObject", "OwnPropertyKeys", "GetOwnProperty", "Get", "Set"]],
  ["create", 2, ["OrdinaryObjectCreate", "ObjectDefineProperties"]],
  ["defineProperties", 2, ["ObjectDefineProperties"]],
  ["defineProperty", 3, ["ToPropertyKey", "ToPropertyDescriptor", "DefinePropertyOrThrow"]],
  ["entries", 1, ["ToObject", "EnumerableOwnProperties", "CreateArrayFromList"]],
  ["freeze", 1, ["SetIntegrityLevel"]],
  ["fromEntries", 1, ["RequireObjectCoercible", "OrdinaryObjectCreate", "AddEntriesFromIterable", "ToPropertyKey"]],
  ["getOwnPropertyDescriptor", 2, ["ToObject", "ToPropertyKey", "GetOwnProperty", "FromPropertyDescriptor"]],
  ["getOwnPropertyDescriptors", 1, ["ToObject", "OwnPropertyKeys", "GetOwnProperty", "FromPropertyDescriptor"]],
  ["getOwnPropertyNames", 1, ["GetOwnPropertyKeys"]],
  ["getOwnPropertySymbols", 1, ["GetOwnPropertyKeys"]],
  ["getPrototypeOf", 1, ["ToObject", "GetPrototypeOf"]],
  ["groupBy", 2, ["GroupBy", "OrdinaryObjectCreate", "CreateArrayFromList"]],
  ["hasOwn", 2, ["ToObject", "ToPropertyKey", "HasOwnProperty"]],
  ["is", 2, ["SameValue"]],
  ["isExtensible", 1, ["IsExtensible"]],
  ["isFrozen", 1, ["TestIntegrityLevel"]],
  ["isSealed", 1, ["TestIntegrityLevel"]],
  ["keys", 1, ["ToObject", "EnumerableOwnProperties", "CreateArrayFromList"]],
  ["preventExtensions", 1, ["PreventExtensions"]],
  ["seal", 1, ["SetIntegrityLevel"]],
  ["setPrototypeOf", 2, ["RequireObjectCoercible", "SetPrototypeOf"]],
  ["values", 1, ["ToObject", "EnumerableOwnProperties", "CreateArrayFromList"]],
];
var NATIVE_OBJECT_STATICS = Object.freeze([
  "create",
  "defineProperties",
  "defineProperty",
  "freeze",
  "getOwnPropertyDescriptor",
  "getOwnPropertyNames",
  "getPrototypeOf",
  "hasOwn",
  "is",
  "isExtensible",
  "isFrozen",
  "isSealed",
  "keys",
  "preventExtensions",
  "seal",
]);
var OBJECT_STATIC_NAMES = Object.freeze(objectStatics.map(([name]) => name));
var HELD_OBJECT_STATICS = NATIVE_OBJECT_STATICS;
var NATIVE_OBJECT_PROTOTYPE_METHODS = Object.freeze(["hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable"]);
var NUMBER_DECIMAL_FORMAT_METHODS = ["toFixed", "toPrecision"];
var NATIVE_PROTOTYPE_METHODS = Object.freeze({
  "Object.prototype": NATIVE_OBJECT_PROTOTYPE_METHODS,
  "Function.prototype": Object.freeze(["call", "apply", "bind"]),
});
var NATIVE_OBJECT_PROTOTYPE_CONVERSIONS = Object.freeze(["toLocaleString", "toString", "valueOf"]);
var OBJECT_PROTOTYPE_ID = objectPrototype;
var ES5_ERROR_CONSTRUCTORS = [
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
];
var NATIVE_ERROR_CONSTRUCTORS = Object.freeze([...ES5_ERROR_CONSTRUCTORS, "AggregateError"]);
var NATIVE_ERROR_TAGS = Object.freeze({ TypeError: -11, RangeError: -12, SyntaxError: -13 });
var NATIVE_WRAPPER_CONSTRUCTORS = Object.freeze(["String", "Number", "Boolean"]);
var REALM_BRAND = {
  error: 2048,
  array: 4096,
  arrayBuffer: 8192,
  regexp: 16384,
  date: 32768,
  dataView: 65536,
  typedArray: 131072,
  arguments: 262144,
  /** (#8038) A generator object's [[GeneratorState]] and frame (`realm-generator-bodies.ts`). */
  generator: 524288,
  /**
   * (#8038) A generator function, on its bag (`source-function-object-bodies.ts`): (#8130) its [[Prototype]] is
   * %GeneratorFunction.prototype%.
   */
  generatorFunction: 1048576,
  /** (#8114) An array iterator's [[IteratedObject]], [[ArrayIteratorNextIndex]] and [[IterationKind]]. */
  arrayIterator: 16777216,
  /** (#8126) A Map iterator's and a Set iterator's slots, as an array iterator's (`realm-iterator-bodies.ts`). */
  mapIterator: 33554432,
  setIterator: 67108864,
  /** (#8129) A String iterator's slots: its string, the index of its next code point, no kind it reads. */
  stringIterator: 134217728,
};
var STRING_FROM_CHAR_CODE = "fromCharCode";
var ARRAY_STATICS = ["isArray", "from", "of"];
var iteratorNextId = (kind) => realmMethodId(ITERATOR_OBJECTS[kind].prototype, ...ITERATOR_OBJECT_METHODS);
var ARRAY_ITERATOR_PROTOTYPE_ID = iteratorPrototypeId("Array");
var NATIVE_ARRAY_PROTOTYPE_ALGORITHMS = [
  "pop",
  "push",
  "indexOf",
  "includes",
  "lastIndexOf",
  "join",
  "toLocaleString",
  "forEach",
  "every",
  "some",
  "find",
  "findIndex",
  "filter",
  "map",
  "reduce",
  "reduceRight",
  "concat",
  "slice",
  "reverse",
  "sort",
  ...ITERATION_KINDS,
];
var REGEXP_ID = "%RegExp%";
var REGEXP_PROTOTYPE_ID = "%RegExp.prototype%";
var REGEXP_TEST_METHOD = "test";
var REGEXP_EXEC_METHOD = "exec";
var STRING_MATCH_METHOD = "match";
var REGEXP_ACCESSORS = ["flags", ...RE_FLAGS.map(([getter]) => getter), "source"];
var regexpGetterId = (name) => `%get RegExp.prototype.${name}%`;
var REGEXP_GETTER_IDS = REGEXP_ACCESSORS.map(regexpGetterId);
var REGEXP_LEGACY_STATICS = [
  ...["input", "$_"].map((name) => [name, true]),
  ...["lastMatch", "$&", "lastParen", "$+", "leftContext", "$`", "rightContext", "$'"].map((name) => [name, false]),
  ...Array.from({ length: 9 }, (_, index) => [`$${index + 1}`, false]),
];
var regexpLegacyId = (kind, name) => `%${kind} RegExp.${name}%`;
var REGEXP_LEGACY_STATIC_IDS = REGEXP_LEGACY_STATICS.flatMap(([name, settable]) => [
  regexpLegacyId("get", name),
  ...(settable ? [regexpLegacyId("set", name)] : []),
]);
var REGEXP_MATCH_CONTRACTS = Object.freeze([
  "js.object.regexp-match",
  "js.object.regexp-exec",
  "js.object.regexp-replace",
  "js.object.regexp-split",
]);
var DATE_ID = "%Date%";
var DATE_PROTOTYPE_ID = "%Date.prototype%";
var DATE_TIME_METHODS = ["getTime", "valueOf", "setTime"];
var DATE_PARSE_METHOD = "parse";
var NATIVE_STRING_PROTOTYPE_ALGORITHMS = [
  "toLowerCase",
  "toUpperCase",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "trim",
  "indexOf",
  "lastIndexOf",
  STRING_MATCH_METHOD,
  "search",
  "replace",
  "charCodeAt",
  "charAt",
  "slice",
  "split",
  "substr",
  "substring",
  "concat",
  "includes",
  "startsWith",
  "endsWith",
  "repeat",
];
var BIGINT_ID = "%BigInt%";
var BIGINT_PROTOTYPE_ID = "%BigInt.prototype%";
var BIGINT_PROTOTYPE_METHODS = ["toString", "valueOf"];
var SYMBOL_ID = "%Symbol%";
var SYMBOL_PROTOTYPE_ID = "%Symbol.prototype%";
var SYMBOL_PROTOTYPE_METHODS = ["toString", "valueOf"];
var SYMBOL_STATICS = ["for", "keyFor"];
var SYMBOL_DESCRIPTION_GETTER_ID = "%get Symbol.prototype.description%";
var GENERATOR_PROTOTYPE_ID = "%GeneratorPrototype%";
var ITERATOR_PROTOTYPE_ID = "%IteratorPrototype%";
var ITERATOR_PROTOTYPE_ITERATOR_ID = "%IteratorPrototype[@@iterator]%";
var STRING_ITERATOR_ID = "%String.prototype[@@iterator]%";
var GENERATOR_OBJECT_IDS = [ITERATOR_PROTOTYPE_ID, GENERATOR_PROTOTYPE_ID];
var ITERATOR_HELPERS = [
  "drop",
  "every",
  "filter",
  "find",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "some",
  "take",
  "toArray",
];
var ITERATOR_PROTOTYPE_ACCESSORS = [
  ["constructor", "constructor"],
  ["Symbol.toStringTag", "[Symbol.toStringTag]"],
];
var iteratorAccessorId = (kind, name) => `%${kind} IteratorPrototype.${name}%`;
var ITERATOR_PROTOTYPE_ACCESSOR_IDS = ITERATOR_PROTOTYPE_ACCESSORS.flatMap(([name]) => [
  iteratorAccessorId("get", name),
  iteratorAccessorId("set", name),
]);
var GENERATOR_FUNCTION_PROTOTYPE_ID = "%GeneratorFunction.prototype%";
var GENERATOR_FUNCTION_ID = "%GeneratorFunction%";
var GENERATOR_METHODS = ["next", "return", "throw"];
var WRAPPER_THIS_VALUE_METHODS = ["toString", "valueOf"];
var NATIVE_MEMBERS = {
  Object: NATIVE_OBJECT_STATICS,
  String: [STRING_FROM_CHAR_CODE],
  "Function.prototype": NATIVE_PROTOTYPE_METHODS["Function.prototype"],
  "Object.prototype": [...NATIVE_OBJECT_PROTOTYPE_METHODS, ...NATIVE_OBJECT_PROTOTYPE_CONVERSIONS],
  "Error.prototype": ["toString"],
  "String.prototype": [...WRAPPER_THIS_VALUE_METHODS, ...NATIVE_STRING_PROTOTYPE_ALGORITHMS],
  "Number.prototype": [...WRAPPER_THIS_VALUE_METHODS, ...NUMBER_DECIMAL_FORMAT_METHODS],
  "Boolean.prototype": WRAPPER_THIS_VALUE_METHODS,
  Array: ARRAY_STATICS,
  "Array.prototype": NATIVE_ARRAY_PROTOTYPE_ALGORITHMS,
  Date: [DATE_UTC_METHOD],
  "Date.prototype": [...DATE_TIME_METHODS, ...DATE_FIELD_METHODS],
  "BigInt.prototype": BIGINT_PROTOTYPE_METHODS,
  Symbol: SYMBOL_STATICS,
  "Symbol.prototype": SYMBOL_PROTOTYPE_METHODS,
  "RegExp.prototype": [REGEXP_EXEC_METHOD, REGEXP_TEST_METHOD],
  ...Object.fromEntries(KEYED_COLLECTIONS.map(({ name, native }) => [`${name}.prototype`, native])),
  "ArrayBuffer.prototype": ["slice"],
  "DataView.prototype": DATA_VIEW_METHODS,
  ArrayBuffer: [ARRAY_BUFFER_IS_VIEW],
  TypedArray: TYPED_ARRAY_STATICS,
  "TypedArray.prototype": TYPED_ARRAY_METHODS,
  GeneratorPrototype: GENERATOR_METHODS,
  ArrayIteratorPrototype: ITERATOR_OBJECT_METHODS,
  MapIteratorPrototype: ITERATOR_OBJECT_METHODS,
  SetIteratorPrototype: ITERATOR_OBJECT_METHODS,
  StringIteratorPrototype: ITERATOR_OBJECT_METHODS,
  Promise: NATIVE_PROMISE_STATICS,
  "Promise.prototype": NATIVE_PROMISE_METHODS,
};
var isNativeMember = (parent, name) => NATIVE_MEMBERS[parent]?.includes(name) === true;
var objectMethods = [
  ["hasOwnProperty", 1, ["ToPropertyKey", "ToObject", "HasOwnProperty"]],
  ["isPrototypeOf", 1, ["ToObject", "GetPrototypeOf", "SameValue"]],
  ["propertyIsEnumerable", 1, ["ToPropertyKey", "ToObject", "GetOwnProperty"]],
  ["toLocaleString", 0, ["Invoke"]],
  ["toString", 0, ["ToObject", "IsArray", "Get:Symbol.toStringTag"]],
  ["valueOf", 0, ["ToObject"]],
];
var legacyMethods = [
  ["__defineGetter__", 2, ["ToObject", "IsCallable", "ToPropertyKey", "DefinePropertyOrThrow"]],
  ["__defineSetter__", 2, ["ToObject", "IsCallable", "ToPropertyKey", "DefinePropertyOrThrow"]],
  ["__lookupGetter__", 1, ["ToObject", "ToPropertyKey", "GetOwnProperty", "GetPrototypeOf"]],
  ["__lookupSetter__", 1, ["ToObject", "ToPropertyKey", "GetOwnProperty", "GetPrototypeOf"]],
];
var functionMethods = [
  ["apply", 2, ["IsCallable", "CreateListFromArrayLike", "Call"]],
  [
    "bind",
    1,
    ["IsCallable", "BoundFunctionCreate", "Get", "ToIntegerOrInfinity", "SetFunctionLength", "SetFunctionName"],
  ],
  ["call", 1, ["IsCallable", "Call"]],
  ["toString", 0, ["HostHasSourceTextAvailable", "SourceText", "InitialName", "IsCallable"]],
];
var realmMethodId = (parent, name) => `%${parent}.${name}%`;
var ARRAY_ITERATOR_NEXT_ID = iteratorNextId("Array");
var ITERATOR_HELPER_IDS = ITERATOR_HELPERS.map((name) => realmMethodId("IteratorPrototype", name));
var GENERATOR_METHOD_IDS = GENERATOR_METHODS.map((name) => realmMethodId("GeneratorPrototype", name));
var REGEXP_TEST_ID = realmMethodId("RegExp.prototype", REGEXP_TEST_METHOD);
var REGEXP_EXEC_ID = realmMethodId("RegExp.prototype", REGEXP_EXEC_METHOD);
var regexpMethods = [
  [REGEXP_EXEC_METHOD, 1, ["ToString", "RegExpBuiltinExec"]],
  [REGEXP_TEST_METHOD, 1, ["ToString", "RegExpExec"]],
  ["toString", 0, ["ToString"]],
];
var STRING_FROM_CHAR_CODE_ID = realmMethodId("String", STRING_FROM_CHAR_CODE);
var intrinsicId = (name) => `%${name}%`;
function members(parent, rows, legacy = false) {
  return rows.map(([name, length, requires]) =>
    callable(
      realmMethodId(parent, name),
      name,
      length,
      parent + "." + name,
      requires,
      [],
      false,
      isNativeMember(parent, name) ? "native" : "unavailable",
      legacy,
    ),
  );
}
var methodProperties = (parent, rows, enumerable = false) =>
  rows.map(([name]) => reference(name, realmMethodId(parent, name), true, true, enumerable));
var legacyProperty = (row) => ({
  ...row,
  normativeOptional: true,
  legacy: true,
});
var errorToString = ["toString", 0, ["Get", "ToString"]];
var MATH_ID = intrinsicId("Math");
var MATH_CONSTANTS = ["E", "LN10", "LN2", "LOG10E", "LOG2E", "PI", "SQRT1_2", "SQRT2"];
var mathInitialKeys = Object.freeze([...Object.keys(MATH_METHOD_LENGTHS), ...MATH_CONSTANTS]);
var REALM_MATH_ALGORITHMS = ["pow", ...MATH_EXTREMA_NAMES];
var mathRequires = {
  pow: ["ToNumber", "Number::exponentiate"],
  random: ["ImplementationDefinedRandom"],
  sumPrecise: ["GetIterator"],
  imul: ["ToUint32"],
  clz32: ["ToUint32"],
};
var MATH = {
  name: "Math",
  methods: Object.entries(MATH_METHOD_LENGTHS).map(([name, length]) => [
    name,
    length,
    mathRequires[name] ?? ["ToNumber"],
  ]),
  nativeMethods: [...REALM_MATH_ALGORITHMS, "atan2"],
  tagged: true,
  constants: MATH_CONSTANTS.map((name) => data(name, { kind: "number", value: Math[name] }, false, false)),
  initialStringKeys: mathInitialKeys,
};
var CONSOLE = {
  name: "console",
  methods: CONSOLE_METHODS.map((name) => [name, 0, ["Formatter"]]),
  // A host's console has more members (`table`, `createTask`, …), which the realm does not model: a read of any other
  // key is the run-time abort, never an `undefined` the host would not answer.
  identityOnly: CONSOLE_METHODS,
  enumerable: true,
};
var JSON_OBJECT = {
  name: "JSON",
  methods: [
    ["parse", 2, ["ToString", "ParseJSON", "InternalizeJSONProperty"]],
    ["stringify", 3, ["SerializeJSONProperty"]],
    ["rawJSON", 1, ["ToString", "ParseJSON"]],
    ["isRawJSON", 1, ["[[IsRawJSON]]"]],
  ],
  tagged: true,
  nativeMethods: [],
};
var TO_STRING_TAG_KEY = { kind: "symbol", value: "Symbol.toStringTag" };
var toStringTag = (value) => ({
  ...data("", { kind: "string", value }, false),
  key: TO_STRING_TAG_KEY,
});
var symbolKeyed = (property, value) => ({ ...property, key: { kind: "symbol", value } });
var SPECIES_ROWS = new Map(SPECIES_CONSTRUCTORS.map((name) => [intrinsicId(name), speciesGetterId(name)]));
var DEFAULT_ITERATORS = new Map([
  ["%Array.prototype%", realmMethodId("Array.prototype", "values")],
  [TYPED_ARRAY_PROTOTYPE_ID, realmMethodId("TypedArray.prototype", "values")],
  [ITERATOR_PROTOTYPE_ID, ITERATOR_PROTOTYPE_ITERATOR_ID],
  ...COLLECTION_ITERATOR_KINDS.map((name) => [
    `%${name}.prototype%`,
    realmMethodId(`${name}.prototype`, COLLECTION_DEFAULT_ITERATION[name]),
  ]),
  ["%String.prototype%", STRING_ITERATOR_ID],
]);
function withSymbolKeys(rows) {
  return rows.map((row) => {
    const [getter, iterator] = [SPECIES_ROWS.get(row.id), DEFAULT_ITERATORS.get(row.id)];
    const own = [
      ...(getter === void 0 ? [] : [symbolKeyed(accessor("", getter), "Symbol.species")]),
      ...(iterator === void 0 ? [] : [symbolKeyed(reference("", iterator), "Symbol.iterator")]),
    ];
    return own.length === 0 ? row : { ...row, properties: [...row.properties, ...own] };
  });
}
var speciesGetterRow = (name) => ({
  ...callable(speciesGetterId(name), "get [Symbol.species]", 0, `get ${name} [ @@species ]`, [], [], false, "native"),
  heldWith: speciesGetterId(name),
});
var plainObjectIds = ({ name, methods }) => [
  intrinsicId(name),
  ...methods.map(([method]) => realmMethodId(name, method)),
];
function plainObjectRows(plain) {
  const { name, methods, identityOnly, enumerable, tagged, nativeMethods } = plain;
  const [id, ...methodIds] = plainObjectIds(plain);
  const object2 = {
    id,
    heldWith: id,
    aliases: [id, name],
    prototype: objectPrototype,
    extensible: true,
    immutablePrototype: false,
    constructible: false,
    normativeOptional: false,
    legacy: false,
    ...(identityOnly ? { identityOnly } : {}),
    ...(plain.initialStringKeys ? { initialStringKeys: plain.initialStringKeys } : {}),
    properties: [
      ...methodProperties(name, methods, enumerable),
      ...(plain.constants ?? []),
      ...(tagged ? [toStringTag(name)] : []),
    ],
  };
  const callables = methods.map(([method, length, requires], index) => {
    const methodId = methodIds[index];
    return {
      ...callable(
        methodId,
        method,
        length,
        `${name}.${method}`,
        requires,
        [],
        false,
        nativeMethods === void 0 || nativeMethods.includes(method) ? "native" : "unavailable",
      ),
      heldWith: methodId,
    };
  });
  return [object2, ...callables];
}
var GLOBAL_OBJECT_ID = "%GlobalObject%";
var globalValueProperties = [
  data("NaN", { kind: "number", value: NaN }, false, false),
  data("Infinity", { kind: "number", value: Infinity }, false, false),
  data("undefined", { kind: "undefined" }, false, false),
  reference("Function", "%Function%"),
  reference(JSON_OBJECT.name, intrinsicId(JSON_OBJECT.name)),
];
var globalObjectRow = {
  id: GLOBAL_OBJECT_ID,
  heldWith: GLOBAL_OBJECT_ID,
  identityOnly: globalValueProperties.map(({ key: key2 }) => key2.value),
  aliases: [GLOBAL_OBJECT_ID],
  prototype: objectPrototype,
  extensible: true,
  immutablePrototype: false,
  constructible: false,
  normativeOptional: false,
  legacy: false,
  properties: globalValueProperties,
};
var ERROR_REQUIRES = [
  "OrdinaryCreateFromConstructor",
  "ToString",
  "CreateNonEnumerableDataPropertyOrThrow",
  "InstallErrorCause",
];
function errorRows(name) {
  const id = `%${name}%`,
    prototype = `%${name}.prototype%`,
    base = name === "Error",
    aggregate = name === "AggregateError";
  const ctor = callable(
    id,
    name,
    aggregate ? 2 : 1,
    name,
    aggregate ? [...ERROR_REQUIRES, "IterableToList", "CreateArrayFromList"] : ERROR_REQUIRES,
    [reference("prototype", prototype, false, false)],
    true,
    "native",
  );
  return [
    { ...ctor, aliases: [id, name], ...(base ? {} : { prototype: "%Error%" }) },
    {
      id: prototype,
      aliases: [prototype],
      prototype: base ? objectPrototype : "%Error.prototype%",
      extensible: true,
      immutablePrototype: false,
      constructible: false,
      normativeOptional: false,
      legacy: false,
      properties: [
        reference("constructor", id),
        data("message", { kind: "string", value: "" }),
        data("name", { kind: "string", value: name }),
        ...(base ? methodProperties("Error.prototype", [errorToString]) : []),
      ],
    },
    ...(base ? members("Error.prototype", [errorToString]) : []),
  ].map((row) => ({ ...row, heldWith: id }));
}
var NUMBER_CONSTANTS = [
  ["MAX_VALUE", Number.MAX_VALUE],
  ["MIN_VALUE", Number.MIN_VALUE],
  ["NaN", NaN],
  ["NEGATIVE_INFINITY", -Infinity],
  ["POSITIVE_INFINITY", Infinity],
  ["EPSILON", Number.EPSILON],
  ["MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER],
  ["MIN_SAFE_INTEGER", Number.MIN_SAFE_INTEGER],
];
var WRAPPER_MEMBERS = {
  String: {
    statics: [
      [STRING_FROM_CHAR_CODE, 1, ["ToUint16"]],
      ["fromCodePoint", 1, ["ToNumber", "IsIntegralNumber", "UTF16EncodeCodePoint"]],
      ["raw", 1, ["ToObject", "LengthOfArrayLike", "ToString"]],
    ],
    methods: [
      ["at", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["charAt", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["charCodeAt", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["codePointAt", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity", "CodePointAt"]],
      ["concat", 1, ["RequireObjectCoercible", "ToString"]],
      ["endsWith", 1, ["RequireObjectCoercible", "ToString", "IsRegExp", "ToIntegerOrInfinity"]],
      ["includes", 1, ["RequireObjectCoercible", "ToString", "IsRegExp", "ToIntegerOrInfinity", "StringIndexOf"]],
      ["indexOf", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity", "StringIndexOf"]],
      ["isWellFormed", 0, ["RequireObjectCoercible", "ToString", "IsStringWellFormedUnicode"]],
      [
        "lastIndexOf",
        1,
        ["RequireObjectCoercible", "ToString", "ToNumber", "ToIntegerOrInfinity", "StringLastIndexOf"],
      ],
      ["localeCompare", 1, ["RequireObjectCoercible", "ToString"]],
      ["match", 1, ["RequireObjectCoercible", "GetMethod", "ToString", "RegExpCreate", "Invoke"]],
      ["matchAll", 1, ["RequireObjectCoercible", "IsRegExp", "GetMethod", "ToString", "RegExpCreate", "Invoke"]],
      ["normalize", 0, ["RequireObjectCoercible", "ToString"]],
      ["padEnd", 1, ["RequireObjectCoercible", "StringPaddingBuiltinsImpl"]],
      ["padStart", 1, ["RequireObjectCoercible", "StringPaddingBuiltinsImpl"]],
      ["repeat", 1, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["replace", 2, ["RequireObjectCoercible", "GetMethod", "ToString", "StringIndexOf", "GetSubstitution"]],
      [
        "replaceAll",
        2,
        ["RequireObjectCoercible", "IsRegExp", "GetMethod", "ToString", "StringIndexOf", "GetSubstitution"],
      ],
      ["search", 1, ["RequireObjectCoercible", "GetMethod", "ToString", "RegExpCreate", "Invoke"]],
      ["slice", 2, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["split", 2, ["RequireObjectCoercible", "GetMethod", "ToString", "ToUint32", "CreateArrayFromList"]],
      ["startsWith", 1, ["RequireObjectCoercible", "ToString", "IsRegExp", "ToIntegerOrInfinity"]],
      ["substring", 2, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["toLocaleLowerCase", 0, ["RequireObjectCoercible", "ToString", "TransformCase"]],
      ["toLocaleUpperCase", 0, ["RequireObjectCoercible", "ToString", "TransformCase"]],
      ["toLowerCase", 0, ["RequireObjectCoercible", "ToString", "StringToCodePoints"]],
      ["toString", 0, ["ThisStringValue"]],
      ["toUpperCase", 0, ["RequireObjectCoercible", "ToString", "StringToCodePoints"]],
      ["toWellFormed", 0, ["RequireObjectCoercible", "ToString", "CodePointAt"]],
      ["trim", 0, ["TrimString"]],
      ["trimEnd", 0, ["TrimString"]],
      ["trimStart", 0, ["TrimString"]],
      ["valueOf", 0, ["ThisStringValue"]],
    ],
    legacy: [
      ["substr", 2, ["RequireObjectCoercible", "ToString", "ToIntegerOrInfinity"]],
      ["anchor", 1, ["CreateHTML"]],
      ["big", 0, ["CreateHTML"]],
      ["blink", 0, ["CreateHTML"]],
      ["bold", 0, ["CreateHTML"]],
      ["fixed", 0, ["CreateHTML"]],
      ["fontcolor", 1, ["CreateHTML"]],
      ["fontsize", 1, ["CreateHTML"]],
      ["italics", 0, ["CreateHTML"]],
      ["link", 1, ["CreateHTML"]],
      ["small", 0, ["CreateHTML"]],
      ["strike", 0, ["CreateHTML"]],
      ["sub", 0, ["CreateHTML"]],
      ["sup", 0, ["CreateHTML"]],
    ],
  },
  Number: {
    statics: [
      ["isFinite", 1, ["IsFinite"]],
      ["isInteger", 1, ["IsIntegralNumber"]],
      ["isNaN", 1, ["IsNaN"]],
      ["isSafeInteger", 1, ["IsIntegralNumber"]],
    ],
    methods: [
      ["toExponential", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError"]],
      ["toFixed", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError"]],
      ["toLocaleString", 0, ["ThisNumberValue"]],
      ["toPrecision", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError"]],
      ["toString", 1, ["ThisNumberValue", "ToIntegerOrInfinity", "RangeError", "Number::toString"]],
      ["valueOf", 0, ["ThisNumberValue"]],
    ],
    legacy: [],
  },
  Boolean: {
    statics: [],
    methods: [
      ["toString", 0, ["ThisBooleanValue"]],
      ["valueOf", 0, ["ThisBooleanValue"]],
    ],
    legacy: [],
  },
};
var arrayStatics = [
  ["from", 1, ["IsConstructor", "GetMethod", "CreateDataPropertyOrThrow"]],
  ["isArray", 1, ["IsArray"]],
  ["of", 0, ["IsConstructor", "CreateDataPropertyOrThrow"]],
];
var arrayMethods = [
  ["at", 1],
  ["concat", 1],
  ["copyWithin", 2],
  ["entries", 0],
  ["every", 1],
  ["fill", 1],
  ["filter", 1],
  ["find", 1],
  ["findIndex", 1],
  ["findLast", 1],
  ["findLastIndex", 1],
  ["flat", 0],
  ["flatMap", 1],
  ["forEach", 1],
  ["includes", 1],
  ["indexOf", 1],
  ["join", 1],
  ["keys", 0],
  ["lastIndexOf", 1],
  ["map", 1],
  ["pop", 0],
  ["push", 1],
  ["reduce", 1],
  ["reduceRight", 1],
  ["reverse", 0],
  ["shift", 0],
  ["slice", 2],
  ["some", 1],
  ["sort", 1],
  ["splice", 2],
  ["toLocaleString", 0],
  ["toReversed", 0],
  ["toSorted", 1],
  ["toSpliced", 2],
  ["toString", 0],
  ["unshift", 1],
  ["values", 0],
  ["with", 2],
].map(([name, length]) => [name, length, ["ToObject", "LengthOfArrayLike"]]);
var originalValueIntrinsics = [
  ...NATIVE_OBJECT_PROTOTYPE_METHODS.map((name) => realmMethodId("Object.prototype", name)),
  ...ES5_ERROR_CONSTRUCTORS.map((name) => `%${name}%`),
  realmMethodId("Error.prototype", errorToString[0]),
  ...NATIVE_WRAPPER_CONSTRUCTORS.map((name) => `%${name}%`),
  GLOBAL_OBJECT_ID,
  ...NATIVE_WRAPPER_CONSTRUCTORS.map((name) => `%${name}.prototype%`),
  ...NATIVE_WRAPPER_CONSTRUCTORS.flatMap((name) =>
    [...WRAPPER_MEMBERS[name].methods, ...WRAPPER_MEMBERS[name].legacy].map(([method]) =>
      realmMethodId(`${name}.prototype`, method),
    ),
  ),
  "%Array%",
  "%Array.prototype%",
  ...ARRAY_STATICS.map((name) => realmMethodId("Array", name)),
  ...arrayMethods.map(([method]) => realmMethodId("Array.prototype", method)),
  "%Object%",
  OBJECT_PROTOTYPE_ID,
  ...NATIVE_OBJECT_PROTOTYPE_CONVERSIONS.map((name) => realmMethodId("Object.prototype", name)),
  ...HELD_OBJECT_STATICS.map((name) => realmMethodId("Object", name)),
  "%Function%",
  functionPrototype,
  ...NATIVE_PROTOTYPE_METHODS["Function.prototype"].map((name) => realmMethodId("Function.prototype", name)),
  DATE_ID,
  DATE_PROTOTYPE_ID,
  ...DATE_TIME_METHODS.map((name) => realmMethodId("Date.prototype", name)),
  MATH_ID,
  ...REALM_MATH_ALGORITHMS.map((name) => realmMethodId("Math", name)),
  DATE_NOW_ID,
  DATE_UTC_ID,
  STRING_FROM_CHAR_CODE_ID,
  ...plainObjectIds(JSON_OBJECT),
  BIGINT_ID,
  BIGINT_PROTOTYPE_ID,
  ...BIGINT_PROTOTYPE_METHODS.map((name) => realmMethodId("BigInt.prototype", name)),
  REGEXP_ID,
  REGEXP_PROTOTYPE_ID,
  REGEXP_TEST_ID,
  REGEXP_EXEC_ID,
  ...plainObjectIds(CONSOLE),
  ...REGEXP_GETTER_IDS,
  ...KEYED_COLLECTIONS.flatMap((collection) => collectionRows(collection).map(({ id }) => id)),
  SYMBOL_ID,
  SYMBOL_PROTOTYPE_ID,
  ...SYMBOL_PROTOTYPE_METHODS.map((name) => realmMethodId("Symbol.prototype", name)),
  SYMBOL_DESCRIPTION_GETTER_ID,
  ...BUFFER_CONSTRUCTORS.flatMap((name) => [intrinsicId(name), `%${name}.prototype%`]),
  ...BUFFER_GETTER_IDS,
  ...DATA_VIEW_METHODS.map((name) => realmMethodId("DataView.prototype", name)),
  ...TYPED_ARRAY_ROW_IDS,
  ...plainObjectIds(REFLECT_OBJECT),
  ...GENERATOR_OBJECT_IDS,
  ...GENERATOR_METHOD_IDS,
  ...promiseRows().map(({ id }) => id),
];
var WRAPPER_PRIMITIVE_DATA = {
  String: "",
  Number: 0,
  Boolean: false,
};
var STRING_ITERATOR = callable(
  STRING_ITERATOR_ID,
  "[Symbol.iterator]",
  0,
  "String.prototype[@@iterator]",
  ["RequireObjectCoercible", "ToString", "CreateStringIterator"],
  [],
  false,
  "native",
);
var STRING_TRIM_ALIASES = [
  ["trimLeft", "trimStart"],
  ["trimRight", "trimEnd"],
];
var WRAPPER_REQUIRES = {
  String: ["ToString", "SymbolDescriptiveString", "StringCreate", "GetPrototypeFromConstructor"],
  Number: ["ToNumeric", "OrdinaryCreateFromConstructor"],
  Boolean: ["ToBoolean", "OrdinaryCreateFromConstructor"],
};
function wrapperRows(name) {
  const id = `%${name}%`,
    prototype = `%${name}.prototype%`,
    { statics, methods, legacy } = WRAPPER_MEMBERS[name];
  const numberData = (rows) =>
    name === "Number" ? rows.map(([key2, value]) => data(key2, { kind: "number", value }, false, false)) : [];
  const modelled2 = numberData(NUMBER_CONSTANTS);
  const ctor = callable(
    id,
    name,
    1,
    name,
    WRAPPER_REQUIRES[name],
    [...modelled2, ...methodProperties(name, statics), reference("prototype", prototype, false, false)],
    true,
    "native",
  );
  const identity = [
    "length",
    "name",
    ...modelled2.map((property) => property.key.value),
    ...(name === "String" ? [STRING_FROM_CHAR_CODE] : []),
    "prototype",
  ];
  return [
    { ...ctor, aliases: [id, name], identityOnly: identity },
    familyPrototype(name, { primitiveData: WRAPPER_PRIMITIVE_DATA[name] }, [
      // (#7561) §22.1.3: String.prototype is a String exotic object, so it owns StringCreate's `length` (0).
      ...(name === "String" ? [data("length", { kind: "number", value: 0 }, false, false)] : []),
      reference("constructor", id),
      ...methodProperties(`${name}.prototype`, methods),
      ...methodProperties(`${name}.prototype`, legacy).map(legacyProperty),
      ...(name === "String"
        ? STRING_TRIM_ALIASES.map(([alias, target2]) =>
            legacyProperty(reference(alias, realmMethodId("String.prototype", target2))),
          )
        : []),
    ]),
    ...members(name, statics),
    ...members(`${name}.prototype`, methods),
    ...members(`${name}.prototype`, legacy, true),
    ...(name === "String" ? [STRING_ITERATOR] : []),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function familyPrototype(name, exotic, properties) {
  const id = `%${name}.prototype%`;
  return {
    id,
    aliases: [id],
    prototype: objectPrototype,
    extensible: true,
    immutablePrototype: false,
    constructible: false,
    normativeOptional: false,
    legacy: false,
    ...exotic,
    properties,
  };
}
function familyConstructor(name, length, requires, statics = []) {
  const [id, prototype] = [intrinsicId(name), reference("prototype", `%${name}.prototype%`, false, false)];
  const initialName = name.slice(name.lastIndexOf(".") + 1);
  return {
    ...callable(
      id,
      initialName,
      length,
      name,
      requires,
      [prototype, ...methodProperties(name, statics)],
      true,
      "native",
    ),
    aliases: [id, name],
    identityOnly: ["length", "name", "prototype"],
  };
}
function arrayRows() {
  const id = "%Array%";
  const ctor = callable(
    id,
    "Array",
    1,
    "Array",
    ["ArrayCreate", "GetPrototypeFromConstructor", "CreateDataPropertyOrThrow"],
    [...methodProperties("Array", arrayStatics), reference("prototype", "%Array.prototype%", false, false)],
    true,
    "native",
  );
  return [
    { ...ctor, aliases: [id, "Array"], identityOnly: ["length", "name", ...ARRAY_STATICS, "prototype"] },
    familyPrototype("Array", { array: true }, [
      data("length", { kind: "number", value: 0 }, true, false),
      reference("constructor", id),
      ...methodProperties("Array.prototype", arrayMethods),
    ]),
    ...members("Array", arrayStatics),
    ...members("Array.prototype", arrayMethods),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
function dateRows() {
  const time = DATE_TIME_METHODS.map((name) =>
    name === "setTime" ? [name, 1, ["ThisTimeValue", "ToNumber", "TimeClip"]] : [name, 0, ["ThisTimeValue"]],
  );
  const other = [
    ...[
      "getDate",
      "getDay",
      "getFullYear",
      "getHours",
      "getMilliseconds",
      "getMinutes",
      "getMonth",
      "getSeconds",
      "getTimezoneOffset",
      "getUTCDate",
      "getUTCDay",
      "getUTCFullYear",
      "getUTCHours",
      "getUTCMilliseconds",
      "getUTCMinutes",
      "getUTCMonth",
      "getUTCSeconds",
      "toDateString",
      "toISOString",
      "toLocaleDateString",
      "toLocaleString",
      "toLocaleTimeString",
      "toString",
      "toTimeString",
      "toUTCString",
      "toTemporalInstant",
    ].map((name) => [name, 0, ["ThisTimeValue"]]),
    ...["setDate", "setMilliseconds", "setUTCDate", "setUTCMilliseconds"].map((name) => [
      name,
      1,
      ["ThisTimeValue", "ToNumber", "TimeClip"],
    ]),
    ...["setMonth", "setSeconds", "setUTCMonth", "setUTCSeconds"].map((name) => [
      name,
      2,
      ["ThisTimeValue", "ToNumber", "TimeClip"],
    ]),
    ...["setFullYear", "setMinutes", "setUTCFullYear", "setUTCMinutes"].map((name) => [
      name,
      3,
      ["ThisTimeValue", "ToNumber", "TimeClip"],
    ]),
    ["setHours", 4, ["ThisTimeValue", "ToNumber", "TimeClip"]],
    ["setUTCHours", 4, ["ThisTimeValue", "ToNumber", "TimeClip"]],
    ["toJSON", 1, ["ToObject", "ToPrimitive", "Invoke"]],
  ];
  const statics = [
    [DATE_NOW_METHOD, 0, ["CurrentTime"]],
    [DATE_PARSE_METHOD, 1, ["ToString", "ParseDateTime"]],
    [DATE_UTC_METHOD, DATE_UTC_DEFAULTS.length, ["ToNumber", "MakeDay", "MakeTime", "TimeClip"]],
  ];
  const legacy = [
    ["getYear", 0, ["ThisTimeValue"]],
    ["setYear", 1, ["ThisTimeValue", "ToNumber", "TimeClip"]],
  ];
  const prototype = familyPrototype("Date", {}, [
    reference("constructor", DATE_ID),
    ...methodProperties("Date.prototype", [...time, ...other]),
    ...methodProperties("Date.prototype", legacy).map(legacyProperty),
    legacyProperty(reference("toGMTString", realmMethodId("Date.prototype", "toUTCString"))),
  ]);
  const keys = prototype.properties.map(({ key: key2 }) => key2.value);
  return [
    {
      ...familyConstructor("Date", 7, ["TimeClip"], statics),
      knownStringShape: true,
      identityOnly: ["length", "name", "prototype", DATE_NOW_METHOD, DATE_UTC_METHOD, DATE_PARSE_METHOD],
    },
    {
      ...prototype,
      knownStringShape: true,
      // Every initial string key is known, while @@toPrimitive is still unmodelled.
      identityOnly: keys,
      initialStringKeys: keys,
    },
    ...members("Date", statics),
    ...members("Date.prototype", time),
    ...members("Date.prototype", other),
    ...members("Date.prototype", legacy, true),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function familyRows(name, length, requires, statics, methods, getters = []) {
  const [id, prototype] = [`%${name}%`, `${name}.prototype`];
  return [
    familyConstructor(name, length, requires, statics),
    familyPrototype(name, {}, [
      reference("constructor", id),
      ...methodProperties(prototype, methods),
      ...getters.map(([getter, getterId]) => accessor(getter, getterId)),
      toStringTag(name),
    ]),
    ...members(name, statics),
    ...members(prototype, methods),
    ...getters.map(([getter, getterId, needs]) =>
      callable(getterId, `get ${getter}`, 0, `get ${prototype}.${getter}`, needs, [], false, "native"),
    ),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function intlRows() {
  const modelled2 = INTL_SERVICES.map(({ name }) => name);
  const namespace = plainObjectRows({
    name: INTL_NAMESPACE,
    methods: [],
    constants: INTL_SERVICES.map(({ name }) => reference(name, intrinsicId(intlServicePath(name)))),
    identityOnly: modelled2,
    initialStringKeys: INTL_KEYS,
    tagged: true,
  });
  const services = INTL_SERVICES.flatMap((service) => {
    const getter = [service.bound, intlBoundGetterId(service), ["RequireInternalSlot", "BoundFunctionCreate"]];
    const [ctor, prototype, ...rows] = familyRows(
      intlServicePath(service.name),
      INTL_SERVICE_LENGTH,
      INTL_SERVICE_REQUIRES,
      INTL_SERVICE_STATICS,
      service.methods,
      [getter],
    );
    const keys = prototype.properties.flatMap(({ key: key2 }) => (key2.kind === "string" ? [key2.value] : []));
    return [
      { ...ctor, identityOnly: [...ctor.identityOnly, ...INTL_SERVICE_STATICS.map(([key2]) => key2)] },
      service.unmodelled.length === 0
        ? prototype
        : { ...prototype, identityOnly: keys, initialStringKeys: [...keys, ...service.unmodelled] },
      ...rows,
    ];
  });
  return [...namespace, ...services].map((row) => ({
    ...row,
    heldWith: INTL_ID,
    ...(row.callable && { callable: { ...row.callable, implementation: "unavailable" } }),
  }));
}
function promiseRows() {
  const [ctor, ...rows] = familyRows(...PROMISE_FAMILY);
  const abstract = Object.entries(PROMISE_ABSTRACT_FUNCTIONS).map(([kind, { id, length }]) => ({
    ...callable(id, kind, length, `Promise ${kind} functions`, [], [], false, "native"),
    heldWith: id,
  }));
  return [{ ...ctor, identityOnly: [...ctor.identityOnly, ...NATIVE_PROMISE_STATICS] }, ...rows, ...abstract];
}
var bigintRows = () =>
  familyRows(
    "BigInt",
    1,
    ["ToPrimitive", "NumberToBigInt", "ToBigInt"],
    [
      ["asIntN", 2, ["ToIndex", "ToBigInt"]],
      ["asUintN", 2, ["ToIndex", "ToBigInt"]],
    ],
    [
      ["toLocaleString", 0, ["ThisBigIntValue"]],
      ["toString", 0, ["ThisBigIntValue", "ToIntegerOrInfinity", "RangeError", "BigInt::toString"]],
      ["valueOf", 0, ["ThisBigIntValue"]],
    ],
  );
var SYMBOL_VALUE_KEYS = [
  "asyncIterator",
  "hasInstance",
  "isConcatSpreadable",
  "iterator",
  "match",
  "matchAll",
  "replace",
  "search",
  "species",
  "split",
  "toPrimitive",
  "toStringTag",
  "unscopables",
  "dispose",
  "asyncDispose",
];
function symbolRows() {
  const [ctor, ...rows] = familyRows(
    "Symbol",
    0,
    ["ToString"],
    [
      ["for", 1, ["ToString", "GlobalSymbolRegistry"]],
      ["keyFor", 1, ["GlobalSymbolRegistry"]],
    ],
    [
      ["toString", 0, ["ThisSymbolValue", "SymbolDescriptiveString"]],
      ["valueOf", 0, ["ThisSymbolValue"]],
    ],
    [["description", SYMBOL_DESCRIPTION_GETTER_ID, ["ThisSymbolValue"]]],
  );
  const { identityOnly: _whole, ...symbol } = ctor;
  const constants = SYMBOL_VALUE_KEYS.map((name) =>
    data(name, { kind: "well-known-symbol", id: WELL_KNOWN_SYMBOL_IDS[name] }, false, false),
  );
  return [{ ...symbol, properties: [...symbol.properties, ...constants] }, ...rows];
}
function regexpRows() {
  const { identityOnly: _whole, ...ctor } = familyConstructor("RegExp", 2, ["RegExpAlloc", "RegExpInitialize"]);
  const legacy = REGEXP_LEGACY_STATICS.map(([name, settable]) =>
    accessor(name, regexpLegacyId("get", name), settable ? regexpLegacyId("set", name) : void 0),
  );
  const keys = ["constructor", ...regexpMethods.map(([name]) => name), ...REGEXP_ACCESSORS];
  return [
    { ...ctor, properties: [...ctor.properties, ...legacy] },
    ...REGEXP_LEGACY_STATICS.flatMap(([name, settable]) => [
      callable(regexpLegacyId("get", name), `get ${name}`, 0, `get RegExp.${name}`, ["GetLegacyRegExpStaticProperty"]),
      ...(settable
        ? [
            callable(regexpLegacyId("set", name), `set ${name}`, 1, `set RegExp.${name}`, [
              "SetLegacyRegExpStaticProperty",
            ]),
          ]
        : []),
    ]),
    {
      ...familyPrototype("RegExp", {}, [
        reference("constructor", REGEXP_ID),
        ...methodProperties("RegExp.prototype", regexpMethods),
        ...REGEXP_ACCESSORS.map((name) => accessor(name, regexpGetterId(name))),
      ]),
      identityOnly: keys,
      // (#7807) §22.2.6 and B.2.4 (`compile`): a string key outside this set is no own property, so a read of it
      // (`hasOwnProperty`) follows the real [[Prototype]] link to %Object.prototype%.
      initialStringKeys: [...keys, "compile"],
      // The IR answers `exec`, `constructor` and the flags without reading them (#7826 `ownProtocol`).
      guarded: ["constructor", REGEXP_EXEC_METHOD, ...REGEXP_ACCESSORS],
    },
    ...members("RegExp.prototype", regexpMethods),
    ...REGEXP_ACCESSORS.map((name) =>
      callable(
        regexpGetterId(name),
        `get ${name}`,
        0,
        `get RegExp.prototype.${name}`,
        name === "flags" ? ["Get", "ToBoolean"] : name === "source" ? ["EscapeRegExpPattern"] : ["RegExpHasFlag"],
        [],
        false,
        "native",
      ),
    ),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function collectionRows({ name, weak, members: list, aliases = [] }) {
  const [id, parent] = [intrinsicId(name), `${name}.prototype`];
  const methods = list.map(([member, length]) => [member, length, [`RequireInternalSlot:${name}Data`]]);
  const size = weak ? [] : [collectionSizeGetterId(name)];
  return [
    familyConstructor(name, 0, ["OrdinaryCreateFromConstructor", "GetIterator", "Call"]),
    familyPrototype(name, {}, [
      reference("constructor", id),
      ...methodProperties(parent, methods),
      ...aliases.map(([alias, target2]) => reference(alias, realmMethodId(parent, target2))),
      ...size.map((getter) => accessor("size", getter)),
      toStringTag(name),
    ]),
    ...members(parent, methods),
    ...size.map((getter) => callable(getter, "get size", 0, `get ${parent}.size`, [], [], false, "native")),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function proxyRows() {
  const statics = methodProperties("Proxy", PROXY_STATICS);
  return [
    {
      ...callable(PROXY_ID, "Proxy", PROXY_LENGTH, "Proxy", ["ProxyCreate"], statics, true, "native"),
      aliases: [PROXY_ID, "Proxy"],
      identityOnly: ["length", "name", ...PROXY_STATICS.map(([name]) => name)],
    },
    ...members("Proxy", PROXY_STATICS),
  ].map((row) => ({ ...row, heldWith: PROXY_ID }));
}
function dynamicFunctionConstructor(id, name, prototype) {
  return callable(
    id,
    name,
    1,
    "CreateDynamicFunction",
    ["HostEnsureCanCompileStrings", "ParseText", "OrdinaryFunctionCreate", "MakeConstructor"],
    [reference("prototype", prototype, false, false)],
    true,
    "native",
  );
}
var ordinaryObject = (id, prototype, properties, initialStringKeys) => ({
  id,
  aliases: [id],
  prototype,
  extensible: true,
  immutablePrototype: false,
  constructible: false,
  normativeOptional: false,
  legacy: false,
  properties,
  initialStringKeys,
});
function generatorRows() {
  const methods = GENERATOR_METHODS.map((name) => [name, 1, ["GeneratorValidate", "GeneratorResume"]]);
  const helpers = ITERATOR_HELPERS.map((name) => [name, name === "toArray" ? 0 : 1, ["GetIteratorDirect"]]);
  const iteratorAccessor = (name) => accessor(name, iteratorAccessorId("get", name), iteratorAccessorId("set", name));
  return [
    ordinaryObject(
      ITERATOR_PROTOTYPE_ID,
      objectPrototype,
      [
        iteratorAccessor("constructor"),
        ...methodProperties("IteratorPrototype", helpers),
        symbolKeyed(iteratorAccessor("Symbol.toStringTag"), "Symbol.toStringTag"),
      ],
      ["constructor", ...ITERATOR_HELPERS],
    ),
    ...members("IteratorPrototype", helpers),
    ...ITERATOR_PROTOTYPE_ACCESSORS.flatMap(([name, spelled]) => [
      callable(iteratorAccessorId("get", name), `get ${spelled}`, 0, `get %IteratorPrototype%.${name}`, ["%Iterator%"]),
      callable(iteratorAccessorId("set", name), `set ${spelled}`, 1, `set %IteratorPrototype%.${name}`, [
        "SetterThatIgnoresPrototypeProperties",
      ]),
    ]),
    // (#8138) Every own key is listed (§27.3.3). Where the realm does not hold its `constructor`, %GeneratorFunction%,
    // the key stays in `initialStringKeys`: the kernel aborts a read of it (a partial shape's hidden key), never a miss.
    {
      ...ordinaryObject(
        GENERATOR_FUNCTION_PROTOTYPE_ID,
        functionPrototype,
        [
          reference("prototype", GENERATOR_PROTOTYPE_ID, false),
          reference("constructor", GENERATOR_FUNCTION_ID, false),
          toStringTag("GeneratorFunction"),
        ],
        ["prototype", "constructor"],
      ),
      identityOnly: ["prototype", "constructor"],
      listsEveryOwnKey: true,
    },
    // (#8138) Not identity-only, so a walk over its own keys (`verifyProperty`'s) is exact; %Function%'s row lists its
    // own keys whole too, but stays identity-only so that no ES5 program's output changes.
    {
      ...dynamicFunctionConstructor(GENERATOR_FUNCTION_ID, "GeneratorFunction", GENERATOR_FUNCTION_PROTOTYPE_ID),
      prototype: "%Function%",
    },
    ordinaryObject(
      GENERATOR_PROTOTYPE_ID,
      ITERATOR_PROTOTYPE_ID,
      [
        reference("constructor", GENERATOR_FUNCTION_PROTOTYPE_ID, false),
        ...methodProperties("GeneratorPrototype", methods),
        toStringTag("Generator"),
      ],
      ["constructor", ...GENERATOR_METHODS],
    ),
    ...members("GeneratorPrototype", methods),
    callable(
      ITERATOR_PROTOTYPE_ITERATOR_ID,
      "[Symbol.iterator]",
      0,
      "%IteratorPrototype%[@@iterator]",
      [],
      [],
      false,
      "native",
    ),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function iteratorObjectRows(kind) {
  const { prototype, tag } = ITERATOR_OBJECTS[kind];
  const requires = ["RequireInternalSlot", ...(kind === "Array" ? ["TypedArrayLength"] : []), "CreateIterResultObject"];
  const next2 = ITERATOR_OBJECT_METHODS.map((name) => [name, 0, requires]);
  return [
    ordinaryObject(
      iteratorPrototypeId(kind),
      ITERATOR_PROTOTYPE_ID,
      [...methodProperties(prototype, next2), toStringTag(tag)],
      ITERATOR_OBJECT_METHODS,
    ),
    ...members(prototype, next2),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
function bufferRows(owner, { length, requires, statics = [], aliases }, methods = []) {
  const ctor = familyConstructor(owner, length, requires, statics);
  const prototype = [
    reference("constructor", intrinsicId(owner)),
    ...BUFFER_ACCESSORS[owner].map((name) => {
      const property = accessor(name, bufferGetterId(owner, name));
      return name === "Symbol.toStringTag" ? symbolKeyed(property, name) : property;
    }),
    ...methodProperties(`${owner}.prototype`, methods),
    ...(owner === "TypedArray" ? [] : [toStringTag(owner)]),
    ...(owner === "TypedArray" ? [reference("toString", realmMethodId("Array.prototype", "toString"))] : []),
  ];
  const keys = prototype.flatMap(({ key: key2 }) => (key2.kind === "string" ? [key2.value] : []));
  return [
    {
      ...ctor,
      aliases: aliases ?? ctor.aliases,
      identityOnly: [...ctor.identityOnly, ...statics.map(([name]) => name)],
    },
    {
      ...familyPrototype(owner, {}, prototype),
      identityOnly: keys,
      initialStringKeys: [...keys, ...BUFFER_UNMODELLED[owner]],
    },
    ...BUFFER_ACCESSORS[owner].map((accessorName) =>
      callable(
        bufferGetterId(owner, accessorName),
        accessorName === "Symbol.toStringTag" ? "get [Symbol.toStringTag]" : `get ${accessorName}`,
        0,
        `get ${owner}.prototype.${accessorName}`,
        accessorName === "Symbol.toStringTag" ? [] : ["RequireInternalSlot"],
        [],
        false,
        "native",
      ),
    ),
    ...members(`${owner}.prototype`, methods),
    ...members(owner, statics),
  ].map((row) => ({ ...row, heldWith: row.id }));
}
var typedArrayStatics = TYPED_ARRAY_STATICS.map((name) => [
  name,
  TYPED_ARRAY_STATIC_LENGTHS[name],
  ["IsConstructor", "TypedArrayCreate"],
]);
var typedArrayRows = () => [
  ...bufferRows(
    "TypedArray",
    { length: 0, requires: ["ThrowTypeError"], statics: typedArrayStatics, aliases: [TYPED_ARRAY_ID] },
    TYPED_ARRAY_METHODS.map((name) => [name, TYPED_ARRAY_METHOD_LENGTHS[name], ["ValidateTypedArray"]]),
  ),
  ...TYPED_ARRAY_ELEMENTS.flatMap((element) => {
    const name = `${element}Array`;
    const size = data("BYTES_PER_ELEMENT", { kind: "number", value: ELEMENT_SIZE[element] }, false, false);
    const [id, prototype] = [intrinsicId(name), reference("prototype", `%${name}.prototype%`, false, false)];
    const requires = ["AllocateTypedArray", "ToIndex", "IsDetachedBuffer"];
    const ctor = callable(id, name, 3, name, requires, [prototype, size], true, "native");
    return [
      { ...ctor, aliases: [id, name], prototype: TYPED_ARRAY_ID },
      {
        ...familyPrototype(name, {}, [reference("constructor", intrinsicId(name)), size]),
        prototype: TYPED_ARRAY_PROTOTYPE_ID,
      },
    ].map((row) => ({ ...row, heldWith: row.id }));
  }),
];
function catalog() {
  const rows = withSymbolKeys([
    {
      id: objectPrototype,
      aliases: [objectPrototype, "Object.prototype"],
      prototype: null,
      extensible: true,
      immutablePrototype: true,
      constructible: false,
      normativeOptional: false,
      legacy: false,
      properties: [
        reference("constructor", "%Object%"),
        ...methodProperties("Object.prototype", objectMethods),
        {
          ...accessor("__proto__", "%get Object.prototype.__proto__%", "%set Object.prototype.__proto__%"),
          normativeOptional: true,
          legacy: true,
        },
        ...methodProperties("Object.prototype", legacyMethods).map(legacyProperty),
      ],
    },
    callable(
      functionPrototype,
      "",
      0,
      "Function.prototype",
      [],
      [
        ...methodProperties("Function.prototype", functionMethods.slice(0, 3)),
        reference("constructor", "%Function%"),
        ...methodProperties("Function.prototype", functionMethods.slice(3)),
        {
          ...reference("", "%Function.prototype[@@hasInstance]%", false, false),
          key: { kind: "symbol", value: "Symbol.hasInstance" },
        },
        accessor("caller", throwTypeError, throwTypeError),
        accessor("arguments", throwTypeError, throwTypeError),
      ],
      false,
      "function-prototype",
    ),
    callable(throwTypeError, "", 0, "ThrowTypeError", ["TypeError"], [], false, "throw-type-error"),
    // A folded Object static skips lookup. Only a source program with no such fold may mutate these properties.
    {
      ...callable(
        "%Object%",
        "Object",
        1,
        "Object",
        ["OrdinaryCreateFromConstructor", "ToObject"],
        [
          ...methodProperties("Object", objectStatics.slice(0, 20)),
          reference("prototype", objectPrototype, false, false),
          ...methodProperties("Object", objectStatics.slice(20)),
        ],
        true,
        "native",
      ),
      identityOnly: ["length", "name", "prototype", ...OBJECT_STATIC_NAMES],
      fixed: HELD_OBJECT_STATICS,
      heldWith: "%Object%",
    },
    {
      ...dynamicFunctionConstructor("%Function%", "Function", functionPrototype),
      identityOnly: ["length", "name", "prototype"],
    },
    ...members("Object", objectStatics),
    ...members("Object.prototype", objectMethods).map((row) =>
      NATIVE_OBJECT_PROTOTYPE_CONVERSIONS.includes(row.callable.initialName) ? { ...row, heldWith: row.id } : row,
    ),
    callable(
      "%get Object.prototype.__proto__%",
      "get __proto__",
      0,
      "get Object.prototype.__proto__",
      ["ToObject", "GetPrototypeOf"],
      [],
      false,
      "unavailable",
      true,
    ),
    callable(
      "%set Object.prototype.__proto__%",
      "set __proto__",
      1,
      "set Object.prototype.__proto__",
      ["RequireObjectCoercible", "SetPrototypeOf"],
      [],
      false,
      "unavailable",
      true,
    ),
    ...members("Object.prototype", legacyMethods, true),
    ...members("Function.prototype", functionMethods),
    callable("%Function.prototype[@@hasInstance]%", "[Symbol.hasInstance]", 1, "OrdinaryHasInstance", [
      "OrdinaryHasInstance",
    ]),
    ...NATIVE_ERROR_CONSTRUCTORS.flatMap(errorRows),
    ...NATIVE_WRAPPER_CONSTRUCTORS.flatMap(wrapperRows),
    globalObjectRow,
    ...arrayRows(),
    ...dateRows(),
    ...[MATH, CONSOLE, JSON_OBJECT, REFLECT_OBJECT].flatMap(plainObjectRows),
    ...bigintRows(),
    ...symbolRows(),
    ...promiseRows(),
    ...regexpRows(),
    ...KEYED_COLLECTIONS.flatMap(collectionRows),
    ...generatorRows(),
    ...ITERATOR_OBJECT_KINDS.flatMap(iteratorObjectRows),
    ...proxyRows(),
    ...bufferRows(
      "ArrayBuffer",
      { length: 1, requires: ["ToIndex", "AllocateArrayBuffer"], statics: ARRAY_BUFFER_STATICS },
      [["slice", 2, ["SpeciesConstructor", "ToNumber"]]],
    ),
    ...bufferRows(
      "DataView",
      { length: 1, requires: ["RequireInternalSlot", "ToIndex", "OrdinaryCreateFromConstructor"] },
      DATA_VIEW_METHOD_ROWS,
    ),
    ...typedArrayRows(),
    ...SPECIES_CONSTRUCTORS.map(speciesGetterRow),
    // (#8136) Last, so no earlier row moves.
    ...intlRows(),
  ]);
  return rows.map((row) => ({
    ...row,
    aliases: [
      .../* @__PURE__ */ new Set([
        ...row.aliases,
        ...(row.id === "%Object%" ? ["Object"] : row.id === "%Function%" ? ["Function"] : []),
        ...rows.flatMap((parent) =>
          parent.properties.flatMap((property) => {
            const { kind, value } = property.key;
            const path =
              parent.id.slice(1, -1) + (kind === "string" ? "." + value : `[@@${value.slice("Symbol.".length)}]`);
            return property.kind === "data"
              ? property.value.kind === "intrinsic" && property.value.id === row.id
                ? [path]
                : []
              : [
                  ...(property.get === row.id ? [path + ".get"] : []),
                  ...(property.set === row.id ? [path + ".set"] : []),
                ];
          }),
        ),
      ]),
    ],
  }));
}
var NATIVE_REALM_CATALOG = freeze({
  version: "ecma262-2026:Object+Function+Error+Wrappers+Array+Date:v8",
  intrinsics: catalog(),
  bootstrap: [functionPrototype, throwTypeError],
  remaining: [
    "complete intrinsic descriptor population",
    "immutable Object.prototype",
    "heterogeneous prototype storage",
    "heterogeneous Get/Has/Set",
    "mixed source/builtin/bound invocation",
    "CreateDynamicFunction",
    "public ordinary-object providers",
    "public Number(value) provider",
    "other ECMAScript intrinsic families",
  ],
});
var MATH_OWN_PROPERTIES_SELECTOR = originalValueIntrinsics.length;
var NATIVE_INTRINSIC_SELECTORS = Object.freeze([
  ...originalValueIntrinsics,
  MATH_ID,
  ...NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id, callable: callable2 }) =>
    callable2 &&
    (id.startsWith("%Date.prototype.") || id.startsWith("%RegExp.prototype.")) &&
    !originalValueIntrinsics.includes(id)
      ? [id]
      : [],
  ),
  ...NATIVE_REALM_CATALOG.intrinsics.flatMap(({ id, callable: callable2 }) =>
    callable2 &&
    (id.startsWith("%Math.") || (id.startsWith("%Object.") && !id.startsWith("%Object.prototype."))) &&
    !originalValueIntrinsics.includes(id)
      ? [id]
      : [],
  ),
  "%Object%",
  // (#8039) Appended past the second Object selector, so no earlier selector moves.
  ...proxyRows().map(({ id }) => id),
  // (#8096) Not with the ES5 Error constructors: appended, so no earlier selector moves.
  "%AggregateError%",
  // (#8108) Appended, so no earlier selector moves.
  ...SPECIES_CONSTRUCTORS.map(speciesGetterId),
  // (#8114) Appended, so no earlier selector moves.
  ARRAY_ITERATOR_PROTOTYPE_ID,
  ARRAY_ITERATOR_NEXT_ID,
  // (#8119) Appended, so no earlier selector moves.
  ITERATOR_PROTOTYPE_ITERATOR_ID,
  // (#8121) Appended, so no earlier selector moves.
  ...ITERATOR_HELPER_IDS,
  ...ITERATOR_PROTOTYPE_ACCESSOR_IDS,
  // (#8126) Appended, so no earlier selector moves.
  ...COLLECTION_ITERATOR_KINDS.flatMap((kind) => [iteratorPrototypeId(kind), iteratorNextId(kind)]),
  // (#8129) Appended, so no earlier selector moves.
  iteratorPrototypeId("String"),
  iteratorNextId("String"),
  STRING_ITERATOR_ID,
  // (#8130) Appended, so no earlier selector moves.
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  // (#8138) Appended, so no earlier selector moves.
  GENERATOR_FUNCTION_ID,
  // (#8136) Appended, so no earlier selector moves.
  ...intlRows().map(({ id }) => id),
  // (#8150) Appended, so no earlier selector moves.
  ...REGEXP_LEGACY_STATIC_IDS,
  // (#8154) Appended, so no earlier selector moves.
  realmMethodId("Date", DATE_PARSE_METHOD),
  // (#8168) Appended, so no earlier selector moves.
  realmMethodId("ArrayBuffer", ARRAY_BUFFER_IS_VIEW),
  // (#8205) Append the registry methods without moving an existing selector.
  ...SYMBOL_STATICS.map((name) => realmMethodId("Symbol", name)),
  realmMethodId("ArrayBuffer.prototype", "slice"),
]);
var MUTABLE_OBJECT_SELECTOR = NATIVE_INTRINSIC_SELECTORS.lastIndexOf("%Object%");
var NATIVE_VALUE_INTRINSICS = Object.freeze([...new Set(NATIVE_INTRINSIC_SELECTORS)]);
var PARTIAL_CONSTRUCTORS = new Map(
  NATIVE_REALM_CATALOG.intrinsics
    .filter((row) => row.identityOnly && row.callable && row.constructible)
    .map((row) => [row.id, row]),
);
function modelled(row) {
  const { identityOnly } = row;
  return identityOnly
    ? freeze({
        ...row,
        properties: row.properties.filter(
          ({ key: key2 }) => key2.kind === "symbol" || identityOnly.includes(key2.value),
        ),
      })
    : row;
}
var MODELLED_ROWS = new Map(NATIVE_REALM_CATALOG.intrinsics.map((row) => [row.id, modelled(row)]));

// src/runtime/wasmgc/values/object-layouts.ts
var PROP_ENTRY_FIELD = Object.freeze({ key: 0, value: 1, flags: 2, seq: 3, get: 4, set: 5 });
var OBJECT_FIELD = Object.freeze({
  proto: 0,
  props: 1,
  count: 2,
  tombstones: 3,
  flags: 4,
  nextSeq: 5,
});

// src/runtime/wasmgc/values/ordinary-object-descriptor-common.ts
var ORDINARY_OBJECT_DESCRIPTOR_ENCODING = Object.freeze({
  writable: 1,
  enumerable: 2,
  configurable: 4,
  accessor: 8,
  tombstone: 128,
  nonExtensible: 1,
  sealed: 2,
  frozen: 4,
  nullPrototype: 128,
  errorData: REALM_BRAND.error,
  arrayExotic: REALM_BRAND.array,
  noneHeap: -18,
  writableSpecified: DESCRIPTOR_WORD.writableSpecified,
  enumerableSpecified: DESCRIPTOR_WORD.enumerableSpecified,
  configurableSpecified: DESCRIPTOR_WORD.configurableSpecified,
  hasValue: DESCRIPTOR_WORD.hasValue,
  getterSpecified: DESCRIPTOR_WORD.getterSpecified,
  setterSpecified: DESCRIPTOR_WORD.setterSpecified,
});
function maskOwnDataEntryFlags(entryTypeIdx, entry, writable = false) {
  const { accessor: accessor2, tombstone, writable: writableBit } = ORDINARY_OBJECT_DESCRIPTOR_ENCODING;
  return [
    { op: "local.get", index: entry },
    { op: "struct.get", typeIdx: entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.flags },
    { op: "i32.const", value: accessor2 | tombstone | (writable ? writableBit : 0) },
    { op: "i32.and" },
  ];
}

// src/backend/wasmgc/program/own-layout-read.ts
function descriptorUse(ops, start, entry) {
  const [save, load, nil3, absent, again, flags, mask, and, bits, ne, reject2] = ops.slice(start, start + 11);
  if (
    save?.op !== "local.set" ||
    load?.op !== "local.get" ||
    load.index !== save.index ||
    nil3?.op !== "ref.is_null" ||
    absent?.op !== "br_if" ||
    again?.op !== "local.get" ||
    again.index !== save.index ||
    flags?.op !== "struct.get" ||
    flags.typeIdx !== entry ||
    flags.fieldIdx !== PROP_ENTRY_FIELD.flags ||
    mask?.op !== "i32.const" ||
    !(mask.value & ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone) ||
    and?.op !== "i32.and" ||
    bits?.op !== "i32.const" ||
    bits.value & ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone ||
    ne?.op !== "i32.ne" ||
    reject2?.op !== "br_if"
  )
    return;
  return {
    save,
    check: [flags, mask, and, bits, ne],
    slow: ops.slice(start, start + 11).map((o) => (o.op === "br_if" ? { ...o, depth: o.depth + 1 } : o)),
  };
}
function readOwnLayout(base, slots2, lookup2, slot, view, cell, reuse, fallback, use) {
  const empty8 = { kind: "empty" };
  const miss10 = { op: "br_if", depth: 0 };
  const init = reuse
    ? []
    : [
        { op: "ref.null", typeIdx: slots2.propMap },
        localSet(view),
        base,
        { op: "ref.test", typeIdx: lookup2.receiver },
        { op: "i32.eqz" },
        miss10,
        base,
        { op: "ref.cast", typeIdx: lookup2.receiver },
        { op: "struct.get", typeIdx: lookup2.receiver, fieldIdx: lookup2.resolved },
        localSet(view),
      ];
  const check = use
    ? [miss10, localGet(cell), ...use.check, miss10, localGet(cell), use.save]
    : [
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: empty8,
          then: [
            localGet(cell),
            { op: "struct.get", typeIdx: slots2.propEntry, fieldIdx: PROP_ENTRY_FIELD.flags },
            i32Const(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone),
            { op: "i32.and" },
            { op: "br_if", depth: 1 },
          ],
        },
        localGet(cell),
      ];
  return {
    op: "block",
    blockType: use ? empty8 : { kind: "val", type: { kind: "ref_null", typeIdx: slots2.propEntry } },
    body: [
      {
        op: "block",
        blockType: empty8,
        body: [
          ...init,
          localGet(view),
          { op: "ref.is_null" },
          miss10,
          localGet(view),
          i32Const(slot),
          { op: "array.get", typeIdx: slots2.propMap },
          localTee(cell),
          { op: "ref.is_null" },
          ...check,
          { op: "br", depth: 1 },
        ],
      },
      ...fallback,
      ...(use?.slow ?? []),
    ],
  };
}

// src/backend/wasmgc/program/literal-property-key.ts
function literalPropertyKey(global4, hashedString) {
  const make = global4?.init.at(-1);
  return !global4?.mutable && make?.op === "struct.new" && make.typeIdx === hashedString;
}

// src/backend/wasmgc/program/module-field-reads.ts
function moduleOwner(ops, i) {
  const base = ops[i];
  if (base?.op === "global.get") return base.index;
  if (base?.op !== "local.get") return;
  let at = i - 1;
  while (ops[at]?.op === "local.get" || ops[at]?.op === "global.get") at--;
  const save = ops[at],
    source = ops[at - 1];
  if (save?.op === "local.set" && save.index === base.index && source?.op === "global.get") return source.index;
}
function specializeModuleFields(mod, slots2, fused, children, bodies) {
  if (mod.imports.length) return mod;
  const external = new Set(mod.exports.flatMap((e) => (e.desc.kind === "global" ? [e.desc.index] : [])));
  const roots = /* @__PURE__ */ new Map();
  const sites = /* @__PURE__ */ new WeakMap();
  const affected = /* @__PURE__ */ new Set();
  const writes = /* @__PURE__ */ new Map();
  for (const [index, fn] of mod.functions.entries()) {
    let scan2 = function (ops) {
      if (seen.has(ops)) return;
      seen.add(ops);
      for (const [i, op] of ops.entries()) {
        walkChildren(op, scan2);
        if (op.op === "global.set") {
          let writers = writes.get(op.index);
          if (!writers) writes.set(op.index, (writers = /* @__PURE__ */ new Set()));
          writers.add(index);
        }
        if (op.op !== "call" || physicalFunctionIndex(mod, op.funcIdx) !== fused) continue;
        const key2 = ops[i - 2];
        if (key2?.op !== "global.get" || ops[i - 1]?.op !== "i32.const") continue;
        if (!literalPropertyKey(mod.globals[key2.index], slots2.hashedString)) continue;
        const owner = moduleOwner(ops, i - 3);
        if (owner === void 0 || external.has(owner) || !mod.globals[owner]?.mutable) continue;
        let root = roots.get(owner);
        if (!root) roots.set(owner, (root = { reads: 0, keys: /* @__PURE__ */ new Map(), start: 0 }));
        root.reads++;
        root.keys.set(key2.index, 0);
        let reads2 = sites.get(ops);
        if (!reads2) sites.set(ops, (reads2 = /* @__PURE__ */ new Map()));
        reads2.set(i - 3, root);
        affected.add(index);
      }
    };
    var scan = scan2;
    const seen = /* @__PURE__ */ new WeakSet();
    scan2(fn.body);
  }
  let length = 0;
  for (const [owner, root] of roots) {
    if (root.reads < 8 || length + root.keys.size > 384) {
      root.keys.clear();
      roots.delete(owner);
      continue;
    }
    root.start = length;
    for (const key2 of root.keys.keys()) root.keys.set(key2, length++);
    for (const index of writes.get(owner) ?? []) affected.add(index);
  }
  if (!length) return mod;
  const vector = mod.globals.length,
    bind2 = mod.functions.length;
  const fields2 = bodies.moduleFields(vector, length);
  const functions = [...mod.functions];
  const types = indexPhysicalTypes(mod.types).entries;
  for (const index of affected) {
    let rewrite2 = function (ops) {
      const existing = memo.get(ops);
      if (existing) return existing;
      const out = [];
      memo.set(ops, out);
      const uses = sites.get(ops);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i],
          key2 = ops[i + 1];
        const slot = key2?.op === "global.get" ? uses?.get(i)?.keys.get(key2.index) : void 0;
        if (slot !== void 0) {
          reads2 = true;
          out.push(...bodies.read({ op: "global.get", index: vector }, value, op, key2, ops[i + 2], slot, bind2));
          i += 3;
          continue;
        }
        out.push(children(op, rewrite2));
        const root = op.op === "global.set" && roots.get(op.index);
        if (root) {
          writes2 = true;
          out.push(...fields2.clear(root.start, root.keys.size));
        }
      }
      return out;
    };
    var rewrite = rewrite2;
    const fn = functions[index],
      sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return mod;
    const value = sig.params.length + fn.locals.length;
    const memo = /* @__PURE__ */ new WeakMap();
    let reads2 = false,
      writes2 = false;
    const body = rewrite2(fn.body);
    const locals = reads2 ? [...fn.locals, { name: "moduleValue", type: { kind: "anyref" } }] : fn.locals;
    if (reads2 || writes2) functions[index] = { ...fn, body, locals };
  }
  return { ...mod, globals: [...mod.globals, fields2.vector], functions: [...functions, fields2.bind] };
}

// src/runtime/wasmgc/values/string-layouts.ts
var HASHED_STRING_HASH_FIELD = 3;
var HASHED_STRING_SLOT_HINT_FIELD = 4;

// src/runtime/wasmgc/values/object-key-bodies.ts
var EQ_HEAP_TYPE2 = -19;
function buildExactObjectKeyMatch(entryType, entry, key2) {
  return [
    { op: "local.get", index: entry },
    { op: "ref.as_non_null" },
    { op: "struct.get", typeIdx: entryType, fieldIdx: PROP_ENTRY_FIELD.key },
    { op: "local.get", index: key2 },
    { op: "ref.cast", typeIdx: EQ_HEAP_TYPE2 },
    { op: "ref.eq" },
  ];
}
function advanceObjectPropertyProbe(slot, mask) {
  return [
    { op: "local.get", index: slot },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    typeof mask === "number" ? { op: "local.get", index: mask } : mask,
    { op: "i32.and" },
    { op: "local.set", index: slot },
  ];
}
function findVacantPropertySlot(tableType, table2, slot, mask) {
  return whileLoopInstrs([
    { op: "local.get", index: table2 },
    { op: "local.get", index: slot },
    { op: "array.get", typeIdx: tableType },
    { op: "ref.is_null" },
    { op: "br_if", depth: 1 },
    ...advanceObjectPropertyProbe(slot, mask),
  ]);
}
function buildObjectHintedIndex(hashedStringType, key2, mask) {
  return [
    { op: "local.get", index: key2 },
    { op: "ref.cast", typeIdx: hashedStringType },
    { op: "struct.get", typeIdx: hashedStringType, fieldIdx: HASHED_STRING_SLOT_HINT_FIELD },
    ...mask,
    { op: "i32.and" },
  ];
}

// src/shared/contracts/ordinary-record-layout.ts
var NATIVE_OBJECT_INITIAL_CAPACITY = 8;
var SHARED_RECORD_INITIALIZER = "js.object.try-initialize-fresh";
var DISTINCT_RECORD_INITIALIZER = "js.object.try-initialize-fresh-three";
var FRESH_RECORD_OPERANDS = 6;
var FRESH_RECORD_VALUES = {
  [SHARED_RECORD_INITIALIZER]: [6, 6, 6, 6, 6],
  [DISTINCT_RECORD_INITIALIZER]: [4, 5, 6],
};

// src/backend/wasmgc/program/compact-record-storage.ts
var RECORD_WIDTH = NATIVE_OBJECT_INITIAL_CAPACITY + 1;
var capacity = 2 * NATIVE_OBJECT_INITIAL_CAPACITY;
var data2 =
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writable |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.enumerable |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.configurable;
var recordSlots = Array.from({ length: RECORD_WIDTH }, (_, i) => i);
var inlineWidth = 7;
var lastInline = inlineWidth - 1;
var inlineSlots = recordSlots.slice(0, inlineWidth);
var tailSlots = recordSlots.slice(lastInline);
var nil = (typeIdx) => ({ op: "ref.null", typeIdx });
var nullable = (typeIdx) => ({ kind: "ref_null", typeIdx });
var field = (typeIdx, fieldIdx) => ({ op: "struct.get", typeIdx, fieldIdx });
var store = (typeIdx, fieldIdx) => ({ op: "struct.set", typeIdx, fieldIdx });
var shapeKey = (d, index) => field(d.shape, 3 + index);
var readKey = (d, index) => [field(d.record, d.offset), shapeKey(d, index)];
var valueSlot = (d, index) => d.offset + 1 + index;
var valueField = (i) => ({ name: "value" + i, type: { kind: "anyref" }, mutable: true });
function tailType() {
  return {
    kind: "struct",
    name: "$CompactRecordTail",
    final: true,
    superTypeIdx: -1,
    fields: tailSlots.map(valueField),
  };
}
function inlineValue(d, owner, i) {
  return [localGet(owner), field(d.record, valueSlot(d, i))];
}
function tailRef(d, owner) {
  return [...inlineValue(d, owner, lastInline), { op: "ref.cast", typeIdx: d.tail }];
}
function hasTail(d, owner) {
  return [localGet(owner), field(d.object, OBJECT_FIELD.count), i32Const(inlineWidth), { op: "i32.gt_u" }];
}
function loadValue(d, owner, i) {
  if (i < lastInline) return inlineValue(d, owner, i);
  const spilled = [...tailRef(d, owner), field(d.tail, i - lastInline)];
  if (i > lastInline) return spilled;
  return [
    ...hasTail(d, owner),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "anyref" } },
      then: spilled,
      else: inlineValue(d, owner, i),
    },
  ];
}
function storeValue(d, owner, i, value, mode) {
  const inline = () => [localGet(owner), localGet(value), store(d.record, valueSlot(d, i))];
  if (i < lastInline || (i === lastInline && mode === "append")) return inline();
  if (mode === "append" && i === inlineWidth) {
    return [
      localGet(owner),
      ...inlineValue(d, owner, lastInline),
      localGet(value),
      ...tailSlots.slice(2).map(() => nil(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.noneHeap)),
      { op: "struct.new", typeIdx: d.tail },
      store(d.record, valueSlot(d, lastInline)),
    ];
  }
  const spilled = [...tailRef(d, owner), localGet(value), store(d.tail, i - lastInline)];
  return i === lastInline ? [...hasTail(d, owner), ifEmpty(spilled, inline())] : spilled;
}
function shapeType(d) {
  return {
    kind: "struct",
    name: "$RecordShape",
    final: true,
    superTypeIdx: -1,
    fields: [
      { name: "parent", type: nullable(d.shape), mutable: false },
      { name: "added", type: nullable(d.hashedString), mutable: false },
      { name: "hash", type: { kind: "i32" }, mutable: false },
      ...recordSlots.map((i) => ({ name: "key" + i, type: nullable(d.hashedString), mutable: false })),
    ],
  };
}
function recordType(parent, d) {
  return {
    kind: "struct",
    name: "$CompactRecord",
    final: true,
    superTypeIdx: d.object,
    fields: [
      ...parent.fields,
      { name: "shape", type: { kind: "ref", typeIdx: d.shape }, mutable: true },
      ...inlineSlots.map(valueField),
    ],
  };
}
function allocateRecord(d) {
  return [
    localGet(0),
    { op: "ref.cast", typeIdx: d.object },
    nil(d.propMap),
    i32Const(0),
    i32Const(0),
    i32Const(0),
    i32Const(0),
    { op: "global.get", index: d.emptyShape },
    ...inlineSlots.map(() => nil(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.noneHeap)),
    { op: "struct.new", typeIdx: d.record },
    { op: "return" },
  ];
}
function copySlot(d, i) {
  const { propMap, propEntry, hashedString } = d;
  return [
    localGet(0),
    ...readKey(d, i),
    field(hashedString, HASHED_STRING_HASH_FIELD),
    i32Const(capacity - 1),
    { op: "i32.and" },
    localSet(2),
    ...findVacantPropertySlot(propMap, 1, 2, i32Const(capacity - 1)),
    localGet(1),
    localGet(2),
    localGet(0),
    ...readKey(d, i),
    ...loadValue(d, 0, i),
    i32Const(data2),
    i32Const(i),
    nil(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.noneHeap),
    nil(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.noneHeap),
    { op: "struct.new", typeIdx: propEntry },
    { op: "array.set", typeIdx: propMap },
  ];
}
function materializer(d, typeIdx) {
  return {
    name: "__materialize_record",
    typeIdx,
    exported: false,
    locals: [
      { name: "table", type: nullable(d.propMap) },
      { name: "probe", type: { kind: "i32" } },
    ],
    body: [
      i32Const(capacity),
      { op: "array.new_default", typeIdx: d.propMap },
      localSet(1),
      ...recordSlots.flatMap((i) => [
        localGet(0),
        field(d.object, OBJECT_FIELD.count),
        i32Const(i),
        { op: "i32.gt_u" },
        ifEmpty(copySlot(d, i)),
      ]),
      // Copy the entire logical row before dropping the shared last slot.
      // No tail ever escapes so unlinking it releases all spilled references.
      ...inlineSlots.flatMap((i) => [
        localGet(0),
        nil(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.noneHeap),
        store(d.record, valueSlot(d, i)),
      ]),
      localGet(0),
      { op: "global.get", index: d.emptyShape },
      store(d.record, d.offset),
      localGet(0),
      localGet(1),
      store(d.object, OBJECT_FIELD.props),
      localGet(1),
    ],
  };
}
function mapRead(d, expand, base, table2) {
  return [
    localTee(base),
    field(d.object, OBJECT_FIELD.props),
    localTee(table2),
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: nullable(d.propMap) },
      then: [
        localGet(base),
        { op: "ref.test", typeIdx: d.record },
        {
          op: "if",
          blockType: { kind: "val", type: nullable(d.propMap) },
          then: [localGet(base), { op: "ref.cast", typeIdx: d.record }, { op: "call", funcIdx: expand }],
          else: [localGet(table2)],
        },
      ],
      else: [localGet(table2)],
    },
  ];
}

// src/backend/wasmgc/program/inherited-layout-pair.ts
var empty = { kind: "empty" };
var miss = { op: "br_if", depth: 0 };
var eqz = { op: "i32.eqz" };
var same = { op: "ref.eq" };
function reads(op, index) {
  return op?.op === "local.get" && op.index === index;
}
function rejects(op) {
  return op?.op === "br_if" && op.depth === 1;
}
function inheritedPair(ops, i, sites, object2) {
  const own = sites.get(ops)?.get(i);
  const owner = ops[i],
    key2 = ops[i + 2],
    saved = ops[i + 4],
    arm = ops[i + 6];
  if (
    !own ||
    own.owner !== void 0 ||
    owner?.op !== "local.get" ||
    key2?.op !== "local.get" ||
    saved?.op !== "local.tee" ||
    ops[i + 5]?.op !== "ref.is_null" ||
    arm?.op !== "if" ||
    arm.else ||
    arm.blockType.kind !== "empty" ||
    arm.then.length !== 11
  )
    return;
  const parent = arm.then[0],
    attr = arm.then[4],
    last = arm.then[10];
  const inherited = sites.get(arm.then)?.get(6);
  if (
    parent?.op !== "local.get" ||
    arm.then[1]?.op !== "ref.is_null" ||
    !rejects(arm.then[2]) ||
    !reads(arm.then[3], parent.index) ||
    attr?.op !== "struct.get" ||
    attr.typeIdx !== object2 ||
    attr.fieldIdx !== OBJECT_FIELD.flags ||
    !rejects(arm.then[5]) ||
    !reads(arm.then[6], parent.index) ||
    inherited?.owner !== owner.index ||
    inherited.key !== own.key ||
    !reads(arm.then[8], key2.index) ||
    last?.op !== "local.set" ||
    last.index !== saved.index ||
    /* @__PURE__ */ new Set([owner.index, parent.index, key2.index, saved.index]).size !== 4
  )
    return;
  return { owner: owner.index, parent: parent.index, key: key2.index, cell: saved.index, own, inherited, arm };
}
function preservesPair(op, pair, pureCall) {
  switch (op.op) {
    case "local.set":
    case "local.tee":
      return op.index !== pair.owner && op.index !== pair.parent;
    case "call":
      return pureCall(op);
    case "local.get":
    case "ref.is_null":
    case "br_if":
    case "struct.get":
    case "i32.const":
    case "i32.and":
    case "i32.ne":
    case "i32.eqz":
    case "ref.test":
    case "ref.cast":
    case "any.convert_extern":
      return true;
    default:
      return false;
  }
}
function warmPair(pair, slots2, lookup2, view, reuse, check) {
  const { owner, parent, key: key2, cell, own, inherited } = pair;
  const { receiver, resolved, slotOf } = lookup2;
  const load = (index) => [localGet(view), i32Const(index), { op: "array.get", typeIdx: slots2.propMap }];
  const first = reuse
    ? [localGet(view), { op: "ref.is_null" }, miss]
    : [localGet(owner), { op: "ref.test", typeIdx: receiver }, eqz, miss];
  const loadView = reuse
    ? []
    : [localGet(owner), { op: "ref.cast", typeIdx: receiver }, field(receiver, resolved), localSet(view)];
  const checkParent = reuse
    ? []
    : [
        localGet(parent),
        { op: "ref.is_null" },
        miss,
        localGet(parent),
        field(slots2.object, OBJECT_FIELD.flags),
        miss,
        localGet(owner),
        field(slots2.object, OBJECT_FIELD.proto),
        localGet(parent),
        same,
        eqz,
        miss,
      ];
  return [
    ...first,
    ...(own.proven
      ? []
      : [
          localGet(key2),
          { op: "ref.test", typeIdx: slots2.hashedString },
          eqz,
          miss,
          localGet(key2),
          { op: "ref.cast", typeIdx: slots2.hashedString },
          { op: "global.get", index: own.key },
          { op: "ref.cast", typeIdx: slots2.hashedString },
          same,
          eqz,
          miss,
        ]),
    ...loadView,
    ...load(slotOf(own)),
    { op: "ref.is_null" },
    eqz,
    miss,
    ...checkParent,
    ...load(slotOf(inherited)),
    localTee(cell),
    ...(check ?? [
      field(slots2.propEntry, PROP_ENTRY_FIELD.flags),
      i32Const(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone),
      { op: "i32.and" },
    ]),
    miss,
    { op: "br", depth: 1 },
  ];
}
function readInheritedPair(pair, slots2, lookup2, view, rewrite, reuse, use) {
  const { owner, key: key2, cell, own, arm } = pair;
  const then = rewrite(arm.then).map((op) => (op.op === "br_if" ? { ...op, depth: op.depth + 1 } : op));
  return {
    op: "block",
    blockType: empty,
    body: [
      { op: "block", blockType: empty, body: warmPair(pair, slots2, lookup2, view, reuse, use?.check) },
      // A slow own hit need not prove anything about the prototype.
      { op: "ref.null", typeIdx: slots2.propMap },
      localSet(view),
      localGet(owner),
      { op: "ref.as_non_null" },
      localGet(key2),
      ...lookup2.resolve(own),
      localTee(cell),
      { op: "ref.is_null" },
      { ...arm, then },
      ...(use?.slow.slice(1) ?? []),
    ],
  };
}

// src/backend/wasmgc/program/receiver-helper-lookup.ts
var nullable2 = (typeIdx) => ({ kind: "ref_null", typeIdx });
var miss2 = { op: "br_if", depth: 0 };
var eqz2 = { op: "i32.eqz" };
var ret = { op: "return" };
function lookup(slots2, typeIdx, receiver, resolved, parent, proven = false) {
  const { object: object2, propEntry, propMap, hashedString } = slots2;
  const owner = parent ? 4 : 0;
  const { locals, at } = localSlotTable(parent ? 5 : proven ? 3 : 4, {
    layout: { name: "layout", type: nullable2(propMap) },
    cell: { name: "cell", type: nullable2(propEntry) },
  });
  const slow = [localGet(0), localGet(1), { op: "call", funcIdx: slots2.findOwn }];
  const sameParent = [
    localGet(owner),
    { op: "struct.get", typeIdx: object2, fieldIdx: OBJECT_FIELD.proto },
    localGet(0),
    { op: "ref.eq" },
    eqz2,
    miss2,
  ];
  return {
    name: proven ? "__lookup_known_own" : parent ? "__lookup_layout_parent" : "__lookup_layout_own",
    exported: false,
    typeIdx,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          localGet(owner),
          { op: "ref.test", typeIdx: receiver },
          eqz2,
          miss2,
          ...(proven
            ? []
            : [
                localGet(1),
                { op: "ref.test", typeIdx: hashedString },
                eqz2,
                miss2,
                localGet(1),
                { op: "ref.cast", typeIdx: hashedString },
                localGet(2),
                { op: "ref.eq" },
                eqz2,
                miss2,
              ]),
          ...(parent ? sameParent : []),
          localGet(owner),
          { op: "ref.cast", typeIdx: receiver },
          { op: "struct.get", typeIdx: receiver, fieldIdx: resolved },
          localTee(at.layout),
          localGet(proven ? 2 : 3),
          { op: "array.get", typeIdx: propMap },
          localSet(at.cell),
          ...(!parent ? [localGet(at.cell), { op: "ref.is_null" }, ifEmpty([localGet(at.cell), ret])] : []),
          localGet(at.cell),
          { op: "struct.get", typeIdx: propEntry, fieldIdx: PROP_ENTRY_FIELD.flags },
          i32Const(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone),
          { op: "i32.and" },
          eqz2,
          ifEmpty([localGet(at.cell), ret]),
          ...slow,
          localSet(at.cell),
          ...(parent ? [localGet(at.cell), { op: "ref.is_null" }, ifEmpty([localGet(at.cell), ret])] : []),
          localGet(at.layout),
          localGet(proven ? 2 : 3),
          localGet(at.cell),
          { op: "array.set", typeIdx: propMap },
          localGet(at.cell),
          ret,
        ],
      },
      ...slow,
    ],
  };
}
function helperLayout(start) {
  const own = /* @__PURE__ */ new Map();
  const parents = /* @__PURE__ */ new Map();
  let size = start;
  function reserve(key2, parent) {
    const slots2 = parent ? parents : own;
    if (!slots2.has(key2)) slots2.set(key2, size++);
    return slots2.get(key2);
  }
  function emit(mod, slots2, receiver, field7) {
    const object2 = nullable2(slots2.object);
    const literal = nullable2(slots2.hashedString);
    const params = [object2, { kind: "anyref" }, literal, { kind: "i32" }];
    let nextType = indexPhysicalTypes(mod.types).entries.length;
    const append = (parent, proven = false) => {
      const typeIdx = nextType++;
      mod.types.push({
        kind: "func",
        params: proven ? [object2, { kind: "anyref" }, { kind: "i32" }] : parent ? [...params, object2] : params,
        results: [nullable2(slots2.propEntry)],
      });
      return mod.functions.push(lookup(slots2, typeIdx, receiver, field7, parent, proven)) - 1;
    };
    const direct = own.size ? append(false) : -1;
    const inherited = parents.size ? append(true) : -1;
    const known = own.size ? append(false, true) : -1;
    const slotOf = ({ key: key2, owner }) => (owner === void 0 ? own : parents).get(key2);
    const resolve2 = ({ key: key2, owner, proven }) =>
      proven && owner === void 0
        ? [i32Const(slotOf({ key: key2 })), { op: "call", funcIdx: known }]
        : [
            { op: "global.get", index: key2 },
            { op: "ref.cast", typeIdx: slots2.hashedString },
            i32Const(slotOf({ key: key2, owner })),
            ...(owner === void 0 ? [] : [localGet(owner)]),
            { op: "call", funcIdx: owner === void 0 ? direct : inherited },
          ];
    return { resolve: resolve2, direct, slotOf, receiver, resolved: field7 };
  }
  return { reserve, emit, size: () => size };
}

// src/backend/wasmgc/program/receiver-helper-sites.ts
function savedReceiver(mod, slots2, fn) {
  const [arg, receiver, save] = fn.body;
  return arg?.op === "local.get" &&
    receiver?.op === "call" &&
    physicalFunctionIndex(mod, receiver.funcIdx) === slots2.receiver &&
    save?.op === "local.set"
    ? save.index
    : void 0;
}
function inspectReceiverSites(fn, visit) {
  const seen = /* @__PURE__ */ new WeakSet();
  function scan(ops) {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      visit(ops, i, op);
      walkChildren(op, scan);
    }
  }
  scan(fn.body);
}
function collectProbes(mod, slots2, fn, params) {
  const probes = [];
  const parents = /* @__PURE__ */ new Map();
  const object2 = (local5) => {
    const type = params[local5] ?? fn.locals[local5 - params.length]?.type;
    return (type?.kind === "ref_null" || type?.kind === "ref") && type.typeIdx === slots2.object;
  };
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op === "local.set") {
      const field7 = ops[i - 1],
        owner = ops[i - 2];
      if (
        field7?.op === "struct.get" &&
        field7.typeIdx === slots2.object &&
        field7.fieldIdx === OBJECT_FIELD.proto &&
        owner?.op === "local.get" &&
        object2(owner.index)
      )
        parents.set(op.index, owner.index);
    }
    if (op.op !== "call" || ops[i - 2]?.op !== "ref.as_non_null") return;
    const base = ops[i - 3],
      key2 = ops[i - 1];
    if (
      base?.op !== "local.get" ||
      !object2(base.index) ||
      key2?.op !== "local.get" ||
      params[key2.index]?.kind !== "anyref" ||
      physicalFunctionIndex(mod, op.funcIdx) !== slots2.findOwn
    )
      return;
    probes.push({ ops, start: i - 3, parameter: key2.index, owner: parents.get(base.index) });
  });
  return probes;
}
function literalLocals(fn) {
  const locals = /* @__PURE__ */ new Map();
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op !== "local.set" && op.op !== "local.tee") return;
    const value = ops[i - 1];
    locals.set(op.index, !locals.has(op.index) && value?.op === "global.get" ? value.index : void 0);
  });
  return locals;
}
function observeCalls(mod, fn, helpers) {
  let locals;
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op !== "call" && op.op !== "return_call" && op.op !== "ref.func") return;
    const target2 = physicalFunctionIndex(mod, op.funcIdx);
    if (op.op === "ref.func") {
      helpers.delete(target2);
      return;
    }
    const helper = helpers.get(target2);
    if (!helper) return;
    const args = [];
    let j = i;
    for (let k = helper.arity - 1; k >= 0; k--) {
      while (ops[j - 1]?.op === "local.tee") j--;
      const value = ops[--j];
      if (value?.op === "global.get") args[k] = value.index;
      else if (value?.op === "local.get") {
        helper.uncertain.add(k);
        if (helper.probes.some((p) => p.parameter === k)) args[k] = (locals ??= literalLocals(fn)).get(value.index);
      } else if (value?.op !== "i32.const" && value?.op !== "ref.null") break;
    }
    for (const { parameter } of helper.probes) {
      const key2 = args[parameter],
        old = helper.keys.get(parameter);
      helper.keys.set(parameter, old === void 0 || old === key2 ? (key2 ?? null) : null);
    }
  });
}
function receiverHelperSites(mod, slots2, indices, reserve) {
  const sites = /* @__PURE__ */ new Map();
  if (mod.imports.length || !indices.size) return sites;
  const types = indexPhysicalTypes(mod.types).entries;
  const helpers = /* @__PURE__ */ new Map();
  for (const [i, fn] of mod.functions.entries()) {
    const sig = types[fn.typeIdx]?.definition;
    if (fn.exported || sig?.kind !== "func" || !sig.params.some((t) => t.kind === "anyref")) continue;
    const probes = collectProbes(mod, slots2, fn, sig.params);
    if (probes.length >= 2) {
      const uncertain = /* @__PURE__ */ new Set();
      inspectReceiverSites(fn, (_ops, _i, op) => {
        if (op.op === "local.set" || op.op === "local.tee") uncertain.add(op.index);
      });
      helpers.set(i, { arity: sig.params.length, probes, keys: /* @__PURE__ */ new Map(), uncertain });
    }
  }
  for (const { desc } of mod.exports) if (desc.kind === "func") helpers.delete(desc.index);
  for (const element of mod.elements)
    for (const h of element.funcIndices) helpers.delete(physicalFunctionIndex(mod, h));
  for (const h of mod.declaredFuncRefs) helpers.delete(physicalFunctionIndex(mod, h));
  for (const g of mod.globals) {
    for (const op of g.init) if (op.op === "ref.func") helpers.delete(physicalFunctionIndex(mod, op.funcIdx));
  }
  if (!helpers.size) return sites;
  for (const fn of mod.functions) observeCalls(mod, fn, helpers);
  for (const [index, { probes, keys, uncertain }] of helpers) {
    const byArray = /* @__PURE__ */ new WeakMap();
    for (const { ops, start, parameter, owner } of probes) {
      const key2 = keys.get(parameter);
      if (key2 == null || !indices.has(key2)) continue;
      if (!literalPropertyKey(mod.globals[key2], slots2.hashedString)) continue;
      const matches = byArray.get(ops) ?? /* @__PURE__ */ new Map();
      byArray.set(
        ops,
        matches.set(start, {
          key: key2,
          ...(owner === void 0 ? {} : { owner }),
          ...(!uncertain.has(parameter) ? { proven: true } : {}),
        }),
      );
      sites.set(index, byArray);
      reserve?.(key2, owner !== void 0);
    }
  }
  return sites;
}

// src/runtime/wasmgc/values/closure-layouts.ts
var CLOSURE_BAG_FIELD_IDX = 2;
var CLOSURE_CAPTURE_FIELD_BASE = 3;
var DERIVED_CONSTRUCTOR_PROTOTYPE_FIELD = OBJECT_FIELD.nextSeq + 1;

// src/runtime/wasmgc/values/builtin-function-layouts.ts
var BUILTIN_IDENTITY_ONLY_FLAG = 256;

// src/runtime/wasmgc/values/builtin-function-bodies.ts
var OBJECT_PROTOTYPE_METHOD_WORD =
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writable |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.configurable |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writableSpecified |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.enumerableSpecified |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.configurableSpecified |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.hasValue;
var BUILTIN_REALM_INITIALIZED = 2;
var NOT_CONSTRUCTOR = 64;

// src/backend/wasmgc/program/receiver-layout-bodies.ts
var anyref = { kind: "anyref" };
var i32 = { kind: "i32" };
var empty2 = { kind: "empty" };
var nullable3 = (typeIdx) => ({ kind: "ref_null", typeIdx });
var global = (index) => ({ op: "global.get", index });
var field2 = (typeIdx, fieldIdx) => ({ op: "struct.get", typeIdx, fieldIdx });
var unavailable = ORDINARY_OBJECT_DESCRIPTOR_ENCODING.accessor | ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone;
var MIN_PROTOTYPE_SIZE = 128;
function promoteReceiver(original, object2, subtype, table2) {
  return {
    ...original,
    body: [
      localGet(0),
      { op: "ref.is_null" },
      { op: "i32.eqz" },
      ifEmpty([
        localGet(0),
        field2(object2, OBJECT_FIELD.count),
        i32Const(MIN_PROTOTYPE_SIZE),
        { op: "i32.ge_u" },
        ifEmpty([...original.body.slice(0, -1), ...table2, { op: "struct.new", typeIdx: subtype }, { op: "return" }]),
      ]),
      ...original.body,
    ],
  };
}
function resolveEntry(slots2, at, layout2, identityOnly, ownOnly) {
  const { object: object2, propEntry, stringWrapper, propMap } = slots2;
  const getter = ownOnly ? void 0 : slots2.getter;
  const miss10 = { op: "br_if", depth: 0 };
  const parentMiss = { op: "br_if", depth: getter ? 2 : 1 };
  const find = [localGet(1), { op: "call", funcIdx: slots2.findOwn }, localTee(at.entry), { op: "ref.is_null" }];
  const resolve2 = [
    localGet(at.owner),
    ...find,
    ownOnly
      ? miss10
      : ifEmpty([
          localGet(at.owner),
          field2(object2, OBJECT_FIELD.proto),
          localTee(at.parent),
          { op: "ref.is_null" },
          parentMiss,
          ...(stringWrapper === void 0
            ? []
            : [localGet(at.parent), { op: "ref.test", typeIdx: stringWrapper }, parentMiss]),
          localGet(at.parent),
          ...identityOnly,
          parentMiss,
          localGet(at.parent),
          ...find,
          parentMiss,
        ]),
    ...(getter ? [] : [...maskOwnDataEntryFlags(propEntry, at.entry), miss10]),
    ...layout2,
    localGet(3),
    localGet(at.entry),
    { op: "array.set", typeIdx: slots2.propMap },
  ];
  if (!getter) return resolve2;
  return [
    ...layout2,
    localGet(3),
    { op: "array.get", typeIdx: propMap },
    localTee(at.entry),
    field2(propEntry, PROP_ENTRY_FIELD.flags),
    i32Const(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone),
    { op: "i32.and" },
    ifEmpty(resolve2),
    localGet(at.entry),
    field2(propEntry, PROP_ENTRY_FIELD.flags),
    i32Const(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.accessor),
    { op: "i32.and" },
    ifEmpty([
      // As in buildAccessorCall, authenticate the *current* source closure.
      // Builtins and absent getters continue through ordinary Get.
      localGet(at.entry),
      field2(propEntry, PROP_ENTRY_FIELD.get),
      localTee(at.closure),
      { op: "call", funcIdx: getter.match },
      i32Const(getter.source),
      { op: "i32.ne" },
      { op: "br_if", depth: 1 },
      localGet(0),
      localGet(at.closure),
      { op: "call", funcIdx: getter.call },
      { op: "return" },
    ]),
  ];
}
function bindLayout(slots2, typeIdx, subtype, slot, targets, moduleFields) {
  const { object: object2, propEntry } = slots2;
  const ownerType = moduleFields === void 0 ? subtype : object2;
  const { at, locals } = localSlotTable(4, {
    owner: { name: "owner", type: nullable3(ownerType) },
    entry: { name: "entry", type: nullable3(propEntry) },
    parent: { name: "parent", type: nullable3(object2) },
    closure: { name: "getter", type: anyref },
  });
  const miss10 = { op: "br_if", depth: 0 };
  const identityOnly = [field2(object2, OBJECT_FIELD.flags), i32Const(BUILTIN_IDENTITY_ONLY_FLAG), { op: "i32.and" }];
  const layout2 = moduleFields === void 0 ? [localGet(at.owner), field2(subtype, slot)] : [global(moduleFields)];
  return {
    name:
      moduleFields !== void 0
        ? "__bind_module_field"
        : targets.fused === void 0
          ? "__bind_direct_layout"
          : "__bind_layout",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: empty2,
        body: [
          localGet(0),
          { op: "ref.test", typeIdx: ownerType },
          { op: "i32.eqz" },
          miss10,
          global(slots2.state),
          i32Const(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss10,
          localGet(0),
          { op: "ref.cast", typeIdx: ownerType },
          localTee(at.owner),
          ...identityOnly,
          miss10,
          // Module fields are own-only. Avoid forcing a lazy record into ordinary storage.
          ...(moduleFields === void 0
            ? []
            : [localGet(at.owner), field2(object2, OBJECT_FIELD.props), { op: "ref.is_null" }, miss10]),
          ...resolveEntry(slots2, at, layout2, identityOnly, moduleFields !== void 0),
          localGet(at.entry),
          field2(propEntry, PROP_ENTRY_FIELD.value),
          { op: "return" },
        ],
      },
      // Forward the original third operand, either the actual receiver or the diagnostic index.
      localGet(0),
      localGet(1),
      localGet(2),
      { op: "call", funcIdx: targets.fused ?? targets.get },
    ],
  };
}
function boundFieldValue(slots2, layout2, index) {
  return [
    layout2,
    i32Const(index),
    { op: "array.get", typeIdx: slots2.propMap },
    field2(slots2.propEntry, PROP_ENTRY_FIELD.value),
  ];
}
function createReceiverLayoutBodies(mod, slots2, targets, size, parent, subtype) {
  const { object: object2, propMap, propEntry, createWithPrototype } = slots2;
  const slot = parent.fields.length;
  const sentinel = mod.globals.length;
  const misses = sentinel + 1;
  const nil3 = { op: "ref.null", typeIdx: ORDINARY_OBJECT_DESCRIPTOR_ENCODING.noneHeap };
  const table2 = (length = size) => [global(sentinel), i32Const(length), { op: "array.new", typeIdx: propMap }];
  const functions = [...mod.functions];
  functions[createWithPrototype] = promoteReceiver(functions[createWithPrototype], object2, subtype, table2());
  const retire = functions.length;
  const bind2 = retire + 1;
  const signature = (third) => ({
    kind: "func",
    params: [anyref, anyref, third, i32],
    results: [anyref],
  });
  functions.push(
    {
      name: "__retire_layout",
      typeIdx: subtype + 1,
      exported: false,
      locals: [],
      body: [
        localGet(0),
        { op: "ref.test", typeIdx: subtype },
        // Reentrant callers hold this same vector in a local. Swapping the field would leave stale views.
        ifEmpty([
          localGet(0),
          { op: "ref.cast", typeIdx: subtype },
          field2(subtype, slot),
          i32Const(0),
          global(sentinel),
          i32Const(size),
          { op: "array.fill", typeIdx: propMap },
        ]),
      ],
    },
    bindLayout(slots2, subtype + 2, subtype, slot, targets),
  );
  const module = {
    ...mod,
    functions,
    types: [
      ...mod.types,
      {
        kind: "struct",
        name: "$MethodReceiver",
        superTypeIdx: object2,
        final: true,
        fields: [...parent.fields, { name: "resolved", type: nullable3(propMap), mutable: false }],
      },
      { kind: "func", params: [nullable3(object2)], results: [] },
      signature(targets.fused === void 0 ? anyref : i32),
    ],
    globals: [
      ...mod.globals,
      {
        name: "unresolved",
        type: { kind: "ref", typeIdx: propEntry },
        mutable: false,
        init: [
          { op: "ref.null.eq" },
          nil3,
          i32Const(unavailable),
          i32Const(0),
          nil3,
          nil3,
          { op: "struct.new", typeIdx: propEntry },
        ],
      },
      { name: "unresolvedLayout", type: { kind: "ref", typeIdx: propMap }, mutable: false, init: table2() },
    ],
  };
  let direct = targets.fused === void 0 ? bind2 : void 0;
  function directBinder() {
    if (direct !== void 0) return direct;
    const type = indexPhysicalTypes(module.types).entries.length;
    module.types.push(signature(anyref));
    direct = functions.push(bindLayout(slots2, type, subtype, slot, { get: targets.get })) - 1;
    return direct;
  }
  return {
    module,
    retire,
    moduleFields(index, length) {
      return {
        vector: {
          name: "moduleFields",
          type: { kind: "ref", typeIdx: propMap },
          mutable: false,
          init: table2(length),
        },
        bind: bindLayout(slots2, subtype + 2, subtype, slot, targets, index),
        clear(start, count) {
          return [
            global(index),
            i32Const(start),
            global(sentinel),
            i32Const(count),
            { op: "array.fill", typeIdx: propMap },
          ];
        },
      };
    },
    view(receiver, layout2) {
      return [
        localGet(receiver),
        { op: "ref.test", typeIdx: subtype },
        {
          op: "if",
          blockType: { kind: "val", type: nullable3(propMap) },
          then: [localGet(receiver), { op: "ref.cast", typeIdx: subtype }, field2(subtype, slot)],
          else: [global(misses)],
        },
        localSet(layout2),
      ];
    },
    read(layout2, value, base, key2, third, index, resolve2 = third.op === "local.get" ? directBinder() : bind2) {
      return [
        ...boundFieldValue(slots2, layout2, index),
        localTee(value),
        { op: "ref.is_null" },
        {
          op: "if",
          blockType: { kind: "val", type: anyref },
          then: [base, key2, third, i32Const(index), { op: "call", funcIdx: resolve2 }],
          else: [localGet(value)],
        },
      ];
    },
  };
}

// src/backend/wasmgc/program/literal-field-tests.ts
var anyref2 = { kind: "anyref" };
var i322 = { kind: "i32" };
var nullable4 = (typeIdx) => ({ kind: "ref_null", typeIdx });
var field3 = (typeIdx, fieldIdx) => ({ op: "struct.get", typeIdx, fieldIdx });
var miss3 = { op: "br_if", depth: 0 };
var eqz3 = { op: "i32.eqz" };
var ret2 = { op: "return" };
function checkedMap({ object: object2, state }, value, map) {
  return [
    localGet(value),
    { op: "ref.test", typeIdx: object2 },
    eqz3,
    miss3,
    { op: "global.get", index: state },
    i32Const(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss3,
    localGet(value),
    { op: "ref.cast", typeIdx: object2 },
    field3(object2, OBJECT_FIELD.flags),
    i32Const(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    miss3,
    // Lazy records have no ordinary map yet. Let the original reader handle them.
    localGet(value),
    { op: "ref.cast", typeIdx: object2 },
    field3(object2, OBJECT_FIELD.props),
    localTee(map),
    { op: "ref.is_null" },
    miss3,
  ];
}
function hintedPropertyCell({ propMap, propEntry, hashedString }, at, key2) {
  return [
    localGet(at.map),
    ...buildObjectHintedIndex(hashedString, key2, [
      localGet(at.map),
      { op: "array.len" },
      i32Const(1),
      { op: "i32.sub" },
    ]),
    { op: "array.get", typeIdx: propMap },
    localTee(at.cell),
    { op: "ref.is_null" },
    miss3,
    ...buildExactObjectKeyMatch(propEntry, at.cell, key2),
    eqz3,
    miss3,
  ];
}
function liveField(s, at, key2) {
  const { propEntry } = s;
  return [
    ...hintedPropertyCell(s, at, key2),
    ...maskOwnDataEntryFlags(propEntry, at.cell),
    miss3,
    localGet(at.cell),
    field3(propEntry, PROP_ENTRY_FIELD.value),
  ];
}
function emitFalseFieldTests(slots2, test3, at, keys) {
  const out = checkedMap(slots2, at.value, at.map);
  const nestedMiss = { op: "br_if", depth: 1 };
  for (const index of keys) {
    out.push(
      { op: "global.get", index },
      { op: "ref.cast", typeIdx: slots2.hashedString },
      localSet(at.key),
      ...liveField(slots2, at, at.key),
      localTee(at.value),
      { op: "ref.is_null" },
      eqz3,
      ifEmpty([
        localGet(at.value),
        { op: "ref.test", typeIdx: test3.boolean },
        eqz3,
        nestedMiss,
        localGet(at.value),
        { op: "ref.cast", typeIdx: test3.boolean },
        field3(test3.boolean, 0),
        nestedMiss,
      ]),
    );
  }
  return out;
}
function reader(s, test3, fused, typeIdx) {
  const { propMap, propEntry } = s;
  const { at, locals } = localSlotTable(3, {
    map: { name: "map", type: nullable4(propMap) },
    cell: { name: "cell", type: nullable4(propEntry) },
  });
  const value = 3 + locals.length;
  if (test3) locals.push({ name: "value", type: anyref2 });
  const convert = test3 ? [{ op: "call", funcIdx: test3.truth }] : [];
  const convertHit = test3
    ? [
        localTee(value),
        { op: "ref.test", typeIdx: test3.boolean },
        ifEmpty([localGet(value), { op: "ref.cast", typeIdx: test3.boolean }, field3(test3.boolean, 0), ret2]),
        localGet(value),
        { op: "ref.is_null" },
        ifEmpty([i32Const(0), ret2]),
        localGet(value),
        ...convert,
      ]
    : [];
  return {
    name: test3 ? "__test_literal_field" : "__read_literal_field",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [...checkedMap(s, 0, at.map), ...liveField(s, at, 1), ...convertHit, ret2],
      },
      localGet(0),
      localGet(1),
      localGet(2),
      { op: "call", funcIdx: fused },
      ...convert,
    ],
  };
}
function savedConsumer(ops, i, truth) {
  const save = ops[i];
  const set3 = save?.op === "local.tee" ? i + 1 : i;
  const store2 = ops[set3],
    read = ops[set3 + 1],
    use = ops[set3 + 2];
  return (
    store2?.op === "local.set" &&
    read?.op === "local.get" &&
    (read.index === store2.index || (save?.op === "local.tee" && read.index === save.index)) &&
    (truth(use) || (use?.op === "ref.test" && use.typeIdx === I31_HEAP_TYPE))
  );
}
function fuseFieldTests(mod, slots2, test3, fused, children) {
  const extra = [];
  const signatures = [];
  let sig, predicate, value;
  const add = (convert) => {
    sig ??= indexPhysicalTypes(mod.types).entries.length;
    const target2 = mod.functions.length + extra.length;
    extra.push(reader(slots2, convert ? test3 : void 0, fused, sig + signatures.length));
    signatures.push({
      kind: "func",
      params: [anyref2, nullable4(slots2.hashedString), i322],
      results: [convert ? i322 : anyref2],
    });
    return target2;
  };
  const match3 = directCallMatcher(mod);
  const truth = (op) => match3(op, test3.truth);
  const functions = mod.functions.map((fn) => {
    let hasRead = false;
    walkInstructionDag(fn.body, (op) => {
      if (match3(op, fused)) hasRead = true;
    });
    if (!hasRead) return fn;
    let changed = false;
    const memo = /* @__PURE__ */ new WeakMap();
    const rewrite = (ops) => {
      const cached = memo.get(ops);
      if (cached) return cached;
      const out = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (
          op.op === "global.get" &&
          ops[i + 1]?.op === "i32.const" &&
          match3(ops[i + 2], fused) &&
          literalPropertyKey(mod.globals[op.index], slots2.hashedString)
        ) {
          const consume = truth(ops[i + 3]);
          if (consume || savedConsumer(ops, i + 3, truth)) {
            const target2 = consume ? (predicate ??= add(true)) : (value ??= add(false));
            out.push(op, { op: "ref.cast", typeIdx: slots2.hashedString }, ops[i + 1], {
              op: "call",
              funcIdx: target2,
            });
            i += consume ? 3 : 2;
            changed = true;
            continue;
          }
        }
        out.push(children(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    return changed ? { ...fn, body } : fn;
  });
  if (!extra.length) return mod;
  functions.push(...extra);
  return { ...mod, functions, types: [...mod.types, ...signatures] };
}

// src/backend/wasmgc/program/chained-field-tests.ts
var CONDITION = 11;
var MAX_GROUP = 4;
function trailingFieldTests(mod, types, slots2, fused, ops, reads2) {
  const test3 = slots2.fieldTest;
  if (!reads2 || !test3 || fused === void 0 || ops.at(-1)?.op !== "return") return;
  const answer = ops.at(-2);
  if (answer?.op !== "local.get" && answer?.op !== "global.get" && answer?.op !== "call") return;
  const calls = directCallMatcher(mod);
  let start = ops.length - 2;
  const keys = [];
  let owner, root;
  while (keys.length < MAX_GROUP && start >= CONDITION) {
    const i = start - CONDITION;
    const candidate2 = reads2.get(i);
    if (candidate2 === void 0 || (root !== void 0 && candidate2 !== root)) break;
    const base = ops[i],
      save = ops[i + 4],
      read = ops[i + 5],
      key2 = ops[i + 6],
      branch = ops[i + 10];
    if (
      base?.op !== "local.get" ||
      (owner !== void 0 && base.index !== owner) ||
      !calls(ops[i + 3], fused) ||
      save?.op !== "local.set" ||
      read?.op !== "local.get" ||
      read.index !== save.index ||
      (answer.op === "local.get" && save.index === answer.index) ||
      key2?.op !== "global.get" ||
      !literalPropertyKey(mod.globals[key2.index], slots2.hashedString) ||
      ops[i + 7]?.op !== "i32.const" ||
      !calls(ops[i + 8], fused) ||
      !calls(ops[i + 9], test3.truth) ||
      branch?.op !== "if" ||
      branch.blockType.kind !== "empty" ||
      branch.else?.length
    )
      break;
    owner = base.index;
    root = candidate2;
    keys.unshift(key2.index);
    start = i;
  }
  if (keys.length < 2) return;
  if (answer.op === "call") {
    const callee = mod.functions[physicalFunctionIndex(mod, answer.funcIdx)];
    const type = callee && types[callee.typeIdx]?.definition;
    if (type?.kind !== "func" || type.params.length !== 0 || type.results.length !== 1) return;
  }
  return {
    start,
    guard(layout2, slot, base, locals) {
      const table2 = localSlotTable(base, {
        value: { name: "chainValue", type: { kind: "anyref" } },
        map: { name: "chainMap", type: { kind: "ref_null", typeIdx: slots2.propMap } },
        cell: { name: "chainCell", type: { kind: "ref_null", typeIdx: slots2.propEntry } },
        key: { name: "chainKey", type: { kind: "ref_null", typeIdx: slots2.hashedString } },
      });
      locals.push(...table2.locals);
      return {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...boundFieldValue(slots2, localGet(layout2), slot),
          localSet(table2.at.value),
          ...emitFalseFieldTests(slots2, test3, table2.at, keys),
          answer,
          { op: "return" },
        ],
      };
    },
  };
}

// src/backend/wasmgc/program/receiver-writes.ts
var nullable5 = (typeIdx) => ({ kind: "ref_null", typeIdx });
function writeBody(slots2, receiver, ownLookup, setter, typeIdx) {
  const { at, locals } = localSlotTable(6, {
    owner: { name: "owner", type: nullable5(receiver) },
    entry: { name: "entry", type: nullable5(slots2.propEntry) },
  });
  const miss10 = { op: "br_if", depth: 0 };
  const eqz9 = { op: "i32.eqz" };
  return {
    name: "__set_layout_own",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          // Both base and receiver came from the same local with only loads between them.
          localGet(0),
          { op: "ref.test", typeIdx: receiver },
          eqz9,
          miss10,
          localGet(0),
          { op: "ref.cast", typeIdx: receiver },
          localTee(at.owner),
          { op: "struct.get", typeIdx: slots2.object, fieldIdx: OBJECT_FIELD.flags },
          miss10,
          { op: "global.get", index: slots2.state },
          i32Const(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss10,
          localGet(1),
          { op: "ref.test", typeIdx: slots2.hashedString },
          eqz9,
          miss10,
          localGet(1),
          { op: "ref.cast", typeIdx: slots2.hashedString },
          localGet(4),
          { op: "ref.eq" },
          eqz9,
          miss10,
          // Resolve after all RHS effects. The raw own probe never calls JS and
          // uses the same in-place retirement as helper reads, including reentry.
          localGet(at.owner),
          localGet(1),
          localGet(4),
          localGet(5),
          { op: "call", funcIdx: ownLookup },
          localTee(at.entry),
          { op: "ref.is_null" },
          miss10,
          ...maskOwnDataEntryFlags(slots2.propEntry, at.entry, true),
          i32Const(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writable),
          { op: "i32.ne" },
          miss10,
          // The closed GC projection already represents the RHS as anyref.
          localGet(at.entry),
          localGet(2),
          { op: "struct.set", typeIdx: slots2.propEntry, fieldIdx: PROP_ENTRY_FIELD.value },
          i32Const(1),
          { op: "return" },
        ],
      },
      localGet(0),
      localGet(1),
      localGet(2),
      localGet(3),
      { op: "call", funcIdx: setter },
    ],
  };
}
function planReceiverWrites(mod, slots2, indices, reserve) {
  const setter = slots2.records?.set;
  if (setter === void 0 || mod.imports.length) return;
  const sig = physicalTypeDefinition(mod.types, mod.functions[setter].typeIdx);
  if (
    sig?.kind !== "func" ||
    sig.params.length !== 4 ||
    sig.params.some((p) => p.kind !== "anyref") ||
    sig.results.length !== 1 ||
    sig.results[0]?.kind !== "i32"
  )
    return;
  const cells = /* @__PURE__ */ new Map();
  const plans = /* @__PURE__ */ new Map();
  for (const [index, fn] of mod.functions.entries()) {
    const saved = savedReceiver(mod, slots2, fn);
    if (saved === void 0) continue;
    let literals;
    const predict = (ops, i) => {
      const base = ops[i - 4],
        key2 = ops[i - 3],
        value = ops[i - 2],
        owner = ops[i - 1];
      if (
        base?.op !== "local.get" ||
        base.index !== saved ||
        owner?.op !== "local.get" ||
        owner.index !== base.index ||
        (value?.op !== "local.get" && value?.op !== "global.get" && value?.op !== "ref.null")
      )
        return;
      if (key2?.op === "global.get") return key2.index;
      if (key2?.op === "local.get") return (literals ??= literalLocals(fn)).get(key2.index);
    };
    inspectReceiverSites(fn, (ops, i, op) => {
      if (op.op !== "call" || physicalFunctionIndex(mod, op.funcIdx) !== setter) return;
      const key2 = predict(ops, i);
      if (key2 === void 0 || !indices.has(key2)) return;
      cells.set(key2, reserve(key2, false));
      plans.set(index, predict);
    });
  }
  if (!plans.size) return;
  return function apply(complete, receiver, direct, children) {
    if (direct < 0) return complete;
    const functions = [...complete.functions];
    const write = functions.length;
    let used = false;
    for (const [index, predict] of plans) {
      const fn = functions[index];
      const memo = /* @__PURE__ */ new WeakMap();
      const rewrite = (ops) => {
        const previous = memo.get(ops);
        if (previous) return previous;
        const out = [];
        memo.set(ops, out);
        for (const [i, op] of ops.entries()) {
          if (op.op === "call" && physicalFunctionIndex(complete, op.funcIdx) === setter) {
            const key2 = predict(ops, i);
            const slot = key2 === void 0 ? void 0 : cells.get(key2);
            if (key2 !== void 0 && slot !== void 0 && literalPropertyKey(complete.globals[key2], slots2.hashedString)) {
              out.push(
                { op: "global.get", index: key2 },
                { op: "ref.cast", typeIdx: slots2.hashedString },
                i32Const(slot),
                {
                  ...op,
                  funcIdx: write,
                },
              );
              used = true;
              continue;
            }
          }
          out.push(children(op, rewrite));
        }
        return out;
      };
      functions[index] = { ...fn, body: rewrite(fn.body) };
    }
    if (!used) return complete;
    const typeIdx = indexPhysicalTypes(complete.types).entries.length;
    const types = [...complete.types];
    types.push({
      kind: "func",
      params: [...sig.params, nullable5(slots2.hashedString), { kind: "i32" }],
      results: sig.results,
    });
    functions.push(writeBody(slots2, receiver, direct, setter, typeIdx));
    return { ...complete, types, functions };
  };
}

// src/backend/wasmgc/program/bound-groups.ts
var field4 = (typeIdx, fieldIdx) => ({ op: "struct.get", typeIdx, fieldIdx });
var miss4 = { op: "br_if", depth: 0 };
var eqz4 = { op: "i32.eqz" };
var call = (funcIdx) => ({ op: "call", funcIdx });
var obj = (typeIdx) => ({ kind: "ref_null", typeIdx });
var any = { kind: "anyref" };
var G = (index) => ({ op: "global.get", index });
function match(mod, slots2, receiver, ops, i, op) {
  if (op.op !== "call") return;
  const target2 = physicalFunctionIndex(mod, op.funcIdx),
    r = slots2.records;
  if (!r || (target2 !== r.replace && target2 !== r.copy)) return;
  const pair = target2 === r.replace;
  const start = i - (pair ? 5 : 3);
  const base = ops[start];
  if (base?.op !== "local.get" || base.index !== receiver) return;
  if (pair && (ops[start + 3]?.op !== "local.get" || ops[start + 4]?.op !== "local.get")) return;
  const keys = [];
  for (let j = 1; j <= 2; j++) {
    const arg = ops[start + j];
    if (arg?.op !== "local.get") return;
    let key2;
    for (let k = start - 1; k >= 1 && k >= start - 7; k -= 2) {
      const store2 = ops[k],
        value = ops[k - 1];
      if (store2?.op !== "local.set" || value?.op !== "global.get") break;
      if (store2.index === arg.index) {
        key2 = value.index;
        break;
      }
    }
    if (key2 == null || !literalPropertyKey(mod.globals[key2], slots2.hashedString)) return;
    keys.push(key2);
  }
  if (keys[0] === keys[1]) return;
  return { pair, start, keys, target: target2 };
}
function planGroups(mod, slots2, tail, indices) {
  if (!slots2.records) return;
  const plans = /* @__PURE__ */ new Map(),
    cells = /* @__PURE__ */ new Map();
  for (const [index, fn] of mod.functions.entries()) {
    const receiver = savedReceiver(mod, slots2, fn);
    if (receiver === void 0) continue;
    inspectReceiverSites(fn, (ops, i, op) => {
      const site = match(mod, slots2, receiver, ops, i, op);
      if (!site || !site.keys.every((key2) => indices.has(key2))) return;
      for (const k of site.keys) cells.set(k, tail.reserve(k, false));
      plans.set(index, receiver);
    });
  }
  if (!plans.size) return;
  return (complete, lookup2) => {
    const functions = [...complete.functions],
      types = [...complete.types];
    let next2 = indexPhysicalTypes(types).entries.length;
    const { propMap, propEntry, object: object2 } = slots2;
    const helper = /* @__PURE__ */ new Map();
    function add({ keys, pair, target: target2 }) {
      const id = String([pair, ...keys]);
      if (helper.has(id)) return helper.get(id);
      const p = pair ? 3 : 1;
      const owner = p,
        layout2 = p + 1,
        a = p + 2,
        b = p + 3,
        prev = p + 4;
      const check = (cell, key2, writable) => [
        localGet(layout2),
        i32Const(cells.get(key2)),
        { op: "array.get", typeIdx: propMap },
        localTee(cell),
        { op: "ref.is_null" },
        miss4,
        ...maskOwnDataEntryFlags(propEntry, cell, writable),
        i32Const(writable ? ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writable : 0),
        { op: "i32.ne" },
        miss4,
      ];
      const store2 = (cell, param) => [
        localGet(cell),
        localGet(param),
        { op: "struct.set", typeIdx: propEntry, fieldIdx: PROP_ENTRY_FIELD.value },
      ];
      const params = Array(p).fill(any);
      const warm = keys.flatMap((key2) => [
        localGet(owner),
        G(key2),
        ...lookup2.resolve({ key: key2 }),
        { op: "drop" },
      ]);
      const body = [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            localGet(0),
            { op: "ref.test", typeIdx: lookup2.receiver },
            eqz4,
            miss4,
            G(slots2.state),
            i32Const(BUILTIN_REALM_INITIALIZED),
            { op: "i32.ne" },
            miss4,
            localGet(0),
            { op: "ref.cast", typeIdx: lookup2.receiver },
            localTee(owner),
            field4(object2, OBJECT_FIELD.flags),
            miss4,
            localGet(owner),
            field4(lookup2.receiver, lookup2.resolved),
            localSet(layout2),
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                ...check(a, keys[0], pair),
                ...check(b, keys[1], true),
                localGet(a),
                field4(propEntry, PROP_ENTRY_FIELD.value),
                localTee(prev),
                { op: "ref.is_null" },
                miss4,
                ...(pair ? store2(a, 1) : []),
                ...store2(b, pair ? 2 : prev),
                localGet(prev),
                { op: "return" },
              ],
            },
            ...warm,
          ],
        },
        localGet(0),
        ...keys.map(G),
        ...(pair ? [localGet(1), localGet(2)] : []),
        call(target2),
      ];
      types.push({ kind: "func", params, results: [any] });
      const index =
        functions.push({
          name: "__write_bound_group_" + helper.size,
          typeIdx: next2++,
          body,
          exported: false,
          locals: [obj(lookup2.receiver), obj(propMap), obj(propEntry), obj(propEntry), any].map((type, i) => ({
            name: "g" + i,
            type,
          })),
        }) - 1;
      helper.set(id, index);
      return index;
    }
    for (const [index, receiver] of plans) {
      let rewrite2 = function (ops) {
        if (cache2.has(ops)) return cache2.get(ops);
        const out = [];
        cache2.set(ops, out);
        for (const [i, op] of ops.entries()) {
          const site = match(complete, slots2, receiver, ops, i, op);
          if (!site || site.keys.some((k) => !cells.has(k))) {
            out.push(rewriteChildren(op, rewrite2));
            continue;
          }
          out.splice(out.length - (site.pair ? 4 : 2), 2);
          out.push(call(add(site)));
        }
        return out;
      };
      var rewrite = rewrite2;
      const fn = functions[index],
        cache2 = /* @__PURE__ */ new Map();
      functions[index] = { ...fn, body: rewrite2(fn.body) };
    }
    return { ...complete, functions, types };
  };
}

// src/shared/contracts/function-constructor-kind.ts
var KIND_PROTOTYPE_WRITABLE = DESCRIPTOR_WORD.writable;
var KIND_GENERATOR = 4;
var FUNCTION_CONSTRUCTOR_KIND = Object.freeze({
  none: 0,
  function: KIND_PROTOTYPE_WRITABLE,
  class: 2,
  generator: KIND_GENERATOR | KIND_PROTOTYPE_WRITABLE,
});

// src/runtime/wasmgc/values/symbol-realm-bodies.ts
var WELL_KNOWN_NAMES = Object.keys(WELL_KNOWN_SYMBOL_IDS);
var LAST_WELL_KNOWN_SYMBOL_ID = Math.max(...Object.values(WELL_KNOWN_SYMBOL_IDS));
var wellKnownDescription = (name) => `Symbol.${name}`;
var WELL_KNOWN_SYMBOL_DESCRIPTIONS = WELL_KNOWN_NAMES.map(wellKnownDescription);

// src/runtime/wasmgc/values/primitive-wrapper-layouts.ts
var PRIMITIVE_WRAPPER_KINDS = Object.freeze(["Boolean", "Number", "String", "Symbol", "BigInt"]);

// src/runtime/wasmgc/values/builtin-function-property-bodies.ts
var get3 = (index) => ({ op: "local.get", index });
var nonnull = (index) => [get3(index), { op: "ref.as_non_null" }];
function entryField(d, local5, fieldIdx) {
  return [...nonnull(local5), { op: "struct.get", typeIdx: d.entryTypeIdx, fieldIdx }];
}

// src/runtime/wasmgc/values/hashed-own-absence.ts
var get4 = (index) => ({ op: "local.get", index });
var set = (index) => ({ op: "local.set", index });
var n = (value) => ({ op: "i32.const", value });
var empty3 = { kind: "empty" };
function proveHashedOwnAbsence(
  d,
  { entry, map, hash: hash2, occupiedKey, occupiedHash, probe: probe2 },
  uncertainDepth,
) {
  const { hashedStringType } = d;
  return {
    op: "block",
    blockType: empty3,
    body: [
      {
        op: "loop",
        blockType: empty3,
        body: [
          get4(map),
          get4(probe2),
          get4(map),
          { op: "array.len" },
          n(1),
          { op: "i32.sub" },
          { op: "i32.and" },
          { op: "array.get", typeIdx: d.mapTypeIdx },
          { op: "local.tee", index: entry },
          { op: "ref.is_null" },
          { op: "br_if", depth: 1 },
          get4(probe2),
          get4(hash2),
          n(8),
          { op: "i32.add" },
          { op: "i32.eq" },
          { op: "br_if", depth: uncertainDepth },
          ...entryField(d, entry, PROP_ENTRY_FIELD.key),
          { op: "local.tee", index: occupiedKey },
          { op: "ref.test", typeIdx: hashedStringType },
          { op: "i32.eqz" },
          { op: "br_if", depth: uncertainDepth },
          get4(occupiedKey),
          { op: "ref.cast", typeIdx: hashedStringType },
          { op: "struct.get", typeIdx: hashedStringType, fieldIdx: HASHED_STRING_HASH_FIELD },
          { op: "local.tee", index: occupiedHash },
          { op: "i32.eqz" },
          { op: "br_if", depth: uncertainDepth },
          get4(hash2),
          get4(occupiedHash),
          { op: "i32.eq" },
          { op: "br_if", depth: uncertainDepth },
          get4(probe2),
          n(1),
          { op: "i32.add" },
          set(probe2),
          { op: "br", depth: 0 },
        ],
      },
    ],
  };
}

// src/runtime/wasmgc/values/ordinary-object-access-bodies.ts
var ORDINARY_OBJECT_READ_ENCODING = Object.freeze({ accessor: 8, tombstone: 128, nullPrototype: 128 });
var ORDINARY_OBJECT_READ_STATUS = Object.freeze({ absent: 0, present: 1, needsImplicitPrototype: 2 });

// src/runtime/wasmgc/values/source-object-bodies.ts
var CREATE_DATA_PROPERTY =
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writable |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.enumerable |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.configurable |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.writableSpecified |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.enumerableSpecified |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.configurableSpecified |
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING.hasValue;

// src/runtime/wasmgc/values/source-function-object-bodies.ts
var ASCII_METHOD_IDENTITY_FIELD = OBJECT_FIELD.nextSeq + 1;

// src/backend/wasmgc/program/cursor-method-tags.ts
var empty4 = { kind: "empty" };
var miss5 = { op: "br_if", depth: 0 };
var eqz5 = { op: "i32.eqz" };
var local2 = (o, k) => o?.op === "local.get" && o.index === k;
var reject = (o) => o?.op === "br_if" && o.depth === 0;
var cast = (typeIdx) => ({ op: "ref.cast", typeIdx });
var test = (typeIdx) => ({ op: "ref.test", typeIdx });
var field5 = (typeIdx, fieldIdx) => ({ op: "struct.get", typeIdx, fieldIdx });
function fresh(ops, i, ascii) {
  const name = i - (ascii ? 5 : 4);
  if (
    ops[name]?.op !== "global.get" ||
    ops[name + 1]?.op !== "f64.const" ||
    ops[name + 2]?.op !== "i32.const" ||
    ops[name + 3]?.op !== "i32.const" ||
    (ascii && ops[name + 4]?.op !== "global.get")
  )
    return;
  const last = ops[name - 1],
    prev = ops[name - 2];
  const allocation2 =
    last?.op === "local.tee" ? prev : prev?.op === "local.set" && local2(last, prev.index) ? ops[name - 3] : void 0;
  return allocation2?.op === "struct.new" ? allocation2 : void 0;
}
function bind(mod, slots2, cursor2) {
  const { initAscii, initFunction, methodBag } = cursor2;
  if (mod.imports.length || initAscii === void 0 || initFunction === void 0 || methodBag === void 0) return;
  const init = mod.functions[initAscii].body;
  const root = init[1];
  if (!local2(init[0], 0) || root?.op !== "ref.cast") return;
  const types = indexPhysicalTypes(mod.types).entries;
  const ids = canonicalTypes(mod.types, /* @__PURE__ */ new Map(), { id: 0 });
  const resolves = (f) => physicalFunctionIndex(mod, f);
  const writer = (i) => i === initAscii || i === initFunction;
  if (
    mod.exports.some(({ desc }) => desc.kind === "func" && writer(desc.index)) ||
    mod.elements.some((e) => e.funcIndices.some((h) => writer(resolves(h)))) ||
    mod.declaredFuncRefs.some((h) => writer(resolves(h)))
  )
    return;
  const closure = /* @__PURE__ */ new Set([ids[root.typeIdx]]);
  for (const { typeIndex, definition: t } of types) {
    const parent = t.kind === "sub" ? t.superType : t.kind === "struct" ? t.superTypeIdx : void 0;
    if (parent != null && parent >= 0 && closure.has(ids[parent])) closure.add(ids[typeIndex]);
  }
  const methods = /* @__PURE__ */ new Map();
  const producers = /* @__PURE__ */ new Map();
  const unsealed = /* @__PURE__ */ new Set();
  for (const g of mod.globals)
    for (const op of g.init) {
      if (op.op === "struct.new") unsealed.add(ids[op.typeIdx]);
    }
  for (const { typeIndex, definition } of types) {
    if (definition.kind === "struct" && !definition.final) unsealed.add(ids[typeIndex]);
  }
  const writes = /* @__PURE__ */ new Set();
  const hints = /* @__PURE__ */ new Map();
  for (const f of cursor2.functions) hints.set(f, /* @__PURE__ */ new Map());
  const closed = new Set(cursor2.functions.filter((i) => !mod.functions[i].exported));
  for (const { desc } of mod.exports) if (desc.kind === "func") closed.delete(desc.index);
  for (const e of mod.elements) for (const h of e.funcIndices) closed.delete(resolves(h));
  for (const h of mod.declaredFuncRefs) closed.delete(resolves(h));
  for (const g of mod.globals) for (const op of g.init) if (op.op === "ref.func") closed.delete(resolves(op.funcIdx));
  const unknown = /* @__PURE__ */ new Map();
  for (const f of closed) unknown.set(f, /* @__PURE__ */ new Set());
  for (const [owner, fn] of mod.functions.entries()) {
    const pending = /* @__PURE__ */ new Set([fn.body]);
    for (const ops of pending)
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i];
        walkChildren(o, (c) => pending.add(c));
        if (o.op === "ref.func") closed.delete(resolves(o.funcIdx));
        if (o.op === "local.set" || o.op === "local.tee") unknown.get(owner)?.add(o.index);
        if (o.op === "struct.set" && o.fieldIdx === CLOSURE_BAG_FIELD_IDX && closure.has(ids[o.typeIdx])) {
          if (!writer(owner) || writes.has(owner) || ops !== fn.body) return;
          writes.add(owner);
          if (owner === initAscii) {
            const make = ops[i - 2];
            if (
              make?.op !== "struct.new" ||
              make.typeIdx !== methodBag ||
              !local2(ops[i - 3], 5) ||
              ops[i - 1]?.op !== "local.tee" ||
              ops.slice(2, i - 3).some((op) => !["ref.null", "array.new_default", "i32.const"].includes(op.op))
            )
              return;
          }
        }
        if (o.op === "struct.new") {
          const tag = privateMethodTag(o);
          if (
            !tag ||
            tag.type !== o.typeIdx ||
            tag.field !== CLOSURE_CAPTURE_FIELD_BASE ||
            ops[i - 1]?.op !== "i32.const" ||
            ops[i - 1].value !== tag.tag
          ) {
            unsealed.add(ids[o.typeIdx]);
          }
          if (tag) {
            producers.set(tag.tag, (producers.get(tag.tag) ?? 0) + 1);
            const literal = ops[i + 6],
              call2 = ops[i + 7],
              number = ops[i - 1];
            if (
              tag.field !== CLOSURE_CAPTURE_FIELD_BASE ||
              number?.op !== "i32.const" ||
              number.value !== tag.tag ||
              ops[i + 1]?.op !== "local.tee" ||
              call2?.op !== "call" ||
              resolves(call2.funcIdx) !== initAscii ||
              fresh(ops, i + 7, true) !== o ||
              literal?.op !== "global.get" ||
              !literalPropertyKey(mod.globals[literal.index], slots2.hashedString)
            )
              continue;
            methods.set(literal.index, methods.has(literal.index) ? null : tag);
          }
        }
        if (o.op !== "call" && o.op !== "return_call" && o.op !== "ref.func") continue;
        const callee = resolves(o.funcIdx);
        if (writer(callee) && (o.op !== "call" || !fresh(ops, i, callee === initAscii))) return;
        const inputs = hints.get(callee);
        if (o.op !== "call") closed.delete(callee);
        if (!inputs || o.op !== "call") continue;
        const sig = types[mod.functions[callee].typeIdx]?.definition;
        if (sig?.kind !== "func") continue;
        let j = i;
        for (let p = sig.params.length - 1; p >= 0; p--) {
          while (ops[j - 1]?.op === "local.tee") j--;
          const arg = ops[--j];
          if (arg?.op !== "global.get") unknown.get(callee)?.add(p);
          if (arg?.op === "global.get") {
            const prev = inputs.get(p);
            inputs.set(p, prev === void 0 || prev === arg.index ? arg.index : null);
          } else if (arg?.op !== "local.get" && arg?.op !== "i32.const" && arg?.op !== "ref.null") {
            for (let k = 0; k < p; k++) unknown.get(callee)?.add(k);
            break;
          }
        }
      }
  }
  if (!writes.has(initAscii) || !methods.size) return;
  for (const [literal, tag] of methods) {
    if (!tag || producers.get(tag.tag) !== 1 || unsealed.has(ids[tag.type])) methods.delete(literal);
  }
  return { methods, hints, root: root.typeIdx, closed, unknown };
}
function cursorMethodTags(mod, slots2) {
  const cursor2 = slots2.cursor;
  const proof = cursor2 && bind(mod, slots2, cursor2);
  if (!proof || !cursor2) return;
  return (fn, ops, i) => {
    const a = ops.slice(i, i + 18);
    const [
      save,
      rootTest,
      ,
      exit,
      read,
      rootCast,
      bag,
      store2,
      bagTest,
      ,
      decline,
      reload2,
      bagCast,
      source,
      expected,
      call2,
      ,
      failed,
    ] = a;
    const { root } = proof;
    if (
      save?.op !== "local.tee" ||
      rootTest?.op !== "ref.test" ||
      rootTest.typeIdx !== root ||
      a[2]?.op !== "i32.eqz" ||
      !reject(exit) ||
      !local2(read, save.index) ||
      rootCast?.op !== "ref.cast" ||
      rootCast.typeIdx !== root ||
      bag?.op !== "struct.get" ||
      bag.typeIdx !== root ||
      bag.fieldIdx !== CLOSURE_BAG_FIELD_IDX ||
      store2?.op !== "local.tee" ||
      store2.index !== save.index ||
      bagTest?.op !== "ref.test" ||
      bagTest.typeIdx !== cursor2.methodBag ||
      a[9]?.op !== "i32.eqz" ||
      !reject(decline) ||
      !local2(reload2, save.index) ||
      bagCast?.op !== "ref.cast" ||
      bagCast.typeIdx !== cursor2.methodBag ||
      source?.op !== "struct.get" ||
      source.typeIdx !== cursor2.methodBag ||
      source.fieldIdx !== ASCII_METHOD_IDENTITY_FIELD ||
      expected?.op !== "local.get" ||
      expected.index === save.index ||
      call2?.op !== "call" ||
      physicalFunctionIndex(mod, call2.funcIdx) !== cursor2.sameValue ||
      a[16]?.op !== "i32.eqz" ||
      !reject(failed)
    )
      return;
    const literal = proof.hints.get(fn)?.get(expected.index);
    if (literal == null) return;
    const tag = proof.methods.get(literal);
    if (!tag) return;
    const value = save.index;
    const closed = proof.closed.has(fn) && proof.unknown.get(fn)?.has(expected.index) === false;
    const fast = [
      ...(closed
        ? []
        : [
            expected,
            test(slots2.hashedString),
            eqz5,
            miss5,
            expected,
            cast(slots2.hashedString),
            { op: "global.get", index: literal },
            cast(slots2.hashedString),
            { op: "ref.eq" },
            eqz5,
            miss5,
          ]),
      localGet(value),
      test(tag.type),
      eqz5,
      miss5,
      localGet(value),
      cast(tag.type),
      field5(tag.type, tag.field),
      i32Const(tag.tag),
      { op: "i32.ne" },
      miss5,
      // Preserve the original scratch value on exit even if a future consumer reads it.
      localGet(value),
      rootCast,
      bag,
      localSet(value),
      { op: "br", depth: 1 },
    ];
    const slow = a.slice(1).map((op) => (op.op === "br_if" ? { ...op, depth: 1 } : op));
    const body = [
      localSet(value),
      {
        op: "block",
        blockType: empty4,
        body: [{ op: "block", blockType: empty4, body: fast }, localGet(value), ...slow],
      },
    ];
    return {
      body,
      consumed: a.length,
      closed,
      value,
      tag,
      restore: [localGet(value), rootCast, bag, localSet(value)],
    };
  };
}

// src/backend/wasmgc/program/outlined-method-region.ts
var cache = /* @__PURE__ */ new WeakMap();
function outline(mod, fn, slow, locals, status, key2, own, parent) {
  const types = indexPhysicalTypes(mod.types).entries;
  const sig = types[mod.functions[fn].typeIdx].definition;
  if (sig.kind !== "func") return;
  const args = /* @__PURE__ */ new Map(),
    written = /* @__PURE__ */ new Set();
  let ok = true;
  const map = (ops, depth2) =>
    ops.map((o) => {
      if (o.op === "global.get" && o.index === key2) return localGet(0);
      if (o.op === "i32.const" && (o.value === own || o.value === parent)) return localGet(o.value === own ? 1 : 2);
      switch (o.op) {
        case "local.get":
        case "local.set":
        case "local.tee": {
          if (o.op !== "local.get") written.add(o.index);
          if (!args.has(o.index)) args.set(o.index, args.size + 3);
          return { ...o, index: args.get(o.index) };
        }
        case "block":
          return { ...o, body: map(o.body, depth2 + 1) };
        case "if":
          return { ...o, then: map(o.then, depth2 + 1), ...(o.else ? { else: map(o.else, depth2 + 1) } : {}) };
        case "br":
        case "br_if":
          if (o.depth > depth2) ok = false;
          return o;
        case "ref.null":
        case "ref.cast":
        case "ref.test":
        case "ref.is_null":
        case "ref.as_non_null":
        case "struct.get":
        case "array.get":
        case "ref.eq":
        case "any.convert_extern":
        case "global.get":
        case "i32.const":
        case "i32.and":
        case "i32.ne":
        case "i32.eqz":
        case "call":
          return o;
        default:
          ok = false;
          return o;
      }
    });
  const body = map(slow, 0);
  if (!ok || own <= 3 || parent <= 3) return;
  const inputs = [...args.keys()],
    outputs = [...written];
  const type = (i) => sig.params[i] ?? locals[i - sig.params.length]?.type;
  for (const i of inputs) {
    const t = type(i);
    if (!t || (i >= sig.params.length && (t.kind === "ref" || t.kind === "ref_extern"))) return;
  }
  const params = [{ kind: "anyref" }, { kind: "i32" }, { kind: "i32" }, ...inputs.map((i) => type(i))];
  const returns = [...outputs.map((i) => type(i)), { kind: "i32" }];
  const id = JSON.stringify([params, returns, body, outputs.map((i) => args.get(i))]);
  const registry = cache.get(mod) ?? /* @__PURE__ */ new Map();
  cache.set(mod, registry);
  let funcIdx = registry.get(id);
  if (funcIdx === void 0) {
    const typeIdx = types.length;
    funcIdx = mod.functions.length;
    registry.set(id, funcIdx);
    mod.types.push({ kind: "func", params, results: returns });
    const results = outputs.map((i) => localGet(args.get(i)));
    mod.functions.push({
      name: "__resume_method_region_" + fn,
      exported: false,
      locals: [],
      typeIdx,
      body: [
        { op: "block", blockType: { kind: "empty" }, body: [...body, ...results, i32Const(0), { op: "return" }] },
        ...results,
        i32Const(1),
      ],
    });
  }
  const seq = [
    { op: "global.get", index: key2 },
    i32Const(own),
    i32Const(parent),
    ...inputs.map((i) => localGet(i)),
    { op: "call", funcIdx },
    localSet(status),
    ...outputs.reverse().map((i) => localSet(i)),
    localGet(status),
    { op: "br_if", depth: 1 },
  ];
  return seq;
}

// src/backend/wasmgc/program/method-region.ts
var empty5 = { kind: "empty" };
var miss6 = { op: "br_if", depth: 0 };
var eqz6 = { op: "i32.eqz" };
function match2(ops, i, sites, slots2, tags, fn) {
  const pair = inheritedPair(ops, i, sites, slots2.object);
  if (!pair?.own.proven || !pair.inherited.proven) return;
  const use = descriptorUse([{ op: "local.set", index: pair.cell }, ...ops.slice(i + 7, i + 17)], 0, slots2.propEntry);
  const base = ops[i + 17],
    read = ops[i + 18];
  if (
    !use ||
    base?.op !== "local.get" ||
    base.index !== pair.cell ||
    read?.op !== "struct.get" ||
    read.typeIdx !== slots2.propEntry ||
    read.fieldIdx !== PROP_ENTRY_FIELD.value
  )
    return;
  const proof = tags(fn, ops, i + 19);
  if (!proof?.closed || proof.consumed !== 18) return;
  const raw = proof.value;
  if ([pair.owner, pair.parent, pair.cell, pair.key].includes(raw)) return;
  return { pair, use, base, read, proof, raw };
}
function methodGroup(ops, start, sites, slots2, lookup2, tags, fn, ready, view, temp, mod, locals, rewrite) {
  const first = match2(ops, start, sites, slots2, tags, fn);
  if (!first) return;
  const { owner, parent, cell } = first.pair;
  const rows = [first];
  for (let i = start + 37; i < ops.length; i += 37) {
    const r = match2(ops, i, sites, slots2, tags, fn);
    if (!r || r.pair.owner !== owner || r.pair.parent !== parent || r.pair.cell !== cell || r.raw !== first.raw) break;
    rows.push(r);
  }
  if (rows.length < 2) return;
  const { receiver, resolved, slotOf } = lookup2;
  const load = (slot) => [localGet(view), i32Const(slot), { op: "array.get", typeIdx: slots2.propMap }];
  const warm = [
    localGet(owner),
    { op: "ref.test", typeIdx: receiver },
    eqz6,
    miss6,
    localGet(owner),
    { op: "ref.cast", typeIdx: receiver },
    field(receiver, resolved),
    localSet(view),
    localGet(parent),
    { op: "ref.is_null" },
    miss6,
    localGet(parent),
    field(slots2.object, OBJECT_FIELD.flags),
    miss6,
    localGet(owner),
    field(slots2.object, OBJECT_FIELD.proto),
    localGet(parent),
    { op: "ref.eq" },
    eqz6,
    miss6,
  ];
  const absent = rows.flatMap(({ pair }) => [
    ...load(slotOf(pair.own)),
    { op: "ref.is_null" },
    eqz6,
    { op: "br_if", depth: 1 },
  ]);
  warm.push(...load(ready), { op: "ref.is_null" }, eqz6, {
    op: "if",
    blockType: empty5,
    then: [
      ...absent,
      localGet(view),
      i32Const(ready),
      { op: "ref.null", typeIdx: slots2.propEntry },
      { op: "array.set", typeIdx: slots2.propMap },
    ],
  });
  const exit = [];
  const initialSize = locals.length;
  for (const [j, { pair, use, base, read, proof, raw }] of rows.entries()) {
    const { tag } = proof;
    const mask = use.check[1],
      bits = use.check[3];
    if (
      mask?.op !== "i32.const" ||
      bits?.op !== "i32.const" ||
      mask.value !== (ORDINARY_OBJECT_DESCRIPTOR_ENCODING.accessor | ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone) ||
      bits.value !== 0
    )
      return;
    warm.push(
      ...load(slotOf(pair.inherited)),
      localTee(cell),
      read,
      localTee(temp),
      { op: "ref.test", typeIdx: tag.type },
      eqz6,
      miss6,
      localGet(temp),
      { op: "ref.cast", typeIdx: tag.type },
      field(tag.type, tag.field),
      i32Const(tag.tag),
      { op: "i32.ne" },
      miss6,
    );
    const pairOp = readInheritedPair(pair, slots2, lookup2, view, rewrite, j !== 0, use);
    const [save, check] = proof.body;
    if (
      proof.body.length !== 2 ||
      locals.length !== initialSize ||
      pairOp.op !== "block" ||
      pairOp.body[0]?.op !== "block" ||
      save?.op !== "local.set" ||
      check?.op !== "block" ||
      check.body[0]?.op !== "block"
    )
      return;
    const slow = [{ ...pairOp, body: pairOp.body.slice(1) }, base, read, save, { ...check, body: check.body.slice(1) }];
    const member = outline(mod, fn, slow, locals, temp + 1, pair.own.key, slotOf(pair.own), slotOf(pair.inherited));
    if (!member) return;
    exit.push(...member);
  }
  warm.push(localGet(temp), localSet(first.raw), ...first.proof.restore, { op: "br", depth: 1 });
  const op = { op: "block", blockType: empty5, body: [{ op: "block", blockType: empty5, body: warm }, ...exit] };
  return { op, count: rows.length * 37 };
}

// src/backend/wasmgc/program/receiver-layout.ts
var MAX_KEYS = 384;
var MIN_READS = 8;
function usedAsBase(ops, i, mod, targets) {
  const save = ops[i + 1],
    next2 = ops[i + 2],
    call2 = ops[i + 5];
  return (
    save?.op === "local.set" &&
    next2?.op === "local.get" &&
    next2.index === save.index &&
    ops[i + 3]?.op === "global.get" &&
    ops[i + 4]?.op === "i32.const" &&
    call2?.op === "call" &&
    physicalFunctionIndex(mod, call2.funcIdx) === targets.fused
  );
}
function collectMethod(mod, slots2, targets, fn, params, frequencies) {
  const receiverLocal = savedReceiver(mod, slots2, fn);
  if (receiverLocal === void 0 && !params.some((p) => p.kind === "anyref")) return;
  const seen = /* @__PURE__ */ new WeakSet();
  const reads2 = /* @__PURE__ */ new WeakMap();
  const candidates = [];
  const counts = /* @__PURE__ */ new Map();
  const assigned = /* @__PURE__ */ new Set();
  let writes = 0;
  function scan(ops) {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.set" || op.op === "local.tee") {
        if (op.index === receiverLocal) writes++;
        if (op.index < params.length) assigned.add(op.index);
      }
      walkChildren(op, scan);
      if (op.op !== "call") continue;
      const base = ops[i - 3],
        key2 = ops[i - 2],
        third = ops[i - 1];
      if (base?.op !== "local.get" || key2?.op !== "global.get") continue;
      if (base.index !== receiverLocal && params[base.index]?.kind !== "anyref") continue;
      const target2 = physicalFunctionIndex(mod, op.funcIdx);
      if (target2 === targets.get) {
        if (third?.op !== "local.get" || third.index !== base.index) continue;
      } else if (target2 !== targets.fused || third?.op !== "i32.const") continue;
      if (!literalPropertyKey(mod.globals[key2.index], slots2.hashedString)) continue;
      if (base.index !== receiverLocal && !usedAsBase(ops, i, mod, targets)) continue;
      candidates.push({ ops, start: i - 3, base: base.index, key: key2.index });
      if (base.index !== receiverLocal) {
        let keys = counts.get(base.index);
        if (!keys) counts.set(base.index, (keys = /* @__PURE__ */ new Map()));
        keys.set(key2.index, (keys.get(key2.index) ?? 0) + 1);
      }
    }
  }
  scan(fn.body);
  let eligible = false;
  for (const { ops, start, base, key: key2 } of candidates) {
    if (base === receiverLocal) {
      if (writes !== 1) continue;
      frequencies.set(key2, (frequencies.get(key2) ?? 0) + 1);
    } else if (assigned.has(base) || (counts.get(base)?.get(key2) ?? 0) < 2) continue;
    let sites = reads2.get(ops);
    if (!sites) reads2.set(ops, (sites = /* @__PURE__ */ new Map()));
    sites.set(start, key2);
    eligible = true;
  }
  if (eligible) return { receiver: receiverLocal, reads: reads2 };
}
function structuralWrite(op, slots2) {
  return (
    op.op === "struct.set" &&
    op.typeIdx === slots2.object &&
    (op.fieldIdx === OBJECT_FIELD.count || op.fieldIdx === OBJECT_FIELD.proto || op.fieldIdx === OBJECT_FIELD.flags)
  );
}
function structuralWriters(mod, slots2) {
  const allowed = /* @__PURE__ */ new Set([slots2.insert, slots2.grow, ...slots2.initializers]);
  const writers = /* @__PURE__ */ new Set();
  for (const [i, fn] of mod.functions.entries()) {
    let unknown = false;
    walkInstructionDag(fn.body, (op) => {
      if (structuralWrite(op, slots2)) writers.add(i);
      if (
        (op.op === "global.set" && op.index === slots2.state && i !== slots2.initialize) ||
        (op.op === "struct.set" &&
          op.typeIdx === slots2.object &&
          op.fieldIdx === OBJECT_FIELD.props &&
          i !== slots2.grow) ||
        (op.op === "array.set" && op.typeIdx === slots2.propMap && !allowed.has(i)) ||
        (op.op === "array.fill" && op.typeIdx === slots2.propMap) ||
        (op.op === "array.copy" && op.dstTypeIdx === slots2.propMap)
      )
        unknown = true;
    });
    if (unknown) return;
  }
  return writers;
}
function rewriteFunction(
  fn,
  params,
  fields2,
  slots2,
  bodies,
  children,
  indices,
  lookup2,
  helper,
  chain,
  method,
  tags,
  index,
  witness,
) {
  const locals = [...fn.locals];
  const local5 = (type) => params + locals.push({ name: "rv" + locals.length, type }) - 1;
  const layouts = /* @__PURE__ */ new Map();
  let readValue, pairView;
  const memo = /* @__PURE__ */ new WeakMap();
  const rewrite = (ops) => {
    const existing = memo.get(ops);
    if (existing) return existing;
    const out = [];
    memo.set(ops, out);
    const sites = method?.reads.get(ops);
    const probes = helper?.get(ops);
    let view, cell, owner;
    let previous;
    const sameValue = (op) =>
      slots2.cursor !== void 0 && physicalFunctionIndex(bodies.module, op.funcIdx) === slots2.cursor.sameValue;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (
        owner !== void 0 &&
        (((op.op === "local.tee" || op.op === "local.set") && op.index === owner) ||
          op.op === "block" ||
          op.op === "loop" ||
          op.op === "if" ||
          op.op === "try" ||
          op.op === "try_table")
      )
        owner = void 0;
      const key2 = sites?.get(i);
      const slot = key2 === void 0 ? void 0 : indices.get(key2);
      const probe2 = probes?.get(i);
      const pair = probe2 && helper && inheritedPair(ops, i, helper, slots2.object);
      if (previous && !pair && !preservesPair(op, previous, sameValue)) previous = void 0;
      if (pair) {
        owner = void 0;
        if (tags && index !== void 0 && witness !== void 0 && helper) {
          pairView ??= local5({ kind: "ref_null", typeIdx: slots2.propMap });
          const temp = params + locals.length;
          const region = methodGroup(
            ops,
            i,
            helper,
            slots2,
            lookup2,
            tags,
            index,
            witness,
            pairView,
            temp,
            bodies.module,
            locals,
            rewrite,
          );
          if (region) {
            local5({ kind: "anyref" });
            local5({ kind: "i32" });
            witness = void 0;
            previous = void 0;
            out.push(region.op);
            i += region.count - 1;
            continue;
          }
        }
        const reuse = previous?.owner === pair.owner && previous.parent === pair.parent;
        previous = pair;
        pairView ??= local5({ kind: "ref_null", typeIdx: slots2.propMap });
        const use = descriptorUse(
          [{ op: "local.set", index: pair.cell }, ...ops.slice(i + 7, i + 17)],
          0,
          slots2.propEntry,
        );
        out.push(readInheritedPair(pair, slots2, lookup2, pairView, rewrite, reuse, use));
        i += use ? 16 : 6;
      } else if (probe2) {
        previous = void 0;
        const fallback = [op, ops[i + 1], ops[i + 2], ...lookup2.resolve(probe2)];
        if (probe2.proven && probe2.owner === void 0 && op.op === "local.get") {
          const reuse = owner === op.index;
          owner = op.index;
          view ??= local5({ kind: "ref_null", typeIdx: slots2.propMap });
          cell ??= local5({ kind: "ref_null", typeIdx: slots2.propEntry });
          const use = descriptorUse(ops, i + 4, slots2.propEntry);
          out.push(readOwnLayout(op, slots2, lookup2, lookup2.slotOf(probe2), view, cell, reuse, fallback, use));
          if (use) {
            if (use.save.index === owner) owner = void 0;
            i += 14;
            continue;
          }
        } else out.push(...fallback);
        i += 3;
      } else if (slot !== void 0 && op.op === "local.get") {
        previous = void 0;
        let layout2 = layouts.get(op.index);
        if (layout2 === void 0) {
          layout2 = local5({ kind: "ref_null", typeIdx: slots2.propMap });
          layouts.set(op.index, layout2);
        }
        if (ops === fn.body && i === chain?.start) out.push(chain.guard(layout2, slot, params + locals.length, locals));
        readValue ??= local5({ kind: "anyref" });
        out.push(...bodies.read({ op: "local.get", index: layout2 }, readValue, op, ops[i + 1], ops[i + 2], slot));
        i += 3;
      } else if (structuralWrite(op, slots2)) {
        const value = local5(fields2[op.fieldIdx].type);
        const base = local5({ kind: "ref_null", typeIdx: slots2.object });
        out.push(
          { op: "local.set", index: value },
          { op: "local.tee", index: base },
          { op: "call", funcIdx: bodies.retire },
          { op: "local.get", index: base },
          { op: "local.get", index: value },
          op,
        );
      } else out.push(children(op, rewrite));
    }
    return out;
  };
  const body = rewrite(fn.body);
  if (!helper && locals.length === fn.locals.length) return fn;
  for (const [owner, layout2] of layouts) {
    body.splice(method?.receiver === void 0 ? 0 : 3, 0, ...bodies.view(owner, layout2));
  }
  return { ...fn, body, locals };
}
function specializeReceiverReads(mod, slots2, targets, children) {
  const types = indexPhysicalTypes(mod.types).entries;
  const object2 = types[slots2.object]?.definition;
  const allocation2 = mod.functions[slots2.createWithPrototype]?.body.at(-1);
  if (
    object2?.kind !== "struct" ||
    object2.superTypeIdx !== -1 ||
    object2.final ||
    allocation2?.op !== "struct.new" ||
    allocation2.typeIdx !== slots2.object
  )
    return;
  const frequencies = /* @__PURE__ */ new Map();
  const methods = /* @__PURE__ */ new Map();
  for (const [i, fn] of mod.functions.entries()) {
    const type = types[fn.typeIdx]?.definition;
    if (type?.kind !== "func") continue;
    const method = collectMethod(mod, slots2, targets, fn, type.params, frequencies);
    if (method) methods.set(i, method);
  }
  if ([...frequencies.values()].reduce((a, b) => a + b, 0) < MIN_READS) return;
  const writers = structuralWriters(mod, slots2);
  if (!writers || writers.has(slots2.createWithPrototype)) return;
  const indices = new Map(
    [...frequencies]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_KEYS)
      .map(([key2], i) => [key2, i]),
  );
  const tail = helperLayout(indices.size);
  const helpers = receiverHelperSites(mod, slots2, indices, tail.reserve);
  const writes = targets.fused === void 0 ? void 0 : planReceiverWrites(mod, slots2, indices, tail.reserve);
  const groups = planGroups(mod, slots2, tail, indices);
  const tags = cursorMethodTags(mod, slots2);
  const markers = /* @__PURE__ */ new Map();
  if (tags) {
    for (const id of slots2.cursor.functions) if (helpers.has(id)) markers.set(id, tail.reserve(-1 - id, false));
  }
  const bodies = createReceiverLayoutBodies(mod, slots2, targets, tail.size(), object2, types.length);
  const lookup2 = tail.emit(bodies.module, slots2, types.length, object2.fields.length);
  const ids = canonicalTypes(bodies.module.types, /* @__PURE__ */ new Map(), { id: 0 });
  for (const i of [slots2.object, slots2.propMap, slots2.propEntry, types.length]) {
    if (ids.indexOf(ids[i]) !== ids.lastIndexOf(ids[i])) return;
  }
  for (const i of /* @__PURE__ */ new Set([...methods.keys(), ...writers, ...helpers.keys()])) {
    const fn = mod.functions[i];
    const signature = types[fn.typeIdx]?.definition;
    if (signature?.kind !== "func") return;
    const method = methods.get(i);
    const chain =
      signature.results.length === 1
        ? trailingFieldTests(mod, types, slots2, targets.fused, fn.body, method?.reads.get(fn.body))
        : void 0;
    bodies.module.functions[i] = rewriteFunction(
      fn,
      signature.params.length,
      object2.fields,
      slots2,
      bodies,
      children,
      indices,
      lookup2,
      helpers.get(i),
      chain,
      method,
      tags,
      i,
      markers.get(i),
    );
  }
  return {
    module: bodies.module,
    argumentsLayout: {
      receiverType: types.length,
      field: object2.fields.length,
      misses: mod.globals.length + 1,
      receiver: slots2.receiver,
      propMap: slots2.propMap,
    },
    bindFields: (complete) => {
      if (targets.fused === void 0) return complete;
      const bound = specializeModuleFields(complete, slots2, targets.fused, children, bodies);
      const written = writes ? writes(bound, types.length, lookup2.direct, children) : bound;
      return groups ? groups(written, lookup2) : written;
    },
  };
}

// src/backend/wasmgc/program/record-construction.ts
var local3 = (op, i) => op?.op === "local.get" && op.index === i;
var miss7 = { op: "br_if", depth: 0 };
var nil2 = { op: "ref.null.eq" };
var anyref3 = { kind: "anyref" };
function undefinedResult(mod, fn, global4) {
  if (fn.body.at(-1)?.op !== "return" || mod.globals[global4]?.mutable !== false) return false;
  const seen = /* @__PURE__ */ new WeakSet();
  const pending = [{ ops: fn.body, depth: 0 }];
  for (const { ops, depth: depth2 } of pending) {
    if (seen.has(ops)) continue;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "return") {
        const input = ops[i - 1];
        const from = input?.op === "call" ? mod.functions[physicalFunctionIndex(mod, input.funcIdx)]?.body : void 0;
        const result = from?.length === 1 ? from[0] : input;
        if (result?.op !== "global.get" || result.index !== global4) return false;
      }
      if (
        op.op === "return_call" ||
        op.op === "return_call_ref" ||
        op.op === "br_table" ||
        op.op === "try_table" ||
        ((op.op === "br" || op.op === "br_if") && op.depth >= depth2)
      )
        return false;
      walkChildren(op, (child) => pending.push({ ops: child, depth: depth2 + 1 }));
    }
  }
  return true;
}
function straightBridge(block, undefinedGlobal) {
  return (
    local3(block.body[10], 1) &&
    block.body
      .slice(12, -2)
      .every(
        (op) =>
          op.op === "local.get" ||
          op.op === "i32.const" ||
          op.op === "ref.null.eq" ||
          (op.op === "global.get" && op.index === undefinedGlobal),
      )
  );
}
function buildHelper(s, wrapper, block, entry, factory, count, self) {
  const bag = count,
    map = count + 1,
    cell = count + 2,
    key2 = count + 3,
    proto = count + 4;
  return {
    name: "__try_construct_record_" + entry + "_" + (count - 2),
    typeIdx: wrapper.typeIdx,
    exported: false,
    locals: [
      { name: "bag", type: anyref3 },
      { name: "map", type: nullable(s.propMap) },
      { name: "cell", type: nullable(s.propEntry) },
      { name: "key", type: anyref3 },
      { name: "proto", type: anyref3 },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...block.body.slice(0, 10),
          localGet(1),
          { op: "ref.cast", typeIdx: self },
          field(self, CLOSURE_BAG_FIELD_IDX),
          localSet(bag),
          ...checkedMap(s, bag, map),
          localGet(bag),
          { op: "ref.cast", typeIdx: s.object },
          field(s.object, OBJECT_FIELD.flags),
          i32Const(NOT_CONSTRUCTOR),
          { op: "i32.and" },
          miss7,
          { op: "global.get", index: s.records.prototypeKey },
          localSet(key2),
          ...liveField(s, { map, cell }, key2),
          localTee(proto),
          { op: "ref.test", typeIdx: s.object },
          { op: "i32.eqz" },
          miss7,
          localGet(proto),
          { op: "call", funcIdx: factory },
          localSet(0),
          ...block.body.slice(10, -1),
          { op: "drop" },
          localGet(0),
          { op: "return" },
        ],
      },
      nil2,
    ],
  };
}
var reload = (save, read) => save?.op === "local.set" && local3(read, save.index);
function knownKindBranch(ops, start, value, kind, checks, target2) {
  const stack = [];
  const bits = /* @__PURE__ */ new Map();
  for (let i = start; i < ops.length; i++) {
    const op = ops[i];
    if (local3(op, value)) {
      const predicate = ops[++i],
        id = target2(predicate);
      if (id === checks.isUndefined) stack.push(kind === "undefined");
      else if (
        predicate?.op === "ref.is_null" ||
        id === checks.isFunction ||
        (id !== void 0 && checks.primitive.has(id))
      )
        stack.push(false);
      else return;
    } else if (op.op === "local.set" && op.index !== value && stack.length) bits.set(op.index, stack.pop());
    else if (op.op === "local.get" && bits.has(op.index)) stack.push(bits.get(op.index));
    else if (op.op === "i32.eqz" && stack.length) stack.push(!stack.pop());
    else if (op.op === "i32.or" && stack.length >= 2) {
      const right = stack.pop();
      stack.push(stack.pop() || right);
    } else if (
      op.op === "if" &&
      op.blockType.kind === "val" &&
      op.blockType.type.kind === "anyref" &&
      op.else &&
      stack.length === 1
    ) {
      return { next: i + 1, selected: stack[0] ? op.then : op.else, spills: bits };
    } else return;
  }
}
function allocationPath(b, proto, target2, checks, factory) {
  const first = knownKindBranch(b, 5, proto, "object", checks, target2);
  if (!first) return;
  const stored = /* @__PURE__ */ new Set([proto, ...first.spills.keys()]);
  let ops = first.selected;
  for (;;) {
    const call2 = ops[1];
    if (local3(ops[0], proto) && call2?.op === "call" && call2.funcIdx === factory) {
      const save = ops[2];
      if (ops.length !== 4 || save?.op !== "local.set" || !reload(save, ops[3])) return;
      stored.add(save.index);
      return { next: first.next, stored };
    }
    const arm = knownKindBranch(ops, 0, proto, "object", checks, target2);
    if (!arm) return;
    for (const index of arm.spills.keys()) stored.add(index);
    if (ops.length !== arm.next) {
      const save = ops[arm.next];
      if (ops.length !== arm.next + 2 || save?.op !== "local.set" || !reload(save, ops[arm.next + 1])) return;
      stored.add(save.index);
    }
    ops = arm.selected;
  }
}
function keepsReceiver(ops, receiver, answer, checks, target2) {
  if (answer === receiver) return false;
  const arm = knownKindBranch(ops, 0, answer, "undefined", checks, target2);
  return (
    arm?.next === ops.length &&
    !arm.spills.has(receiver) &&
    arm.selected.length === 1 &&
    local3(arm.selected[0], receiver)
  );
}
function ordinaryTail(body, checks, target2) {
  const end = body.length;
  const branch = body[end - 2],
    loaded = body[end - 4],
    test3 = body[end - 3];
  if (
    body[end - 1]?.op !== "return" ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "val" ||
    branch.blockType.type.kind !== "anyref"
  )
    return;
  let ops = branch.then;
  if (checks.closureLayout !== void 0 && target2(ops[1]) === checks.closureLayout) {
    const [arg, , layout2, choice, save2, result2] = ops;
    if (
      ops.length !== 6 ||
      arg?.op !== "local.get" ||
      layout2?.op !== "if" ||
      layout2.then.length !== 1 ||
      layout2.then[0]?.op !== "i32.const" ||
      layout2.then[0].value !== 0 ||
      choice?.op !== "if" ||
      !choice.else ||
      !reload(save2, result2) ||
      !local3(choice.else[0], arg.index)
    )
      return;
    ops = choice.else;
  }
  const [fn, check, call2, save, result] = ops;
  if (
    fn?.op !== "local.get" ||
    target2(check) !== checks.constructible ||
    call2?.op !== "if" ||
    !((ops.length === 5 && reload(save, result)) || ops.length === 3)
  )
    return;
  if (test3?.op === "i32.const" && test3.value === 1) return { start: end - 3, fn: fn.index, b: call2.then };
  if (local3(loaded, fn.index) && target2(test3) === checks.isFunction)
    return { start: end - 4, fn: fn.index, b: call2.then };
}
function invocation(tail, s, getter, factory, target2) {
  const { b, fn } = tail;
  const [owner, key2, base, read, proto] = b;
  if (
    !local3(owner, fn) ||
    key2?.op !== "global.get" ||
    key2.index !== s.prototypeKey ||
    !local3(base, fn) ||
    target2(read) !== getter ||
    proto?.op !== "local.set"
  )
    return;
  const path = allocationPath(b, proto.index, target2, s.construction, factory);
  if (!path) return;
  const fresh3 = b[path.next];
  if (fresh3?.op !== "local.set" || !local3(b[path.next + 1], fresh3.index) || !local3(b[path.next + 2], fn)) return;
  path.stored.add(fresh3.index);
  let k = path.next + 2;
  for (; k < b.length; k++) {
    const arg = b[k];
    if (arg.op !== "local.get") break;
    if (path.stored.has(arg.index)) return;
  }
  const call2 = b[k],
    answer = b[k + 1];
  if (call2?.op !== "call" || !call2.prototypeMethod || answer?.op !== "local.set") return;
  if (!keepsReceiver(b.slice(k + 2), fresh3.index, answer.index, s.construction, target2)) return;
  return { args: b.slice(path.next + 2, k), bridge: target2(call2) };
}
function specializeConstructors(mod, slots2, getter, functions, sites) {
  const s = slots2.records;
  if (!s.construction || !literalPropertyKey(mod.globals[s.prototypeKey], slots2.hashedString)) return;
  const table2 = indexPhysicalTypes(mod.types).entries;
  const target2 = (op) =>
    op?.op === "call"
      ? op.funcIdx === sites.factory
        ? sites.factory
        : physicalFunctionIndex(mod, op.funcIdx)
      : void 0;
  const handlers = /* @__PURE__ */ new Map();
  const returns = /* @__PURE__ */ new Map();
  for (const index of sites.callers) {
    const f = functions[index],
      sig = table2[f.typeIdx]?.definition;
    if (sig?.kind !== "func" || sig.results.length !== 1 || sig.results[0]?.kind !== "anyref") continue;
    const tail = ordinaryTail(f.body, s.construction, target2);
    if (!tail) continue;
    const edge = invocation(tail, s, getter, sites.factory, target2);
    if (!edge) continue;
    const fallback = f.body.slice(tail.start, -1);
    let relative = false;
    walkInstructionDag(fallback, ({ op }) => {
      if (op === "br" || op === "br_if" || op === "br_table" || op === "try_table" || op === "rethrow") relative = true;
    });
    if (relative) continue;
    const { bridge, args } = edge;
    let helper = handlers.get(bridge);
    if (helper === void 0) {
      const wrapper = mod.functions[bridge],
        block = wrapper?.body[0];
      if (
        !wrapper?.name.startsWith("__guarded_method_") ||
        wrapper.locals.length ||
        wrapper.exported ||
        block?.op !== "block" ||
        !guardedBridge(block, table2) ||
        !straightBridge(block, s.undefinedGlobal)
      )
        continue;
      const tag = block.body[7],
        self = block.body[11],
        entry = target2(block.body.at(-2));
      if (
        entry === void 0 ||
        tag?.op !== "i32.const" ||
        tag.value !== entry ||
        self?.op !== "ref.cast" ||
        block.body.at(-1)?.op !== "return" ||
        !sites.eligible.get(entry)
      )
        continue;
      if (!returns.has(entry)) returns.set(entry, undefinedResult(mod, mod.functions[entry], s.undefinedGlobal));
      if (!returns.get(entry)) continue;
      const type = table2[wrapper.typeIdx]?.definition;
      if (
        type?.kind !== "func" ||
        type.params.length !== args.length + 1 ||
        type.params.some((t) => t.kind !== "anyref") ||
        type.results.length !== 1 ||
        type.results[0]?.kind !== "anyref"
      )
        continue;
      helper = functions.length;
      functions.push(buildHelper(slots2, wrapper, block, entry, sites.factory, type.params.length, self.typeIdx));
      handlers.set(bridge, helper);
    }
    const tmp = sig.params.length + f.locals.length;
    const construct = [
      nil2,
      ...args,
      { op: "call", funcIdx: helper },
      localTee(tmp),
      { op: "ref.is_null" },
      { op: "if", blockType: { kind: "val", type: anyref3 }, then: fallback, else: [localGet(tmp)] },
      { op: "return" },
    ];
    functions[index] = {
      ...f,
      body: [...f.body.slice(0, tail.start), ...construct],
      locals: [...f.locals, { name: "constructed", type: anyref3 }],
    };
  }
}

// src/backend/wasmgc/program/compact-record-sites.ts
function inspect(body, visit) {
  const definitions = /* @__PURE__ */ new Map();
  const seen = /* @__PURE__ */ new WeakSet();
  function scan(ops) {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.set" || op.op === "local.tee")
        definitions.set(op.index, definitions.has(op.index) ? null : [ops, i - 1]);
      visit(op, ops, i);
      walkChildren(op, scan);
    }
  }
  scan(body);
  return (op) => (op?.op === "local.get" ? definitions.get(op.index) : void 0);
}
function resolve(site) {
  return site && site[0][site[1]];
}
function target(mod, op) {
  return op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : void 0;
}
function smallConstructor(mod, slots2, source, index) {
  let fn = mod.functions[index];
  if (target(mod, fn.body[1]) !== slots2.receiver) {
    const call2 = fn.body.findIndex((op) => op.op === "call");
    if (call2 < 1 || !fn.body.slice(0, call2).every((op) => op.op === "local.get")) return;
    fn = mod.functions[target(mod, fn.body[call2])];
  }
  const [arg, receiver, save] = fn.body;
  if (arg?.op !== "local.get" || target(mod, receiver) !== slots2.receiver || save?.op !== "local.set") return;
  const keys = [];
  const definition = inspect(fn.body, (op, ops, i) => {
    if (target(mod, op) !== source.set) return;
    const base = ops[i - 4],
      owner = ops[i - 1];
    if (
      base?.op === "local.get" &&
      base.index === save.index &&
      owner?.op === "local.get" &&
      owner.index === save.index
    )
      keys.push(ops[i - 3]);
  });
  const distinct = /* @__PURE__ */ new Set();
  for (const input of keys) {
    const key2 = input.op === "global.get" ? input : resolve(definition(input));
    if (key2?.op !== "global.get") return;
    if (!literalPropertyKey(mod.globals[key2.index], slots2.hashedString)) return;
    distinct.add(key2.index);
  }
  if (distinct.size >= 3 && distinct.size <= RECORD_WIDTH) return [...distinct];
}
function specializeRecordAllocations(mod, slots2, source, getter, fused, functions, creator, children) {
  const readers = /* @__PURE__ */ new Set();
  const constructors = /* @__PURE__ */ new Map();
  const candidates = /* @__PURE__ */ new Map();
  for (const [index, fn] of mod.functions.entries()) {
    const writes = [],
      allocations = [];
    const definition = inspect(fn.body, (op, ops, i) => {
      if (op.op === "global.set") writes.push([ops, i]);
      if (target(mod, op) === source.create) allocations.push([ops, i]);
      if (op.op === "call" && op.funcIdx === fused) {
        const previous = ops[i - 5];
        if (previous?.op === "call" && previous.funcIdx === fused) readers.add(index);
      }
    });
    for (const [ops, i] of writes) {
      const write = ops[i],
        value = ops[i - 1];
      if (write.op !== "global.set") continue;
      const origin = resolve(definition(value));
      if (origin?.op === "call") {
        const body = mod.functions[target(mod, origin)].body,
          first = body[0];
        if (body.length === 1 && first?.op === "global.get" && first.index === source.undefinedGlobal) continue;
      }
      const closure = origin?.op === "struct.new" && origin.sourceClosure;
      const entry =
        closure && !constructors.has(write.index) && target(mod, ops[i - 2]) === source.initFunction
          ? physicalFunctionIndex(mod, closure.target)
          : null;
      constructors.set(write.index, entry);
    }
    for (const [ops, i] of allocations) {
      const site = definition(ops[i - 1]);
      if (!site) continue;
      const [a, k] = site,
        base = a[k - 3],
        key2 = a[k - 2],
        owner = a[k - 1];
      if (
        target(mod, a[k]) !== getter ||
        key2?.op !== "global.get" ||
        key2.index !== source.prototypeKey ||
        base?.op !== "local.get" ||
        owner?.op !== "local.get" ||
        base.index !== owner.index
      )
        continue;
      const callee = resolve(definition(base));
      if (callee?.op !== "global.get") continue;
      const sites = candidates.get(index) ?? [];
      sites.push({ site: [ops, i], binding: callee.index });
      candidates.set(index, sites);
    }
  }
  const factory = functions.length;
  const eligible = /* @__PURE__ */ new Map();
  const callers = /* @__PURE__ */ new Set();
  for (const [index, sites] of candidates) {
    let redirect2 = function (ops) {
      const cached = memo.get(ops);
      if (cached) return cached;
      const offsets = selected2.get(ops);
      const out = ops.map((op, i) => (offsets?.has(i) ? { op: "call", funcIdx: factory } : children(op, redirect2)));
      memo.set(ops, out);
      return out;
    };
    var redirect = redirect2;
    const selected2 = /* @__PURE__ */ new WeakMap();
    let matched = false;
    for (const {
      site: [ops, i],
      binding,
    } of sites) {
      const entry = constructors.get(binding);
      if (entry == null) continue;
      if (!eligible.has(entry)) eligible.set(entry, smallConstructor(mod, slots2, source, entry));
      if (!eligible.get(entry)) continue;
      const offsets = selected2.get(ops) ?? /* @__PURE__ */ new Set();
      selected2.set(ops, offsets.add(i));
      matched = true;
    }
    if (!matched || functions[index] !== mod.functions[index]) continue;
    const memo = /* @__PURE__ */ new WeakMap();
    const fn = functions[index];
    functions[index] = { ...fn, body: redirect2(fn.body) };
    callers.add(index);
  }
  if (!callers.size) return;
  functions.push({ ...creator, name: "__create_compact_record", exported: false });
  return { readers, callers, eligible, factory, layouts: [...eligible.values()].filter((keys) => keys !== void 0) };
}

// src/runtime/wasmgc/values/fresh-ordinary-record-body.ts
var slots = FRESH_RECORD_OPERANDS + 1;
var [object, table, cursor, next, depth] = [slots + 1, slots + 2, slots + 3, slots + 4, slots + 5];
var empty6 = { kind: "empty" };
var get5 = (index) => ({ op: "local.get", index });
var set2 = (index) => ({ op: "local.set", index });
var num = (value) => ({ op: "i32.const", value });
var failIf = { op: "if", blockType: empty6, then: [num(0), { op: "return" }] };
var field6 = (d, receiver, fieldIdx) => [get5(receiver), { op: "struct.get", typeIdx: d.objectType, fieldIdx }];
function guardOrdinaryObject(d, receiver) {
  return [
    ...(d.stringWrapperType === void 0
      ? []
      : [get5(receiver), { op: "ref.test", typeIdx: d.stringWrapperType }, failIf]),
    ...field6(d, receiver, OBJECT_FIELD.flags),
    num(~ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nullPrototype),
    { op: "i32.and" },
    failIf,
  ];
}
function guardRecordPrototypes(d, keys, locals, probe2) {
  const { object: object2, cursor: cursor2, next: next2, depth: depth2 } = locals;
  const checkKey = (key2, index) => {
    const fullLookup = [
      get5(cursor2),
      { op: "ref.as_non_null" },
      get5(key2),
      { op: "call", funcIdx: d.findOwn },
      { op: "ref.is_null" },
      { op: "i32.eqz" },
      failIf,
    ];
    return probe2 ? probe2.checkAt(index, fullLookup) : fullLookup;
  };
  return [
    get5(object2),
    set2(cursor2),
    {
      op: "block",
      blockType: empty6,
      body: [
        {
          op: "loop",
          blockType: empty6,
          body: [
            ...field6(d, cursor2, OBJECT_FIELD.proto),
            { op: "local.tee", index: next2 },
            { op: "ref.is_null" },
            {
              op: "if",
              blockType: empty6,
              then: [
                ...field6(d, cursor2, OBJECT_FIELD.flags),
                num(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.nullPrototype),
                { op: "i32.and" },
                { op: "i32.eqz" },
                failIf,
                { op: "br", depth: 2 },
              ],
            },
            get5(next2),
            set2(cursor2),
            ...guardOrdinaryObject(d, cursor2),
            get5(depth2),
            num(4),
            { op: "i32.ge_u" },
            failIf,
            get5(depth2),
            num(1),
            { op: "i32.add" },
            set2(depth2),
            ...field6(d, cursor2, OBJECT_FIELD.count),
            {
              op: "if",
              blockType: empty6,
              then: [
                ...field6(d, cursor2, OBJECT_FIELD.props),
                ...(probe2 ? [{ op: "local.tee", index: probe2.map }] : []),
                { op: "ref.is_null" },
                failIf,
                ...keys.flatMap(checkKey),
              ],
            },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

// src/backend/wasmgc/program/compact-record-shapes.ts
var edgeBits = 9;
var literalProbes = 16;
var multiplier = 2654435761 | 0;
var ref = (typeIdx) => ({ kind: "ref", typeIdx });
var global2 = (index) => ({ op: "global.get", index });
var i323 = { kind: "i32" };
var LOOKUP_ONLY_ORDINAL = -1;
function literalPool(d, globals, hashOffset) {
  const keys = globals.flatMap((key2, index) => {
    const { type, init } = key2;
    const hash2 = init.at(-hashOffset);
    return literalPropertyKey(key2, d.hashedString) &&
      (type.kind === "ref" || type.kind === "ref_null") &&
      hash2?.op === "i32.const"
      ? [{ index, hash: hash2.value }]
      : [];
  });
  const bits = Math.min(13, Math.max(4, Math.ceil(Math.log2(keys.length * 2))));
  const size = 1 << bits;
  const pool = Array.from({ length: size }, () => nil(d.hashedString));
  for (const { index, hash: hash2 } of keys) {
    const start = Math.imul(hash2, multiplier) >>> (32 - bits);
    for (let i = 0; i < literalProbes; i++) {
      const slot = (start + i) & (size - 1);
      if (pool[slot].op !== "ref.null") continue;
      pool[slot] = global2(index);
      break;
    }
  }
  return { bits, pool };
}
function probe(bits, limit, index, budget, body, shape) {
  return [
    i32Const(multiplier),
    { op: "i32.mul" },
    i32Const(32 - bits),
    { op: "i32.shr_u" },
    localSet(index),
    i32Const(limit),
    localSet(budget),
    ...whileLoopInstrs([
      ...body,
      localGet(budget),
      i32Const(1),
      { op: "i32.sub" },
      localTee(budget),
      { op: "i32.eqz" },
      ifEmpty([nil(shape), { op: "return" }]),
      localGet(index),
      i32Const(1),
      { op: "i32.add" },
      i32Const((1 << bits) - 1),
      { op: "i32.and" },
      localSet(index),
    ]),
  ];
}
function transition(d, edges, literals, bits) {
  const { at, locals } = localSlotTable(4, {
    hash: { name: "hash", type: i323 },
    slot: { name: "slot", type: i323 },
    budget: { name: "budget", type: i323 },
    candidate: { name: "candidate", type: nullable(d.shape) },
    literal: { name: "literal", type: i323 },
  });
  const keyHash = 3;
  return {
    name: "__record_transition",
    typeIdx: literals + 1,
    exported: false,
    locals,
    body: [
      localGet(0),
      field(d.shape, 2),
      i32Const(16777619),
      { op: "i32.mul" },
      localGet(keyHash),
      { op: "i32.xor" },
      localTee(at.hash),
      localGet(at.hash),
      i32Const(16),
      { op: "i32.shr_u" },
      { op: "i32.xor" },
      ...probe(
        edgeBits,
        8,
        at.slot,
        at.budget,
        [
          global2(d.emptyShape + 1),
          localGet(at.slot),
          { op: "array.get", typeIdx: edges },
          localTee(at.candidate),
          { op: "ref.is_null" },
          { op: "br_if", depth: 1 },
          localGet(at.candidate),
          field(d.shape, 0),
          localGet(0),
          { op: "ref.eq" },
          localGet(at.candidate),
          field(d.shape, 1),
          localGet(1),
          { op: "ref.eq" },
          { op: "i32.and" },
          ifEmpty([localGet(at.candidate), { op: "return" }]),
        ],
        d.shape,
      ),
      // An unverified append may reuse an existing edge, never create one.
      localGet(2),
      i32Const(LOOKUP_ONLY_ORDINAL),
      { op: "i32.eq" },
      ifEmpty([nil(d.shape), { op: "return" }]),
      localGet(keyHash),
      ...probe(
        bits,
        literalProbes,
        at.literal,
        at.budget,
        [
          global2(d.emptyShape + 2),
          localGet(at.literal),
          { op: "array.get", typeIdx: literals },
          localGet(1),
          { op: "ref.eq" },
          { op: "br_if", depth: 1 },
        ],
        d.shape,
      ),
      global2(d.emptyShape + 1),
      localGet(at.slot),
      localGet(0),
      localGet(1),
      localGet(at.hash),
      ...recordSlots.flatMap((i) => [
        localGet(2),
        i32Const(i),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: nullable(d.hashedString) },
          then: [localGet(1)],
          else: [localGet(0), shapeKey(d, i)],
        },
      ]),
      { op: "struct.new", typeIdx: d.shape },
      localTee(at.candidate),
      { op: "array.set", typeIdx: edges },
      localGet(at.candidate),
    ],
  };
}
function installRecordShapes(d, { types, globals, functions }, edges, stringFields) {
  const literals = edges + 1;
  const { bits, pool } = literalPool(d, globals, stringFields - HASHED_STRING_HASH_FIELD + 1);
  types.push(
    { kind: "array", name: "$RecordTransitions", element: nullable(d.shape), mutable: true },
    { kind: "array", name: "$RecordLiterals", element: { kind: "eqref" }, mutable: false },
    { kind: "func", params: [ref(d.shape), nullable(d.hashedString), i323, i323], results: [nullable(d.shape)] },
  );
  globals.push(
    {
      name: "emptyRecordShape",
      type: ref(d.shape),
      mutable: false,
      init: [
        nil(d.shape),
        nil(d.hashedString),
        i32Const(0),
        ...recordSlots.map(() => nil(d.hashedString)),
        { op: "struct.new", typeIdx: d.shape },
      ],
    },
    {
      name: "recordTransitions",
      type: ref(edges),
      mutable: false,
      init: [i32Const(1 << edgeBits), { op: "array.new_default", typeIdx: edges }],
    },
    {
      name: "recordLiterals",
      type: ref(literals),
      mutable: false,
      init: [...pool, { op: "array.new_fixed", typeIdx: literals, length: pool.length }],
    },
  );
  functions.push(transition(d, edges, literals, bits));
  return () =>
    globals.push({
      name: "initialShape" + globals.length,
      type: ref(d.shape),
      mutable: true,
      init: [global2(d.emptyShape)],
    }) - 1;
}

// src/backend/wasmgc/program/compact-record-access.ts
var test2 = (typeIdx) => ({ op: "ref.test", typeIdx });
var cast2 = (typeIdx) => ({ op: "ref.cast", typeIdx });
var brIf = (depth2) => ({ op: "br_if", depth: depth2 });
var miss8 = brIf(0);
var eqz7 = { op: "i32.eqz" };
var ret3 = { op: "return" };
var hash = (d) => field(d.hashedString, HASHED_STRING_HASH_FIELD);
function parentLocals(d, first) {
  const i325 = { kind: "i32" };
  return localSlotTable(first, {
    cursor: { name: "cursor", type: nullable(d.object) },
    next: { name: "parent", type: nullable(d.object) },
    depth: { name: "depth", type: i325 },
    map: { name: "liveMap", type: nullable(d.propMap) },
    entry: { name: "entry", type: nullable(d.propEntry) },
    occupiedKey: { name: "occupiedKey", type: { kind: "anyref" } },
    occupiedHash: { name: "occupiedHash", type: i325 },
    probe: { name: "probe", type: i325 },
  });
}
function parentGuard(d, keys, object2, at) {
  const types = { entryTypeIdx: d.propEntry, mapTypeIdx: d.propMap, hashedStringType: d.hashedString };
  const block = (body) => ({ op: "block", blockType: { kind: "empty" }, body });
  const checkAt = (index, fullLookup) => {
    const hash2 = keys[index].keyHash;
    return [
      localGet(hash2),
      localSet(at.probe),
      block([block([proveHashedOwnAbsence(types, { ...at, hash: hash2 }, 2), { op: "br", depth: 1 }]), ...fullLookup]),
    ];
  };
  return guardRecordPrototypes(
    { objectType: d.object, findOwn: d.findOwn, stringWrapperType: d.stringWrapper },
    keys.map(({ key: key2 }) => key2),
    { object: object2, cursor: at.cursor, next: at.next, depth: at.depth },
    { map: at.map, checkAt },
  );
}
function absentOnParents(d, typeIdx) {
  const { at, locals } = parentLocals(d, 3);
  return {
    name: "__record_absent_on_parents",
    typeIdx,
    exported: false,
    locals,
    body: [...parentGuard(d, [{ key: 1, keyHash: 2 }], 0, at), i32Const(1)],
  };
}
function publish(d, owner, length) {
  return [
    localGet(owner),
    i32Const(length),
    store(d.object, OBJECT_FIELD.count),
    localGet(owner),
    i32Const(length),
    store(d.object, OBJECT_FIELD.nextSeq),
    i32Const(1),
    ret3,
  ];
}
function advance(d, parent, { key: key2, keyHash }, ordinal, pending, depth2) {
  return [
    ...parent,
    localGet(key2),
    cast2(d.hashedString),
    ordinal,
    localGet(keyHash),
    { op: "call", funcIdx: d.transition },
    localTee(pending),
    { op: "ref.is_null" },
    brIf(depth2),
  ];
}
function install(d, owner, pending) {
  return [localGet(owner), localGet(pending), { op: "ref.as_non_null" }, store(d.record, d.offset)];
}
function initialRow(d, keys, pending, last) {
  return {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      { op: "global.get", index: last },
      localSet(pending),
      ...keys.flatMap(({ key: key2 }, i) => [
        localGet(pending),
        shapeKey(d, i),
        localGet(key2),
        cast2(d.hashedString),
        { op: "ref.eq" },
        ...(i ? [{ op: "i32.and" }] : []),
      ]),
      brIf(0),
      ...keys.flatMap((key2, i) =>
        advance(
          d,
          i ? [localGet(pending), { op: "ref.as_non_null" }] : [{ op: "global.get", index: d.emptyShape }],
          key2,
          i32Const(i),
          pending,
          1,
        ),
      ),
      localGet(pending),
      { op: "ref.as_non_null" },
      { op: "global.set", index: last },
    ],
  };
}
function fresh2(d, owner, initializer, parents, last, local5) {
  const pending = local5(nullable(d.shape));
  const values = FRESH_RECORD_VALUES[initializer];
  const keys = values.map((_, i) => ({ key: i + 1, keyHash: local5({ kind: "i32" }) }));
  return [
    localGet(owner),
    field(d.object, OBJECT_FIELD.count),
    miss8,
    ...keys.flatMap(({ key: key2, keyHash }) => [
      localGet(key2),
      test2(d.hashedString),
      eqz7,
      miss8,
      localGet(key2),
      cast2(d.hashedString),
      hash(d),
      localTee(keyHash),
      eqz7,
      miss8,
    ]),
    ...parentGuard(d, keys, owner, parents),
    initialRow(d, keys, pending, last),
    ...install(d, owner, pending),
    ...values.flatMap((value, i) => storeValue(d, owner, i, value, "append")),
    ...publish(d, owner, values.length),
  ];
}
function readOrSet(d, a) {
  const { owner, key: key2, keyHash, length, pending, absent, undefinedGlobal } = a;
  const write = pending !== void 0;
  const count = [localGet(owner), field(d.object, OBJECT_FIELD.count), localSet(length)];
  const scanDepth = write ? 1 : 0;
  const scan = [
    ...recordSlots.flatMap((i) => [
      localGet(key2),
      localGet(owner),
      ...readKey(d, i),
      { op: "ref.eq" },
      ifEmpty(
        write ? [...storeValue(d, owner, i, 2, "replace"), i32Const(1), ret3] : [...loadValue(d, owner, i), ret3],
      ),
    ]),
    ...(write ? [localGet(length), i32Const(RECORD_WIDTH), { op: "i32.ge_u" }, brIf(scanDepth)] : count),
    ...(write ? [localGet(keyHash)] : [localGet(key2), hash(d), localTee(keyHash)]),
    eqz7,
    brIf(scanDepth),
    ...recordSlots.flatMap((i) => [
      localGet(length),
      i32Const(i),
      { op: "i32.gt_u" },
      ifEmpty([localGet(owner), ...readKey(d, i), hash(d), localGet(keyHash), { op: "i32.eq" }, brIf(scanDepth + 1)]),
    ]),
  ];
  return [
    ...(write
      ? [
          localGet(3),
          test2(d.record),
          eqz7,
          miss8,
          localGet(owner),
          localGet(3),
          cast2(d.record),
          { op: "ref.eq" },
          eqz7,
          miss8,
        ]
      : []),
    localGet(1),
    test2(d.hashedString),
    eqz7,
    miss8,
    localGet(1),
    cast2(d.hashedString),
    localSet(key2),
    // The exact parent and key prove own absence. Prototypes remain mutable.
    ...(write
      ? [
          ...count,
          localGet(owner),
          field(d.record, d.offset),
          localGet(key2),
          i32Const(LOOKUP_ONLY_ORDINAL),
          localGet(key2),
          hash(d),
          localTee(keyHash),
          { op: "call", funcIdx: d.transition },
          localTee(pending),
          { op: "ref.is_null" },
          ifEmpty(scan),
        ]
      : scan),
    localGet(owner),
    localGet(key2),
    localGet(keyHash),
    { op: "call", funcIdx: absent },
    eqz7,
    miss8,
    ...(write
      ? [
          localGet(pending),
          { op: "ref.is_null" },
          ifEmpty(advance(d, [localGet(owner), field(d.record, d.offset)], a, localGet(length), pending, 1)),
          ...install(d, owner, pending),
          ...recordSlots.flatMap((i) => [
            localGet(length),
            i32Const(i),
            { op: "i32.eq" },
            ifEmpty([...storeValue(d, owner, i, 2, "append"), ...publish(d, owner, i + 1)]),
          ]),
        ]
      : [{ op: "global.get", index: undefinedGlobal }, ret3]),
  ];
}
function replacePair(d, owner, position, previous) {
  const decline = [{ op: "ref.null", typeIdx: ORDINARY_OBJECT_DESCRIPTOR_ENCODING.noneHeap }, ret3];
  const match3 = (key2, hit) => ({
    op: "block",
    blockType: { kind: "empty" },
    body: [
      ...recordSlots.flatMap((i) => [
        localGet(key2),
        cast2(d.hashedString),
        localGet(owner),
        ...readKey(d, i),
        { op: "ref.eq" },
        ifEmpty([...hit(i), { op: "br", depth: 1 }]),
      ]),
      ...decline,
    ],
  });
  return [
    localGet(1),
    test2(d.hashedString),
    eqz7,
    ifEmpty(decline),
    localGet(2),
    test2(d.hashedString),
    eqz7,
    ifEmpty(decline),
    match3(2, (i) => [i32Const(i), localSet(position)]),
    match3(1, (i) => [
      ...loadValue(d, owner, i),
      localTee(previous),
      { op: "ref.is_null" },
      ifEmpty(decline),
      ...storeValue(d, owner, i, 3, "replace"),
    ]),
    ...recordSlots.flatMap((i) => [
      localGet(position),
      i32Const(i),
      { op: "i32.eq" },
      ifEmpty([...storeValue(d, owner, i, 4, "replace"), localGet(previous), ret3]),
    ]),
    { op: "unreachable" },
  ];
}
function guardLiveRecord(d, receiver, owner) {
  return [
    localGet(receiver),
    test2(d.record),
    eqz7,
    miss8,
    localGet(receiver),
    cast2(d.record),
    localTee(owner),
    field(d.object, OBJECT_FIELD.props),
    { op: "ref.is_null" },
    eqz7,
    miss8,
    localGet(owner),
    field(d.object, OBJECT_FIELD.flags),
    miss8,
    { op: "global.get", index: d.state },
    i32Const(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss8,
  ];
}
function recordAccess(fn, arity, d, absent, undefinedGlobal, kind, initialShape) {
  const locals = [...fn.locals];
  const local5 = (type) => arity + locals.push({ type, name: "rc" + locals.length }) - 1;
  const owner = local5({ kind: "ref_null", typeIdx: d.record });
  const initializer = kind !== "get" && kind !== "set" && kind !== "replace";
  const parents = parentLocals(d, owner + 1);
  if (initializer) locals.push(...parents.locals);
  const body = [
    ...guardLiveRecord(d, 0, owner),
    ...(initializer
      ? fresh2(d, owner, kind, parents.at, initialShape(), local5)
      : kind === "replace"
        ? replacePair(d, owner, local5({ kind: "i32" }), local5({ kind: "anyref" }))
        : readOrSet(d, {
            owner,
            pending: kind === "set" ? local5(nullable(d.shape)) : void 0,
            absent,
            undefinedGlobal,
            key: local5({ kind: "ref_null", typeIdx: d.hashedString }),
            keyHash: local5({ kind: "i32" }),
            length: local5({ kind: "i32" }),
          })),
  ];
  return { ...fn, locals, body: [{ op: "block", blockType: { kind: "empty" }, body }, ...fn.body] };
}

// src/backend/wasmgc/program/compact-record-reads.ts
var empty7 = { kind: "empty" };
var width = 5;
function readGroup(ops, start, receiver, fused, layouts) {
  const reads2 = [];
  for (let i = start; i < ops.length && reads2.length < RECORD_WIDTH; i += width) {
    const base = ops[i],
      key2 = ops[i + 1],
      call2 = ops[i + 3],
      save = ops[i + 4];
    if (
      base?.op !== "local.get" ||
      base.index !== receiver ||
      key2?.op !== "global.get" ||
      ops[i + 2]?.op !== "i32.const" ||
      call2?.op !== "call" ||
      call2.funcIdx !== fused ||
      save?.op !== "local.set"
    )
      break;
    reads2.push({ key: key2, save });
    if (save.index === receiver) break;
  }
  if (reads2.length < 2) return;
  const layout2 = layouts.find((keys) => reads2.every(({ key: key2 }) => keys.includes(key2.index)));
  if (layout2) return reads2.map(({ key: key2, save }) => ({ key: key2, save, slot: layout2.indexOf(key2.index) }));
}
function groupRecordReads(fn, arity, d, fused, layouts, children) {
  const owner = arity + fn.locals.length;
  const memo = /* @__PURE__ */ new WeakMap();
  let used = false;
  function rewrite(ops) {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out = [];
    memo.set(ops, out);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op.op === "local.get" && ops[i + width + 3]?.op === "call") {
        const group = readGroup(ops, i, op.index, fused, layouts);
        if (group) {
          const end = i + width * group.length;
          const checks = guardLiveRecord(d, op.index, owner);
          for (const { key: key2, slot } of group) {
            checks.push(
              localGet(owner),
              ...readKey(d, slot),
              key2,
              { op: "ref.cast", typeIdx: d.hashedString },
              { op: "ref.eq" },
              { op: "i32.eqz" },
              { op: "br_if", depth: 0 },
            );
          }
          for (const { save, slot } of group) checks.push(...loadValue(d, owner, slot), save);
          checks.push({ op: "br", depth: 1 });
          out.push({
            op: "block",
            blockType: empty7,
            body: [{ op: "block", blockType: empty7, body: checks }, ...ops.slice(i, end)],
          });
          used = true;
          i = end - 1;
          continue;
        }
      }
      out.push(children(op, rewrite));
    }
    return out;
  }
  const body = rewrite(fn.body);
  return used ? { ...fn, locals: [...fn.locals, { name: "readGroupOwner", type: nullable(d.record) }], body } : fn;
}

// src/backend/wasmgc/program/compact-records.ts
function mapReaders(mod, d) {
  const readers = /* @__PURE__ */ new Set();
  for (const [i, fn] of mod.functions.entries()) {
    let unknown = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "struct.get" && op.typeIdx === d.object && op.fieldIdx === OBJECT_FIELD.props) readers.add(i);
      if (op.op === "struct.set" && op.typeIdx === d.object && op.fieldIdx === OBJECT_FIELD.props && i !== d.grow)
        unknown = true;
    });
    if (unknown) return;
  }
  return readers;
}
function exposeMap(fn, arity, d, expand, children) {
  const memo = /* @__PURE__ */ new WeakMap();
  const base = arity + fn.locals.length;
  const read = mapRead(d, expand, base, base + 1);
  function rewrite(a) {
    const cached = memo.get(a);
    if (cached) return cached;
    const out = [];
    memo.set(a, out);
    for (const op of a) {
      if (op.op === "struct.get" && op.typeIdx === d.object && op.fieldIdx === OBJECT_FIELD.props) out.push(...read);
      else out.push(children(op, rewrite));
    }
    return out;
  }
  return {
    ...fn,
    locals: [
      ...fn.locals,
      { name: "mapOwner", type: nullable(d.object) },
      { name: "originalTable", type: nullable(d.propMap) },
    ],
    body: rewrite(fn.body),
  };
}
function allocation(fn, mod, d) {
  const [base, cast3, create] = fn.body;
  if (
    fn.body.length !== 3 ||
    base?.op !== "local.get" ||
    base.index !== 0 ||
    cast3?.op !== "ref.cast" ||
    cast3.typeIdx !== d.object ||
    create?.op !== "call" ||
    physicalFunctionIndex(mod, create.funcIdx) !== d.createWithPrototype
  )
    return;
  return {
    ...fn,
    body: [
      base,
      cast3,
      field(d.object, OBJECT_FIELD.count),
      i32Const(MIN_PROTOTYPE_SIZE),
      { op: "i32.lt_u" },
      ifEmpty(allocateRecord(d)),
      ...fn.body,
    ],
  };
}
function profileProbe(fast, object2) {
  const i = fast.body.findIndex(
    (op) => op.op === "struct.get" && op.typeIdx === object2 && op.fieldIdx === OBJECT_FIELD.props,
  );
  const save = fast.body[i + 1];
  if (i < 0 || save?.op !== "local.set") return;
  return {
    ...fast,
    body: [
      ...fast.body.slice(0, i + 2),
      localGet(save.index),
      { op: "ref.is_null" },
      { op: "br_if", depth: 0 },
      ...fast.body.slice(i + 2),
    ],
  };
}
function compactRecords(mod, slots2, getter, fused, fast, children) {
  const old = { module: mod, fast };
  const source = slots2.records;
  if (!source || mod.imports.length) return old;
  const guarded2 = profileProbe(fast, slots2.object);
  if (!guarded2) return old;
  const table2 = indexPhysicalTypes(mod.types).entries;
  const parent = table2[slots2.object]?.definition;
  if (
    parent?.kind !== "struct" ||
    parent.final ||
    parent.superTypeIdx !== -1 ||
    parent.fields.length !== Object.keys(OBJECT_FIELD).length
  )
    return old;
  const props = parent.fields[OBJECT_FIELD.props]?.type;
  if (props?.kind !== "ref_null" || props.typeIdx !== slots2.propMap) return old;
  const string = table2[slots2.hashedString]?.definition;
  if (string?.kind !== "struct") return old;
  const tail = table2.length,
    shape = tail + 1,
    record = shape + 1;
  const d = {
    ...slots2,
    tail,
    shape,
    record,
    offset: parent.fields.length,
    emptyShape: mod.globals.length,
    transition: mod.functions.length + 2,
  };
  const creator = allocation(mod.functions[source.create], mod, d);
  if (!creator) return old;
  const readers = mapReaders(mod, d);
  if (!readers?.has(slots2.findOwn) || !readers.has(getter) || !readers.has(fused) || !readers.has(source.fresh))
    return old;
  const types = [...mod.types, tailType(), shapeType(d), recordType(parent, d)];
  const ids = canonicalTypes(types, /* @__PURE__ */ new Map(), { id: 0 });
  for (const i of [shape, record, d.object, d.propMap, d.propEntry, d.hashedString]) {
    if (ids.indexOf(ids[i]) !== ids.lastIndexOf(ids[i])) return old;
  }
  const functions = [...mod.functions];
  const expand = functions.length,
    absent = expand + 1;
  types.push(
    { kind: "func", params: [nullable(record)], results: [nullable(d.propMap)] },
    {
      kind: "func",
      params: [nullable(d.object), nullable(d.hashedString), { kind: "i32" }],
      results: [{ kind: "i32" }],
    },
  );
  for (const i of readers) {
    const fn = functions[i],
      sig = table2[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = exposeMap(fn, sig.params.length, d, expand, children);
  }
  functions.push(materializer(d, record + 1), absentOnParents(d, record + 2));
  const globals = [...mod.globals];
  const initialShape = installRecordShapes(d, { types, globals, functions }, record + 3, string.fields.length);
  for (const [i, kind] of [
    [getter, "get"],
    [fused, "get"],
    ...(source.fieldRead === void 0 ? [] : [[source.fieldRead, "get"]]),
    [source.set, "set"],
    ...(source.replace === void 0 ? [] : [[source.replace, "replace"]]),
    ...slots2.initializers.map((i2) => [
      i2,
      i2 === source.fresh ? DISTINCT_RECORD_INITIALIZER : SHARED_RECORD_INITIALIZER,
    ]),
  ]) {
    const fn = functions[i],
      sig = table2[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return old;
    functions[i] = recordAccess(fn, sig.params.length, d, absent, source.undefinedGlobal, kind, initialShape);
  }
  const sites = specializeRecordAllocations(mod, slots2, source, getter, fused, functions, creator, children);
  if (!sites) return old;
  specializeConstructors(mod, slots2, getter, functions, sites);
  for (const i of sites.readers) {
    const fn = functions[i];
    const sig = table2[fn.typeIdx]?.definition;
    if (sig?.kind === "func") functions[i] = groupRecordReads(fn, sig.params.length, d, fused, sites.layouts, children);
  }
  return { module: { ...mod, types, functions, globals }, fast: guarded2 };
}

// src/backend/wasmgc/program/cursor-guard-proofs.ts
var miss9 = { op: "br_if", depth: 0 };
var eqz8 = { op: "i32.eqz" };
var anyref4 = { kind: "anyref" };
function guarded(type, hit, fallback) {
  return {
    op: "block",
    blockType: { kind: "val", type },
    body: [{ op: "block", blockType: { kind: "empty" }, body: [...hit, { op: "br", depth: 1 }] }, ...fallback],
  };
}
function hintedLookup(slots2, at, call2) {
  return [
    localSet(at.key),
    localSet(at.owner),
    guarded(
      nullable(slots2.propEntry),
      [
        localGet(at.key),
        { op: "ref.test", typeIdx: slots2.hashedString },
        eqz8,
        miss9,
        localGet(at.owner),
        field(slots2.object, OBJECT_FIELD.props),
        localTee(at.map),
        { op: "ref.is_null" },
        miss9,
        ...hintedPropertyCell(slots2, at, at.key),
        localGet(at.cell),
        field(slots2.propEntry, PROP_ENTRY_FIELD.flags),
        i32Const(ORDINARY_OBJECT_DESCRIPTOR_ENCODING.tombstone),
        { op: "i32.and" },
        miss9,
        localGet(at.cell),
      ],
      [localGet(at.owner), { op: "ref.as_non_null" }, localGet(at.key), call2],
    ),
  ];
}
function sourceIdentity(typeIdx, actual, expected, call2) {
  return [
    localSet(expected),
    localSet(actual),
    guarded(
      { kind: "i32" },
      [
        localGet(actual),
        { op: "ref.test", typeIdx },
        eqz8,
        miss9,
        localGet(expected),
        { op: "ref.test", typeIdx },
        eqz8,
        miss9,
        localGet(actual),
        { op: "ref.cast", typeIdx },
        localGet(expected),
        { op: "ref.cast", typeIdx },
        { op: "ref.eq" },
        eqz8,
        miss9,
        i32Const(1),
      ],
      [localGet(actual), localGet(expected), call2],
    ),
  ];
}
function specializeCursorGuards(mod, slots2, children) {
  const cursor2 = slots2?.cursor;
  if (!slots2 || !cursor2) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const functions = [...mod.functions];
  const methods = cursorMethodTags(mod, slots2);
  for (const index of cursor2.functions) {
    const fn = functions[index];
    const signature = types[fn.typeIdx]?.definition;
    if (signature?.kind !== "func") continue;
    const locals = [...fn.locals];
    const local5 = (name, type) => signature.params.length + locals.push({ name, type }) - 1;
    let probe2, actual, expected;
    const memo = /* @__PURE__ */ new WeakMap();
    const rewrite = (ops) => {
      const known = memo.get(ops);
      if (known) return known;
      const out = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (op.op === "local.tee" && methods) {
          const proof = methods(index, ops, i);
          if (proof) {
            out.push(...proof.body);
            i += proof.consumed - 1;
            continue;
          }
        }
        if (op.op === "call") {
          const target2 = physicalFunctionIndex(mod, op.funcIdx);
          if (target2 === slots2.findOwn) {
            probe2 ??= {
              owner: local5("cursorOwner", nullable(slots2.object)),
              key: local5("cursorKey", anyref4),
              map: local5("cursorMap", nullable(slots2.propMap)),
              cell: local5("cursorCell", nullable(slots2.propEntry)),
            };
            const use = descriptorUse(ops, i + 1, slots2.propEntry);
            if (use) {
              out.push(localSet(probe2.key), localSet(probe2.owner), {
                op: "block",
                blockType: { kind: "empty" },
                body: [
                  {
                    op: "block",
                    blockType: { kind: "empty" },
                    body: [
                      localGet(probe2.key),
                      { op: "ref.test", typeIdx: slots2.hashedString },
                      eqz8,
                      miss9,
                      localGet(probe2.owner),
                      field(slots2.object, OBJECT_FIELD.props),
                      localTee(probe2.map),
                      { op: "ref.is_null" },
                      miss9,
                      ...hintedPropertyCell(slots2, probe2, probe2.key),
                      localGet(probe2.cell),
                      ...use.check,
                      miss9,
                      localGet(probe2.cell),
                      use.save,
                      { op: "br", depth: 1 },
                    ],
                  },
                  localGet(probe2.owner),
                  { op: "ref.as_non_null" },
                  localGet(probe2.key),
                  op,
                  ...use.slow,
                ],
              });
              i += 11;
              continue;
            }
            out.push(...hintedLookup(slots2, probe2, op));
            continue;
          }
          const source = ops[i - 2];
          if (
            target2 === cursor2.sameValue &&
            source?.op === "struct.get" &&
            source.typeIdx === cursor2.methodBag &&
            source.fieldIdx === ASCII_METHOD_IDENTITY_FIELD &&
            ops[i - 1]?.op === "local.get"
          ) {
            actual ??= local5("cursorIdentity", anyref4);
            expected ??= local5("cursorExpected", anyref4);
            out.push(...sourceIdentity(slots2.hashedString, actual, expected, op));
            continue;
          }
        }
        out.push(children(op, rewrite));
      }
      return out;
    };
    const body = rewrite(fn.body);
    if (methods || locals.length > fn.locals.length) functions[index] = { ...fn, locals, body };
  }
  return { ...mod, functions };
}

// src/backend/wasmgc/program/fused-property-read.ts
var slotsByTypes2 = /* @__PURE__ */ new WeakMap();
var anyref5 = { kind: "anyref" };
var i324 = { kind: "i32" };
var local4 = (index) => ({ op: "local.get", index });
var global3 = (index) => ({ op: "global.get", index });
var constant = (value) => ({ op: "i32.const", value });
function fusePropertyReads(original, closed, training, finalize = (mod) => mod) {
  const withoutSites = (mod = closed) => {
    const complete2 = finalize(mod);
    return training ? profileOwnDataReads(complete2, training) : complete2;
  };
  const slots2 = slotsByTypes2.get(original.types);
  if (!slots2 || closed.imports.length) return withoutSites();
  const entries = indexPhysicalTypes(closed.types).entries;
  const signature = (index) => {
    const fn = closed.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : void 0;
  };
  const getter = closed.functions[slots2.get];
  const getterType = signature(slots2.get);
  if (
    getterType?.params.length !== 3 ||
    getterType.params.some((param) => param.kind !== "anyref") ||
    getterType.results.length !== 1 ||
    getterType.results[0]?.kind !== "anyref"
  )
    return withoutSites();
  const receiverReads = (mod, layout3, fused2) =>
    layout3 && !layout3.recordsOnly
      ? specializeReceiverReads(mod, layout3, { get: slots2.get, fused: fused2 }, rewriteChildren)
      : void 0;
  const direct = (layout3) => {
    const consumed2 =
      slots2.numbers && slots2.probes?.length
        ? fusePropertyConsumers(closed, slots2.numbers, slots2.probes, layout3?.object, rewriteChildren)
        : closed;
    return withoutSites(
      specializeCursorGuards(receiverReads(consumed2, layout3)?.module ?? consumed2, layout3, rewriteChildren),
    );
  };
  if (!("guard" in slots2)) return direct(slots2.receiverLayout);
  const normalizeType = signature(slots2.normalize);
  const message = normalizeType?.params[1];
  const otherMessage = normalizeType?.params[2];
  if (
    normalizeType?.params.length !== 3 ||
    normalizeType.params[0]?.kind !== "anyref" ||
    normalizeType.results.length !== 1 ||
    normalizeType.results[0]?.kind !== "anyref" ||
    message?.kind !== "ref_null" ||
    otherMessage?.kind !== "ref_null" ||
    message.typeIdx !== otherMessage.typeIdx
  )
    return withoutSites();
  const [fast, ...slow] = getter.body;
  const guardBody = closed.functions[slots2.guard]?.body;
  const [guardInput, objectTest] = guardBody ?? [];
  if (
    guardInput?.op !== "local.get" ||
    guardInput.index !== 0 ||
    objectTest?.op !== "ref.test" ||
    guardBody?.length !== 2 ||
    fast?.op !== "block"
  )
    return withoutSites();
  const [, , , realmMiss, base, stash, test3, invert, objectMiss] = fast.body;
  if (
    realmMiss?.op !== "br_if" ||
    realmMiss.depth !== 0 ||
    base?.op !== "local.get" ||
    base.index !== 0 ||
    stash?.op !== "local.tee" ||
    test3?.op !== "ref.test" ||
    test3.typeIdx !== objectTest.typeIdx ||
    invert?.op !== "i32.eqz" ||
    objectMiss?.op !== "br_if" ||
    objectMiss.depth !== 0
  )
    return withoutSites();
  let fastUsesReceiver = false;
  walkInstructionDag([fast], (op) => {
    if (isLocalAccess(op) && op.index === 2) fastUsesReceiver = true;
  });
  if (fastUsesReceiver) return withoutSites();
  const helper = closed.functions.length;
  const tableType = entries.length;
  const table2 = closed.globals.length;
  const diagnosticSlots = [];
  const pairs = /* @__PURE__ */ new Map();
  const isCall = directCallMatcher(closed);
  const isGlobal = (op) => op?.op === "global.get" && !closed.globals[op.index]?.mutable;
  const diagnosticSlot = (undefinedMessage, nullMessage) => {
    let second = pairs.get(undefinedMessage);
    if (!second) pairs.set(undefinedMessage, (second = /* @__PURE__ */ new Map()));
    const existing = second.get(nullMessage);
    if (existing !== void 0) return existing;
    const index = diagnosticSlots.length;
    second.set(nullMessage, index);
    diagnosticSlots.push(global3(undefinedMessage), global3(nullMessage));
    return index;
  };
  const owners = training && /* @__PURE__ */ new Set();
  const functions = closed.functions.map((fn, functionIndex) => {
    const reads2 = /* @__PURE__ */ new Map();
    let containsGuard = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "local.get") reads2.set(op.index, (reads2.get(op.index) ?? 0) + 1);
      if (isCall(op, slots2.guard)) containsGuard = true;
    });
    if (!containsGuard) return fn;
    const memo = /* @__PURE__ */ new WeakMap();
    const rewrite = (ops) => {
      const existing = memo.get(ops);
      if (existing) return existing;
      const result2 = [];
      memo.set(ops, result2);
      for (let cursor2 = 0; cursor2 < ops.length; cursor2++) {
        const op = ops[cursor2];
        const guard = ops[cursor2 + 1];
        const branch = ops[cursor2 + 2];
        const key2 = ops[cursor2 + 3];
        const receiver = ops[cursor2 + 4];
        const get6 = ops[cursor2 + 5];
        if (
          op.op === "local.get" &&
          isCall(guard, slots2.guard) &&
          branch?.op === "if" &&
          branch.blockType.kind === "val" &&
          branch.blockType.type.kind === "anyref" &&
          branch.then.length === 1 &&
          branch.then[0]?.op === "local.get" &&
          branch.then[0].index === op.index &&
          branch.else?.length === 6 &&
          (key2?.op === "local.get" || isGlobal(key2)) &&
          receiver?.op === "local.get" &&
          receiver.index === op.index &&
          isCall(get6, slots2.get)
        ) {
          const [raw, undef, nil3, normalize, store2, read] = branch.else;
          if (
            raw?.op === "local.get" &&
            raw.index === op.index &&
            undef?.op === "global.get" &&
            isGlobal(undef) &&
            nil3?.op === "global.get" &&
            isGlobal(nil3) &&
            isCall(normalize, slots2.normalize) &&
            store2?.op === "local.set" &&
            read?.op === "local.get" &&
            read.index === store2.index &&
            reads2.get(read.index) === 1 &&
            (key2?.op !== "local.get" || key2.index !== store2.index) &&
            diagnosticSlots.length < 4096
          ) {
            owners?.add(functionIndex);
            const index = diagnosticSlot(undef.index, nil3.index);
            result2.push(op, key2, constant(index), { ...get6, funcIdx: helper });
            cursor2 += 5;
            continue;
          }
        }
        result2.push(rewriteChildren(op, rewrite));
      }
      return result2;
    };
    return { ...fn, body: rewrite(fn.body) };
  });
  const layout2 =
    slots2.receiverLayout && objectTest.typeIdx === slots2.receiverLayout.object ? slots2.receiverLayout : void 0;
  if (!diagnosticSlots.length) return direct(layout2);
  const shift = (ops) =>
    ops.map((op) => (isLocalAccess(op) && op.index >= 2 ? { ...op, index: op.index + 1 } : rewriteChildren(op, shift)));
  const readMessage = (offset) => [
    global3(table2),
    local4(2),
    ...(offset ? [constant(offset), { op: "i32.add" }] : []),
    { op: "array.get", typeIdx: tableType },
  ];
  functions.push({
    name: "__get_with_property_read_base",
    typeIdx: tableType + 1,
    locals: [{ name: "originalReceiver", type: anyref5 }, ...getter.locals],
    body: [
      ...shift([fast]),
      local4(0),
      { op: "local.set", index: 3 },
      local4(0),
      objectTest,
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          local4(0),
          ...readMessage(0),
          ...readMessage(1),
          { op: "call", funcIdx: slots2.normalize },
          { op: "local.set", index: 0 },
          // The selected base can now have an own data hit. Keep the receiver in local 3.
          ...shift(normalizedOwnRead(fast, getter)),
        ],
      },
      ...shift(slow),
    ],
    exported: false,
  });
  const emitted = {
    ...closed,
    functions,
    types: [
      ...closed.types,
      { kind: "array", name: "PropertyReadMessages", element: message, mutable: false },
      { kind: "func", params: [anyref5, anyref5, i324], results: [anyref5] },
    ],
    globals: [
      ...closed.globals,
      {
        name: "propertyReadMessages",
        type: { kind: "ref", typeIdx: tableType },
        mutable: false,
        init: [...diagnosticSlots, { op: "array.new_fixed", typeIdx: tableType, length: diagnosticSlots.length }],
      },
    ],
  };
  const getters = [slots2.get, helper, ...(slots2.probes ?? [])];
  const consumed = slots2.numbers
    ? fusePropertyConsumers(emitted, slots2.numbers, getters, objectTest.typeIdx, rewriteChildren)
    : emitted;
  const receivers = receiverReads(consumed, layout2, helper);
  const fused = receivers?.module ?? consumed;
  const result = layout2?.records
    ? compactRecords(fused, layout2, slots2.get, helper, fast, rewriteChildren)
    : { module: fused, fast };
  const bound = receivers ? receivers.bindFields(result.module) : result.module;
  const fields2 =
    receivers && layout2?.fieldTest
      ? fuseFieldTests(bound, layout2, layout2.fieldTest, helper, rewriteChildren)
      : bound;
  const complete = finalize(specializeCursorGuards(fields2, layout2, rewriteChildren));
  const moved = receivers && passReceiverArguments(complete, receivers.argumentsLayout);
  if (owners && moved) {
    for (const [original2, body] of moved.entries) if (owners.delete(original2)) owners.add(body);
    for (const [wrapper, body] of moved.inlined) if (owners.has(body)) owners.add(wrapper);
  }
  return training
    ? profileOwnDataReads(complete, training, {
        fast: result.fast,
        getter,
        helper,
        owners,
        rewriteChildren,
      })
    : complete;
}

// src/backend/wasmgc/program/cold-branches.ts
function candidate(mod, fn, sig, uses, arm) {
  const params = [];
  const args = [];
  const inputs = /* @__PURE__ */ new Map();
  const type = (i) => sig.params[i] ?? fn.locals[i - sig.params.length]?.type;
  let throws = 0,
    size = 0;
  function input(op, t) {
    args.push(op);
    return localGet(params.push(t) - 1);
  }
  function lower(ops, depth2) {
    if (depth2 > 12) return;
    const out = [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i],
        next2 = ops[i + 1];
      if (++size > 192 || op.sourcePos !== void 0) return;
      switch (op.op) {
        case "if": {
          if (op.blockType.kind === "type") return;
          const yes = lower(op.then, depth2 + 1);
          const no = op.else && lower(op.else, depth2 + 1);
          if (!yes || (op.else && !no)) return;
          out.push({ ...op, then: yes, else: no });
          break;
        }
        case "local.set":
          if (
            next2?.op !== "local.get" ||
            next2.sourcePos !== void 0 ||
            next2.index !== op.index ||
            uses.get(op.index) !== 2 ||
            type(op.index)?.kind !== "anyref"
          )
            return;
          i++;
          break;
        case "local.get": {
          const t = type(op.index);
          if (t?.kind !== "anyref") return;
          const saved = inputs.get(op.index);
          if (saved !== void 0) out.push(localGet(saved));
          else {
            inputs.set(op.index, params.length);
            out.push(input(op, t));
          }
          break;
        }
        case "global.get": {
          const g = mod.globals[op.index];
          out.push(next2?.op === "call" && ops[i + 2]?.op === "throw" && g && !g.mutable ? input(op, g.type) : op);
          break;
        }
        case "i32.const":
          out.push(next2?.op === "call" ? input(op, { kind: "i32" }) : op);
          break;
        case "throw":
          throws++;
          out.push(op);
          break;
        case "call":
        case "ref.is_null":
        case "i32.ne":
        case "i32.eqz":
        case "unreachable":
          out.push(op);
          break;
        default:
          return;
      }
    }
    return out;
  }
  const body = lower(arm, 0);
  if (body && throws >= 3 && size >= 42 && params.length <= 16) return { args, params, body };
}
function replaceArms(fn, sites) {
  const lists = /* @__PURE__ */ new Map();
  function visit(ops) {
    let dst = lists.get(ops);
    if (!dst) lists.set(ops, (dst = []));
    return dst;
  }
  const body = visit(fn.body);
  for (const [source, out] of lists) {
    for (const op of source) {
      const replacement = op.op === "if" && sites.get(op);
      if (op.op === "if" && replacement) out.push({ ...op, then: visit(op.then), else: replacement });
      else out.push(rewriteChildren(op, visit));
    }
  }
  return { ...fn, body };
}
function collect(mod, entries) {
  const groups = /* @__PURE__ */ new Map();
  for (const [index, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    const choices = /* @__PURE__ */ new Set();
    const uses = /* @__PURE__ */ new Map();
    walkInstructionDag(fn.body, (op) => {
      if (isLocalAccess(op)) uses.set(op.index, (uses.get(op.index) ?? 0) + 1);
      if (
        op.op === "if" &&
        op.blockType.kind === "val" &&
        op.blockType.type.kind === "anyref" &&
        op.else?.[0]?.op === "local.get" &&
        op.else[1]?.op === "call" &&
        op.else[2]?.op === "if"
      )
        choices.add(op);
    });
    for (const branch of choices) {
      const arm = candidate(mod, fn, sig, uses, branch.else);
      if (!arm) continue;
      const key2 = JSON.stringify([arm.params, arm.body]);
      const group = groups.get(key2) ?? { arm, sites: [] };
      group.sites.push({ index, branch, args: arm.args });
      groups.set(key2, group);
    }
  }
  return groups;
}
function survivingSites(mod, groups) {
  const pending = /* @__PURE__ */ new Map();
  for (const { sites } of groups.values()) {
    if (sites.length < 2) continue;
    for (const site of sites) {
      const byBranch = pending.get(site.index) ?? /* @__PURE__ */ new Map();
      byBranch.set(site.branch, site);
      pending.set(site.index, byBranch);
    }
  }
  const live = /* @__PURE__ */ new Set();
  for (const [index, byBranch] of pending) {
    const lists = /* @__PURE__ */ new Set([mod.functions[index].body]);
    for (const ops of lists) {
      for (const op of ops) {
        const site = op.op === "if" && byBranch.get(op);
        if (site) {
          live.add(site);
          lists.add(site.branch.then);
        } else walkChildren(op, (child) => lists.add(child));
      }
    }
  }
  return live;
}
function outlineFailureArms(mod) {
  if (mod.imports.length) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types];
  const functions = [...mod.functions];
  const edits = /* @__PURE__ */ new Map();
  let nextType = entries.length;
  const groups = collect(mod, entries);
  const live = survivingSites(mod, groups);
  for (const { arm, sites: candidates } of groups.values()) {
    const sites = candidates.filter((site) => live.has(site));
    if (sites.length < 2) continue;
    const funcIdx = functions.length;
    types.push({ kind: "func", params: arm.params, results: [{ kind: "anyref" }] });
    functions.push({
      name: "__cold_write_" + (funcIdx - mod.functions.length + 1),
      locals: [],
      typeIdx: nextType++,
      exported: false,
      body: arm.body,
    });
    for (const { index, branch, args } of sites) {
      const changes = edits.get(index) ?? /* @__PURE__ */ new Map();
      changes.set(branch, [...args, { op: "call", funcIdx }]);
      edits.set(index, changes);
    }
  }
  if (!edits.size) return mod;
  for (const [index, changes] of edits) functions[index] = replaceArms(functions[index], changes);
  return { ...mod, functions, types };
}

// src/backend/wasmgc/program/internal-gc-carriers.ts
function finalizeInternalGcProgram(mod, profiling) {
  const closed = internalGcCarriers(mod);
  if (closed === mod) return profiling ? profileOwnDataReads(mod, profiling) : mod;
  return fusePropertyReads(mod, liftInvocationContext(closed), profiling, (fused) =>
    specializeNumberRegions(mod, outlineFailureArms(fused)),
  );
}
var ANY = { kind: "anyref" };
var scalar = (t) => ["i32", "i64", "f32", "f64"].includes(t.kind);
function internalGcCarriers(mod) {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref"))
    return mod;
  const flat = indexPhysicalTypes(mod.types).entries;
  const publicTypes = /* @__PURE__ */ new Set();
  const addressTaken = /* @__PURE__ */ new Set();
  const addr = (index) => addressTaken.add(mod.functions[physicalFunctionIndex(mod, index)].typeIdx);
  for (const { desc } of mod.exports) {
    switch (desc.kind) {
      case "memory":
        break;
      case "global":
        if (!scalar(mod.globals[desc.index].type)) return mod;
        break;
      case "func": {
        const index = mod.functions[physicalFunctionIndex(mod, desc.index)].typeIdx;
        const d = flat[index].definition,
          t = d.kind === "sub" ? d.type : d;
        if (t.kind !== "func" || !t.params.every(scalar) || !t.results.every(scalar)) return mod;
        publicTypes.add(index);
        break;
      }
      default:
        return mod;
    }
  }
  let eligible = true,
    conversions = 0;
  const value = (t) => {
    if (t.kind === "ref_extern" || ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0)) eligible = false;
    return t.kind === "externref" ? ANY : t;
  };
  const definition = (t) => {
    switch (t.kind) {
      case "func":
        return { ...t, params: t.params.map(value), results: t.results.map(value) };
      case "array":
        return { ...t, element: value(t.element) };
      case "struct":
        return { ...t, fields: t.fields.map((f) => ({ ...f, type: value(f.type) })) };
      case "sub":
        return { ...t, type: definition(t.type) };
      case "rec":
        return { ...t, types: t.types.map(definition) };
    }
  };
  const types = mod.types.map(definition);
  if (!eligible) return mod;
  const memo = /* @__PURE__ */ new WeakMap();
  function body(ops) {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out = [];
    memo.set(ops, out);
    for (let op of ops) {
      if (op.op === "extern.convert_any" || op.op === "any.convert_extern") {
        conversions++;
        continue;
      }
      if ("blockType" in op && op.blockType.kind === "val")
        op = { ...op, blockType: { kind: "val", type: value(op.blockType.type) } };
      switch (op.op) {
        case "block":
        case "loop":
        case "try_table":
          op = { ...op, body: body(op.body) };
          break;
        case "if":
          op = { ...op, then: body(op.then), ...(op.else && { else: body(op.else) }) };
          break;
        case "try":
          op = {
            ...op,
            body: body(op.body),
            catches: op.catches.map((c) => ({ ...c, body: body(c.body) })),
            ...(op.catchAll && { catchAll: body(op.catchAll) }),
          };
          break;
        case "ref.func":
          addr(op.funcIdx);
          break;
        case "ref.null.extern":
          op = { op: "ref.null.eq", sourcePos: op.sourcePos };
          break;
        case "ref.null":
          if (op.typeIdx === -17) op = { op: "ref.null.eq", sourcePos: op.sourcePos };
          else if (op.typeIdx === -14) op = { ...op, typeIdx: -15 };
          break;
        case "ref.cast":
        case "ref.cast_null":
        case "ref.test":
          if (op.typeIdx === -17 || op.typeIdx === -14) op = { ...op, typeIdx: op.typeIdx - 1 };
          break;
      }
      out.push(op);
    }
    return out;
  }
  const functions = mod.functions.map((f) => ({
    ...f,
    locals: f.locals.map((l) => ({ ...l, type: value(l.type) })),
    body: body(f.body),
  }));
  const globals = mod.globals.map((g) => ({ ...g, type: value(g.type), init: body(g.init) }));
  const elements = mod.elements.map((e) => {
    e.funcIndices.forEach(addr);
    return { ...e, offset: body(e.offset) };
  });
  if (!eligible || !conversions) return mod;
  const groups = /* @__PURE__ */ new Map(),
    next2 = { id: 0 };
  const before = canonicalTypes(mod.types, groups, next2),
    after = canonicalTypes(types, groups, next2);
  if ([...publicTypes].some((i) => before[i] !== after[i])) return mod;
  for (const i of addressTaken) {
    const d = flat[i].definition;
    if (d.kind === "sub" && d.superType !== null) addressTaken.add(d.superType);
  }
  const observable = /* @__PURE__ */ new Set();
  const original = /* @__PURE__ */ new Map();
  const collisions = /* @__PURE__ */ new Set();
  for (const [i, id] of after.entries()) {
    const d = flat[i].definition;
    if ((d.kind === "sub" ? d.type : d).kind !== "func" || addressTaken.has(i)) observable.add(id);
    if (original.has(id) && original.get(id) !== before[i]) collisions.add(id);
    original.set(id, before[i]);
  }
  if ([...collisions].some((id) => observable.has(id))) return mod;
  return { ...mod, types, functions, globals, elements };
}
export { emitBinary, finalizeInternalGcProgram };
