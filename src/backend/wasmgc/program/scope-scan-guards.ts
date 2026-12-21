// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { scopeScanGuardTargets } from "../../../shared/contracts/scope-scan-guard.js";
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  localSlotTable,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { I31_HEAP_TYPE } from "../../../runtime/wasmgc/values/prototype-receiver-bodies.js";
import { rewriteChildren, walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { privateMethodTag } from "./guarded-prototype-methods.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

type Tag = NonNullable<ReturnType<typeof privateMethodTag>>;
const empty = { kind: "empty" } as const;
const miss: Instr = { op: "br_if", depth: 0 };
const eqz: Instr = { op: "i32.eqz" };
const isNull: Instr = { op: "ref.is_null" };
const call = (funcIdx: number): Instr => ({ op: "call", funcIdx });

interface ScopeLayout {
  readonly receiverType: number;
  readonly receiverField: number;
  readonly indices: ReadonlyMap<number, number>;
  readonly scanKeys?: ReadonlyMap<number, number>;
}
type Cached = Omit<ScopeLayout, "indices" | "scanKeys"> & {
  readonly entries: readonly number[];
  readonly scanView?: number;
};
const ARITY = 20;
const KEYS = [2, 3, 4, 13, 14] as const;
const MASKS = [11, 12, 18, 19] as const;

export function buildScopeScanGuard(
  typeIdx: number,
  slots: NativeReceiverSlots,
  scan: number,
  equal: number,
  tags: readonly Tag[],
  elementField: number | undefined,
  cached: Cached | undefined,
): WasmFunction {
  const { object, propEntry, findOwn, state } = slots;
  const nullable = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
  const { at, locals } = localSlotTable(ARITY, {
    owner: { name: "owner", type: nullable(cached?.receiverType ?? object) },
    parent: { name: "parent", type: nullable(object) },
    entry: { name: "entry", type: nullable(propEntry) },
    view: { name: "view", type: nullable(receiverViewType(slots)) },
    closure: { name: "closure", type: { kind: "anyref" } },
    bits: { name: "bits", type: { kind: "anyref" } },
  });
  const read = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
  const find = (base: number, key: number): Instr[] => [get(base), { op: "ref.as_non_null" }, get(key), call(findOwn)];
  const ordinary = (base: number): Instr[] => [
    get(base),
    read(object, OBJECT_FIELD.flags),
    miss,
    get(base),
    read(object, OBJECT_FIELD.props),
    isNull,
    miss,
  ];
  function check(tag: Tag, index: number): Instr[] {
    const accessor = index < 2 || index === 4;
    const key = KEYS[index]!;
    return [
      ...(cached
        ? [
            get(at.view),
            n(cached.entries[index]!),
            { op: "array.get", typeIdx: receiverViewType(slots) } as const,
            set(at.entry),
          ]
        : [...find(at.owner, key), tee(at.entry), isNull, ifEmpty([...find(at.parent, key), set(at.entry)])]),
      get(at.entry),
      isNull,
      miss,
      get(at.entry),
      read(propEntry, PROP_ENTRY_FIELD.flags),
      n(flags.accessor | flags.tombstone),
      { op: "i32.and" },
      n(accessor ? flags.accessor : 0),
      { op: "i32.ne" },
      miss,
      get(at.entry),
      read(propEntry, accessor ? PROP_ENTRY_FIELD.get : PROP_ENTRY_FIELD.value),
      tee(at.closure),
      { op: "ref.test", typeIdx: tag.type },
      eqz,
      miss,
      get(at.closure),
      { op: "ref.cast", typeIdx: tag.type },
      read(tag.type, tag.field),
      n(tag.tag),
      { op: "i32.ne" },
      miss,
    ];
  }
  const all = elementField !== undefined && tags.length === 5;
  const objectGuard: Instr[] = cached
    ? [
        get(0),
        { op: "ref.test", typeIdx: cached.receiverType },
        eqz,
        miss,
        get(0),
        { op: "ref.cast", typeIdx: cached.receiverType },
        tee(at.owner),
        read(cached.receiverType, cached.receiverField),
        tee(at.view),
        isNull,
        miss,
        get(at.owner),
        read(object, OBJECT_FIELD.flags),
        miss,
      ]
    : [
        get(0),
        { op: "ref.test", typeIdx: object },
        eqz,
        miss,
        get(0),
        { op: "ref.cast", typeIdx: object },
        set(at.owner),
        ...ordinary(at.owner),
        get(at.owner),
        read(object, OBJECT_FIELD.proto),
        tee(at.parent),
        isNull,
        miss,
        ...ordinary(at.parent),
      ];
  const exclusion: Instr[] = all
    ? [
        tee(at.bits),
        isNull,
        miss,
        get(at.bits),
        get(8),
        call(elementField),
        tee(at.bits),
        { op: "ref.test", typeIdx: I31_HEAP_TYPE },
        eqz,
        miss,
        get(at.bits),
        { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
        { op: "i31.get_s" },
        get(16),
        get(17),
        isNull,
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [n(0)],
          else: [
            get(17),
            { op: "ref.test", typeIdx: I31_HEAP_TYPE },
            eqz,
            { op: "br_if", depth: 1 },
            get(17),
            { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
            { op: "i31.get_s" },
          ],
        },
        { op: "i32.or" },
        { op: "i32.and" },
        eqz,
      ]
    : [isNull, eqz];
  return {
    name: cached ? "__try_scope_scan_guard_cached" : "__try_scope_scan_guard",
    typeIdx,
    exported: false,
    locals,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          { op: "global.get", index: state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss,
          get(1),
          get(5),
          call(equal),
          miss,
          get(1),
          get(6),
          call(equal),
          miss,
          ...(all ? [get(1), get(15), call(equal), miss] : []),
          ...objectGuard,
          ...MASKS.slice(0, all ? 4 : 2).flatMap((mask): Instr[] => [
            get(mask),
            isNull,
            get(mask),
            { op: "ref.test", typeIdx: I31_HEAP_TYPE },
            { op: "i32.or" },
            eqz,
            miss,
          ]),
          ...tags.flatMap(check),
          get(0),
          get(7),
          get(8),
          get(9),
          get(10),
          ...(cached?.scanView === undefined ? [] : [get(at.view)]),
          call(cached?.scanView ?? scan),
          ...exclusion,
          { op: "return" },
        ],
      },
      n(0),
    ],
  };
}

