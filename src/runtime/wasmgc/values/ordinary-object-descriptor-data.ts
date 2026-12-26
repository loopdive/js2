// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { detachMappedArgument } from "./mapped-argument-bodies.js";
import { buildDescriptorCurrentLookup, buildStringCompatibleDescriptorReturn } from "./string-exotic-define-body.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import {
  descriptorFlagBit,
  descriptorTypeError,
  type OrdinaryDescriptorResources,
} from "./ordinary-object-descriptor-common.js";

type NewDataSlots = Pick<OrdinaryDescriptorResources, "objectTypeIdx" | "objGrowIdx" | "objInsertIdx">;

/** Whether one entry more fills a table with `load` entries and tombstones over 7/10 of its `capacity`. */
export const lacksRoom = (load: readonly NeutralInstr[], capacity: readonly NeutralInstr[]): NeutralInstr[] => [
  ...load,
  { op: "i32.const", value: 1 },
  { op: "i32.add" },
  { op: "i32.const", value: 10 },
  { op: "i32.mul" },
  ...capacity,
  { op: "i32.const", value: 7 },
  { op: "i32.mul" },
  { op: "i32.ge_s" },
];

/** The shared insertion suffix after the caller has proved a new own data property is allowed. */
export function buildOrdinaryObjectNewDataEntry(
  { objectTypeIdx, objGrowIdx, objInsertIdx }: NewDataSlots,
  { object, load, capacity, sequence }: { object: number; load: number; capacity: number; sequence: number },
  {
    key,
    value,
    attributes,
    onGrow = [],
  }: {
    key: readonly NeutralInstr[];
    value: readonly NeutralInstr[];
    attributes: readonly NeutralInstr[];
    onGrow?: readonly NeutralInstr[];
  },
): NeutralInstr[] {
  const get = (index: number): PlainInstr => ({ op: "local.get", index });
  const put = (index: number): PlainInstr => ({ op: "local.set", index });
  const n = (value: number): PlainInstr => ({ op: "i32.const", value });
  const owner: NeutralInstr[] = [get(object), { op: "object.non_null" }];
  const field = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: objectTypeIdx, field: fieldIdx });
  return [
    ...owner,
    field(OBJECT_FIELD.count),
    ...owner,
    field(OBJECT_FIELD.tombstones),
    { op: "i32.add" },
    put(load),
    ...owner,
    field(OBJECT_FIELD.props),
    { op: "sequence.length" },
    put(capacity),
    // Include tombstones when deciding whether to rehash.
    ...lacksRoom([get(load)], [get(capacity)]),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...owner, { op: "call", funcIdx: objGrowIdx }, ...onGrow],
    },
    ...owner,
    field(OBJECT_FIELD.nextSeq),
    put(sequence),
    ...owner,
    get(sequence),
    n(1),
    { op: "i32.add" },
    { op: "record.set", type: objectTypeIdx, field: OBJECT_FIELD.nextSeq },
    ...owner,
    ...key,
    ...value,
    ...attributes,
    get(sequence),
    { op: "call", funcIdx: objInsertIdx },
  ];
}

/** Validate before any descriptor mutation, including all non-configurable transitions. */
function buildOrdinaryObjectDataPreflight(d: OrdinaryDescriptorResources): NeutralInstr[] {
  const { objectTypeIdx, propEntryTypeIdx } = d;
  const {
    writable: FLAG_WRITABLE,
    enumerable: FLAG_ENUMERABLE,
    configurable: FLAG_CONFIGURABLE,
    accessor: FLAG_ACCESSOR,
    nonExtensible: OBJ_FLAG_NONEXTENSIBLE,
  } = d.flags;
  const HOST_WRITABLE_SPECIFIED = 8;
  const HOST_ENUMERABLE_SPECIFIED = 16;
  const HOST_CONFIGURABLE_SPECIFIED = 32;
  const HOST_HAS_VALUE = 128;
  return [
    // e = __obj_find(o, key)  (local 11)
    ...buildDescriptorCurrentLookup(d, 4, 1, 11),
    { op: "local.tee", index: 11 },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      // current is undefined (new property): §10.1.6.3 step 2 — reject if the
      // object is non-extensible.
      then: [
        { op: "local.get", index: 4 },
        { op: "object.non_null" },
        { op: "record.get", type: objectTypeIdx, field: 4 },
        { op: "i32.const", value: OBJ_FLAG_NONEXTENSIBLE },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          // (#5316 r6) DELIBERATELY NOT guarded by the receiver-owns-the-key
          // predicate its accessor twin uses (`accNonExtensibleArm` below).
          // The guard was written here for symmetry, measured, and reverted:
          // it silenced the throw of
          // `Object.defineProperty(Object.freeze({existing:null}),"existing",
          // {value:2})`, which node throws and this arm correctly threw — so
          // the arm IS reachable for a frozen carrier receiver. A data→data
          // redefine of an existing property is legal on a merely
          // non-extensible or sealed object and illegal on a frozen one, so
          // relaxing the refusal by ownership alone is too coarse, and no
          // probe shows this arm refusing a define that must succeed. See the
          // r6 probe table in plan/issues/5316-*.md.
          then: descriptorTypeError(d.errors, 0),
        },
      ],
      // current exists: §10.1.6.3 step 4 — if current is non-configurable, gate
      // the forbidden transitions.
      else: [
        // efl = e.flags  (local 12)
        { op: "local.get", index: 11 },
        { op: "object.non_null" },
        { op: "record.get", type: propEntryTypeIdx, field: 2 },
        { op: "local.set", index: 12 },
        // if (efl & FLAG_CONFIGURABLE) == 0  → current is non-configurable
        ...descriptorFlagBit(12, FLAG_CONFIGURABLE),
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            // 4.a: Desc specifies configurable:true → reject.
            ...descriptorFlagBit(9, HOST_CONFIGURABLE_SPECIFIED),
            ...descriptorFlagBit(9, 1 << 2), // configurable value bit
            { op: "i32.and" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: descriptorTypeError(d.errors, 1),
            },
            // 4.b: Desc specifies enumerable that differs from current → reject.
            ...descriptorFlagBit(9, HOST_ENUMERABLE_SPECIFIED),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...descriptorFlagBit(9, 1 << 1), // desc enumerable value
                ...descriptorFlagBit(12, FLAG_ENUMERABLE), // current enumerable
                { op: "i32.ne" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: descriptorTypeError(d.errors, 2),
                },
              ],
            },
            // 4.c: data↔accessor conversion. This is the DATA define path; if the
            // current entry is an accessor, converting it to data is forbidden.
            //
            // (#4491) …but only when Desc is NOT generic. Step 4.c reads "If
            // IsGenericDescriptor(Desc) is false and IsAccessorDescriptor(Desc)
            // is not IsAccessorDescriptor(current)" — a descriptor that mentions
            // neither [[Value]] nor [[Writable]] converts nothing, so
            // `Object.defineProperty(o, k, {})` (and an attributes-only
            // descriptor that agrees with the current attributes) over a
            // non-configurable accessor is a legal no-op, not a TypeError.
            // Steps 4.a/4.b above still reject a generic descriptor that asks
            // for configurable:true or a different enumerable, and step 5's
            // `keepAccessor` arm below already applies the generic case
            // correctly — this only removes a throw that pre-empted it
            // (`built-ins/Object/defineProperty/15.2.3.6-4-59`).
            ...descriptorFlagBit(9, HOST_HAS_VALUE),
            ...descriptorFlagBit(9, HOST_WRITABLE_SPECIFIED),
            { op: "i32.or" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...descriptorFlagBit(12, FLAG_ACCESSOR),
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: descriptorTypeError(d.errors, 3),
                },
              ],
            },
            // 4.d: both data, current non-writable (FLAG_WRITABLE clear) → reject
            // a writable:true request OR a value change (SameValue).
            ...descriptorFlagBit(12, FLAG_WRITABLE),
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // writable false→true
                ...descriptorFlagBit(9, HOST_WRITABLE_SPECIFIED),
                ...descriptorFlagBit(9, 1 << 0), // desc writable value
                { op: "i32.and" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: descriptorTypeError(d.errors, 4),
                },
                // value change: Desc has a value (hasValue) AND
                // !SameValue(descValue, e.value) → reject.
                ...descriptorFlagBit(9, HOST_HAS_VALUE),
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    // __object_is(descValue (param 2), e.value)
                    { op: "local.get", index: 2 },
                    { op: "local.get", index: 11 },
                    { op: "object.non_null" },
                    { op: "record.get", type: propEntryTypeIdx, field: 1 },
                    { op: "value.from_object" },
                    { op: "call", funcIdx: d.sameValueIdx },
                    { op: "i32.eqz" },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: descriptorTypeError(d.errors, 5),
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];
}