/** A plan name can only predict a closure. The specialization checks the
 * immutable tag on the current descriptor before relying on its body. */
export function specializeScopeScanGuards<M extends PhysicalModuleStorage>(
  mod: M,
  slots?: NativeReceiverSlots,
  layout?: ScopeLayout,
  scanView?: number,
): M {
  const probe = slots?.cursor?.scopeGuard,
    scan = slots?.cursor?.arrayScan,
    equal = slots?.cursor?.scopeNameEqual;
  if (!slots || probe === undefined || scan === undefined || equal === undefined || mod.imports.length) return mod;
  const calls = directCallMatcher(mod);
  const known = new Map<string, Tag | null>();
  const sites = new Map<Instr, { targets: readonly string[]; entries?: readonly number[]; scansSameKeys: boolean }>();
  const elementField = slots.cursor?.scopeField;
  const visited = new WeakSet<Instr[]>();
  for (const fn of mod.functions) {
    const lists = new Set([fn.body]);
    for (const ops of lists) {
      if (visited.has(ops)) continue;
      visited.add(ops);
      for (const [i, op] of ops.entries()) {
        walkChildren(op, (child) => lists.add(child));
        if (op.op === "struct.new" && op.sourceClosure?.method) {
          const tag = privateMethodTag(op);
          if (!tag) continue;
          const id = op.sourceClosure.method;
          known.set(id, known.has(id) ? null : tag);
        }
        if (op.op !== "call" || !calls(op, probe)) continue;
        const targets = scopeScanGuardTargets(op.prototypeMethod);
        if (!targets || (targets.length === 5 && elementField === undefined)) continue;
        const operands = ops.slice(i - ARITY, i);
        const simple =
          i >= ARITY &&
          operands.every(
            (arg) =>
              arg.op === "local.get" ||
              arg.op === "global.get" ||
              arg.op === "i32.const" ||
              arg.op === "ref.null" ||
              arg.op === "ref.null.eq",
          );
        const scanArg = [0, 7, 8, 9, 10];
        const scansSameKeys = [...(layout?.scanKeys ?? [])].every(([param, index]) => {
          const key = operands[scanArg[param]!];
          return simple && key?.op === "global.get" && key.index === index;
        });
        const entries = KEYS.slice(0, targets.length).map((index) => {
          const key = operands[index];
          return simple && key?.op === "global.get" && literalPropertyKey(mod.globals[key.index], slots.hashedString)
            ? layout?.indices.get(key.index)
            : undefined;
        });
        // Calls shared between instruction buffers may have different arguments.
        const old = sites.get(op);
        sites.set(op, {
          targets,
          scansSameKeys: scansSameKeys && (old?.scansSameKeys ?? true),
          entries: !old && entries.every((index) => index !== undefined) ? entries : undefined,
        });
      }
    }
  }
  if (!sites.size) return mod;
  const replacements = new Map<Instr, Instr>();
  const helpers = new Map<string, number>();
  const functions = [...mod.functions];
  for (const [site, { targets, entries, scansSameKeys }] of sites) {
    if (!scansSameKeys) continue;
    const tags = targets.map((id) => known.get(id));
    if (!tags.every((tag) => tag !== undefined && tag !== null)) continue;
    const key = JSON.stringify([tags, entries]);
    let helper = helpers.get(key);
    if (helper === undefined) {
      helper = functions.length;
      helpers.set(key, helper);
      functions.push(
        buildScopeScanGuard(
          mod.functions[probe]!.typeIdx,
          slots,
          scan,
          equal,
          tags,
          elementField,
          layout && entries
            ? { receiverType: layout.receiverType, receiverField: layout.receiverField, entries, scanView }
            : undefined,
        ),
      );
    }
    replacements.set(site, { op: "call", funcIdx: helper, sourcePos: site.sourcePos });
  }
  if (!replacements.size) return mod;
  const arrays = new Map<Instr[], Instr[]>();
  function visit(ops: Instr[]) {
    let rewritten = arrays.get(ops);
    if (!rewritten) arrays.set(ops, (rewritten = []));
    return rewritten;
  }
  for (const [index, fn] of mod.functions.entries()) functions[index] = { ...fn, body: visit(fn.body) };
  for (const [ops, rewritten] of arrays)
    for (const op of ops) rewritten.push(replacements.get(op) ?? rewriteChildren(op, visit));
  return { ...mod, functions };
}