/** Ordinary arm only. The caller has put the real object/bag in local 5. */
export function buildOrdinaryObjectDataDescriptorBody(
  d: OrdinaryDescriptorResources,
  undefinedAnyValue: readonly NeutralInstr[],
): NeutralInstr[] {
  const { objectTypeIdx, propEntryTypeIdx, objFindIdx } = d;
  const {
    writable: FLAG_WRITABLE,
    enumerable: FLAG_ENUMERABLE,
    configurable: FLAG_CONFIGURABLE,
    accessor: FLAG_ACCESSOR,
    nonExtensible: OBJ_FLAG_NONEXTENSIBLE,
    noneHeap: NONE_HEAP,
  } = d.flags;
  const NATIVE_ATTR_MASK = FLAG_WRITABLE | FLAG_ENUMERABLE | FLAG_CONFIGURABLE;
  const HOST_HAS_VALUE = 128;
  const HOST_WRITABLE_SPECIFIED = 8;
  return [
    // o = cast<$Object>(any)
    { op: "local.get", index: 5 },
    { op: "object.as", type: objectTypeIdx },
    { op: "local.set", index: 4 },
    // hf = trunc_s(flagsF64)  (the host encoding is a small non-negative int)
    { op: "local.get", index: 3 },
    { op: "i32.trunc_f64_s" },
    { op: "local.set", index: 9 },
    // nflags = hf & (WRITABLE|ENUMERABLE|CONFIGURABLE)
    // Host value bits 0/1/2 line up with native FLAG_* bit positions, so a
    // direct mask is the translation. (Specified/hasValue/accessor bits 3-7
    // are dropped.)
    { op: "local.get", index: 9 },
    { op: "i32.const", value: NATIVE_ATTR_MASK },
    { op: "i32.and" },
    { op: "local.set", index: 8 },
    // #2042 S4 — ValidateAndApplyPropertyDescriptor preflight (throws on an
    // invalid (re)definition before any table mutation).
    ...buildOrdinaryObjectDataPreflight(d),
    ...buildStringCompatibleDescriptorReturn(d),
    // (#2992 S3) EXISTING live entry → §10.1.6.3 steps 5-10 in-place MERGE.
    // A partial descriptor must PRESERVE every unspecified attribute and the
    // current [[Value]]; the old blanket `__obj_insert` reset unspecified
    // attrs to false, clobbered the value with the (null) value param on a
    // flags-only define, and wiped FLAG_ACCESSOR off accessor properties
    // (15.2.3.6-4-82-*, -107, -75; the "obj.prop stays 2010" family).
    // e (local 11) and efl (local 12) were resolved by the preflight.
    { op: "local.get", index: 11 },
    { op: "object.is_null" },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // spec = (hf >> 3) & 7 — the host "specified" bits 3/4/5 shift onto
        // the native W/E/C bit positions 0/1/2 (locals 6/7 are scratch here;
        // the merge path returns before the grow section reuses them).
        { op: "local.get", index: 9 },
        { op: "i32.const", value: 3 },
        { op: "i32.shr_u" },
        { op: "i32.const", value: 7 },
        { op: "i32.and" },
        { op: "local.set", index: 6 },
        // mergedWEC = ((efl & 7) & ~spec) | (hf & spec)
        { op: "local.get", index: 12 },
        { op: "i32.const", value: 7 },
        { op: "i32.and" },
        { op: "local.get", index: 6 },
        { op: "i32.const", value: -1 },
        { op: "i32.xor" },
        { op: "i32.and" },
        { op: "local.get", index: 9 },
        { op: "local.get", index: 6 },
        { op: "i32.and" },
        { op: "i32.or" },
        { op: "local.set", index: 7 },
        // nf = (efl & ~0x0F) | mergedWEC  (clears W/E/C + FLAG_ACCESSOR;
        // any other entry bits are preserved)
        { op: "local.get", index: 12 },
        { op: "i32.const", value: -16 },
        { op: "i32.and" },
        { op: "local.get", index: 7 },
        { op: "i32.or" },
        { op: "local.set", index: 8 },
        // keepAccessor = existing accessor AND a GENERIC desc (no [[Value]],
        // no [[Writable]]) — §10.1.6.3 step 6: generic descs only touch
        // attributes, the accessor halves stay live.
        ...descriptorFlagBit(12, FLAG_ACCESSOR),
        { op: "local.get", index: 9 },
        { op: "i32.const", value: HOST_HAS_VALUE | HOST_WRITABLE_SPECIFIED },
        { op: "i32.and" },
        { op: "i32.eqz" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            // flags-only update of an accessor: e.flags = nf | FLAG_ACCESSOR
            { op: "local.get", index: 11 },
            { op: "object.non_null" },
            { op: "local.get", index: 8 },
            { op: "i32.const", value: FLAG_ACCESSOR },
            { op: "i32.or" },
            { op: "record.set", type: propEntryTypeIdx, field: 2 },
          ],
          else: [
            // data result: e.flags = nf (FLAG_ACCESSOR cleared)
            { op: "local.get", index: 11 },
            { op: "object.non_null" },
            { op: "local.get", index: 8 },
            { op: "record.set", type: propEntryTypeIdx, field: 2 },
            // [[Value]]: specified → overwrite; converting accessor→data →
            // canonical undefined; otherwise PRESERVE the current value.
            ...descriptorFlagBit(9, HOST_HAS_VALUE),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: 11 },
                { op: "object.non_null" },
                { op: "local.get", index: 2 },
                { op: "value.to_object" },
                { op: "record.set", type: propEntryTypeIdx, field: 1 },
              ],
              else: [
                ...descriptorFlagBit(12, FLAG_ACCESSOR),
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    { op: "local.get", index: 11 },
                    { op: "object.non_null" },
                    ...structuredClone(undefinedAnyValue),
                    { op: "record.set", type: propEntryTypeIdx, field: 1 },
                  ],
                },
              ],
            },
            // converting accessor→data: clear the stale get/set slots.
            ...descriptorFlagBit(12, FLAG_ACCESSOR),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: 11 },
                { op: "object.non_null" },
                { op: "object.null", type: NONE_HEAP },
                { op: "record.set", type: propEntryTypeIdx, field: 4 },
                { op: "local.get", index: 11 },
                { op: "object.non_null" },
                { op: "object.null", type: NONE_HEAP },
                { op: "record.set", type: propEntryTypeIdx, field: 5 },
              ],
            },
          ],
        },
        ...(d.mappedArguments
          ? [
              ...descriptorFlagBit(9, HOST_WRITABLE_SPECIFIED),
              ...descriptorFlagBit(9, FLAG_WRITABLE),
              { op: "i32.eqz" } as NeutralInstr,
              { op: "i32.and" } as NeutralInstr,
              {
                op: "if",
                blockType: { kind: "empty" },
                then: detachMappedArgument(propEntryTypeIdx, 11),
              } as NeutralInstr,
            ]
          : []),
        // merged in place — return O.
        { op: "local.get", index: 0 },
        { op: "return" },
      ],
    },
    ...buildOrdinaryObjectNewDataEntry(
      d,
      { object: 4, load: 7, capacity: 6, sequence: 10 },
      {
        key: [{ op: "local.get", index: 1 }],
        value: [{ op: "local.get", index: 2 }, { op: "value.to_object" }],
        attributes: [{ op: "local.get", index: 8 }],
      },
    ),
    // return obj (host import returns O)
    { op: "local.get", index: 0 },
  ];
}
