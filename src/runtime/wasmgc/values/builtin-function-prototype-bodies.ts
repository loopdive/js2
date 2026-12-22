// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  builtinUndefined,
  ensureBuiltinRealm,
  builtinFailure,
  derivedConstructorPrototype,
  isGeneratorFunction,
  sourceClosureOrdinal,
  type BuiltinFunctionDefinition,
} from "./builtin-function-bodies.js";
import {
  abortIfUnmodelled,
  buildBuiltinFunctionEntryGet,
  createdKeyMiss,
  enumeratedGlobal,
  findInStorage,
  testEachKey,
  type BuiltinFunctionPropertyOperands,
} from "./builtin-function-property-bodies.js";
import { BUILTIN_FUNCTION_PROTOTYPE_FIELD, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { checkKernelGetStatus } from "./kernel-get-body.js";
import { buildHintedDataGet } from "./hinted-data-get.js";
import { entryLinkedObjects } from "./realm-family-bodies.js";

export interface BuiltinFunctionPrototypeOperands extends BuiltinFunctionPropertyOperands {
  readonly getPrototypeOf: FuncHandle;
  readonly lookup: FuncHandle;
  readonly hashedStringType: number;
  readonly stringWrapperType?: number;
  readonly isExtensible: FuncHandle;
  /** The program can make an object non-extensible: OrdinarySet checks extensibility before it creates a property. */
  readonly nonExtensibleObjects?: true;
}
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;
const object = (d: BuiltinFunctionPrototypeOperands, local: number): NeutralInstr[] => [
  get(local),
  { op: "value.to_object" },
  { op: "object.as", type: d.objectTypeIdx },
];
/**
 * The [[Prototype]] link of the ordinary object in `cursor`. (#7609) An identity-only object's is unknown, unless its
 * initial shape is known or (#7372 slice 3) the lookup's `key` is one only a write creates on the global object
 * (`createdKeyMiss`), so the walk continues to the seeded parent. (#8130) An object linked to an entry answers it.
 */
const parentLink = (d: BuiltinFunctionPrototypeOperands, cursor: number, key?: number): NeutralInstr[] => {
  const unmodelled = abortIfUnmodelled(
    d,
    object(d, cursor),
    key === undefined ? [] : createdKeyMiss(d, cursor, key, 0),
  );
  return [
    ...(d.partialObjectShapes.length
      ? [
          {
            op: "block",
            blockType: empty,
            body: [
              ...d.partialObjectShapes.flatMap(({ singleton }): NeutralInstr[] => [
                get(cursor),
                { op: "global.get", index: singleton },
                call(d.sameValue),
                { op: "br_if", depth: 0 },
              ]),
              ...unmodelled,
            ],
          } satisfies NeutralInstr,
        ]
      : unmodelled),
    ...entryLink(d, cursor, [
      ...object(d, cursor),
      { op: "record.get", type: d.objectTypeIdx, field: 0 },
      { op: "value.from_object" },
    ]),
  ];
};
/**
 * (#8130) Whether the link of the object in `cursor` is still the unresolved null it was created with
 * ({@link entryLinkedObjects}): null without the known-null mark.
 */
const unresolvedLink = (d: BuiltinFunctionPrototypeOperands, cursor: number): NeutralInstr[] => [
  ...object(d, cursor),
  { op: "record.get", type: d.objectTypeIdx, field: 0 },
  { op: "object.is_null" },
  ...object(d, cursor),
  { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
  n(flags.nullPrototype),
  { op: "i32.and" },
  { op: "i32.eqz" },
  { op: "i32.and" },
];
/** (#8130) The entry an object of {@link entryLinkedObjects} in `cursor` links to while its link is unresolved, else `link`. */
export const entryLink = (
  d: BuiltinFunctionPrototypeOperands,
  cursor: number,
  link: NeutralInstr[],
): NeutralInstr[] => {
  const linked = entryLinkedObjects(d);
  if (linked.length === 0) return link;
  return [
    {
      op: "block",
      blockType: { kind: "val", type: { kind: "externref" } },
      body: [
        ...linked.flatMap(({ object: linkedObject, entry }): NeutralInstr[] => [
          ...object(d, cursor),
          { op: "global.get", index: linkedObject },
          { op: "value.to_object" },
          { op: "object.as", type: d.objectTypeIdx },
          { op: "object.same" },
          {
            op: "if",
            blockType: empty,
            then: [
              ...unresolvedLink(d, cursor),
              {
                op: "if",
                blockType: empty,
                then: [{ op: "global.get", index: entry }, { op: "value.from_object" }, { op: "br", depth: 2 }],
              },
            ],
          },
        ]),
        ...link,
      ],
    },
  ];
};
/** (#8138) Whether the object in the global `singleton` is a partial shape the realm seeded whole. */
const isWholeShape = (d: BuiltinFunctionPrototypeOperands, singleton: number): boolean =>
  d.partialObjectShapes.some((shape) => shape.whole && shape.singleton === singleton);
/** Returns actual parent, or an explicit gap. Null on the incomplete anchor is not public absence. */
export function ordinaryParent(
  d: BuiltinFunctionPrototypeOperands,
  cursor: number,
  next: number,
  gap: NeutralInstr[],
  key?: number,
): NeutralInstr[] {
  return [
    ...parentLink(d, cursor, key),
    { op: "local.tee", index: next },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(cursor),
        { op: "global.get", index: d.objectPrototype },
        call(d.sameValue),
        ...object(d, cursor),
        { op: "record.get", type: d.objectTypeIdx, field: 4 },
        n(128),
        { op: "i32.and" },
        { op: "i32.eqz" },
        { op: "i32.or" },
        { op: "if", blockType: empty, then: gap },
      ],
    },
  ];
}
/**
 * Native bounded lookup: 0 absent, 1 present, 2 missing realm parent/population,
 * 3 unknown carrier. The owner admits only an effectively final ordinary type;
 * extensible roots need an authenticated heterogeneous own-property dispatcher.
 */
export function buildBuiltinFunctionLookup(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const firstBuiltin = d.entries[0];
  const sourcePrototype = firstBuiltin?.behavior === "function-prototype" ? firstBuiltin : undefined;
  const [cursor, entry, next, ordinal, bag] = [2, 3, 4, 5, 6];
  const present: NeutralInstr[] = [n(1), get(entry), { op: "return" }];
  const probeBag = (holder: readonly NeutralInstr[], typeIdx: number): NeutralInstr[] => [
    ...holder,
    { op: "record.get", type: typeIdx, field: CLOSURE_BAG_FIELD_IDX },
    { op: "local.tee", index: bag },
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    { op: "br_if", depth: 0 },
    ...object(d, bag),
    { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.flags },
    n(BUILTIN_IDENTITY_ONLY_FLAG),
    { op: "i32.and" },
    { op: "br_if", depth: 0 },
    ...object(d, bag),
    get(1),
    call(d.findOrdinary),
    { op: "local.tee", index: entry },
    { op: "object.is_null" },
    { op: "i32.eqz" },
    { op: "if", blockType: empty, then: structuredClone(present) },
  ];
  // Source closures have the realm's Function.prototype as their fixed implicit parent.
  // Read its live bag before consulting its mutable prototype link.
  const sourceLookup: NeutralInstr[] = sourcePrototype
    ? [
        {
          op: "block",
          blockType: empty,
          body: [
            get(ordinal),
            n(sourceClosureOrdinal(d)),
            { op: "i32.ne" },
            { op: "br_if", depth: 0 },
            ...probeBag(
              [get(cursor), { op: "value.to_object" }, { op: "object.as", type: d.rootTypeIdx }],
              d.rootTypeIdx,
            ),
            // (#8167) A derived class's constructor links to its heritage, where the lookup continues.
            ...(d.derivedConstructorBag === undefined
              ? []
              : ([
                  get(bag),
                  { op: "value.to_object" },
                  { op: "object.is", type: d.derivedConstructorBag },
                  {
                    op: "if",
                    blockType: empty,
                    then: [
                      ...derivedConstructorPrototype(d.derivedConstructorBag, [get(bag), { op: "value.to_object" }]),
                      set(cursor),
                      { op: "br", depth: 3 },
                    ],
                  },
                ] satisfies NeutralInstr[])),
            // (#8130) A generator function's parent is %GeneratorFunction.prototype%, probed in place ((#8138) its
            // storage alone where the realm seeded its shape whole); while its own link is unresolved, its parent is
            // Function.prototype, probed next.
            ...(d.generatorFunctionPrototype === undefined
              ? []
              : [
                  ...isGeneratorFunction(d, [get(cursor)]),
                  {
                    op: "if",
                    blockType: empty,
                    then: [
                      { op: "global.get", index: d.generatorFunctionPrototype },
                      set(cursor),
                      ...(isWholeShape(d, d.generatorFunctionPrototype)
                        ? [...object(d, cursor), get(1), call(d.findOrdinary)]
                        : findInStorage(d, cursor, 1)),
                      { op: "local.tee", index: entry },
                      { op: "object.is_null" },
                      { op: "i32.eqz" },
                      { op: "if", blockType: empty, then: structuredClone(present) },
                      ...unresolvedLink(d, cursor),
                      { op: "i32.eqz" },
                      { op: "br_if", depth: 3 },
                    ],
                  } satisfies NeutralInstr,
                ]),
            ...probeBag([{ op: "global.get", index: sourcePrototype.singleton }], sourcePrototype.typeIdx),
            { op: "global.get", index: sourcePrototype.singleton },
            { op: "record.get", type: sourcePrototype.typeIdx, field: BUILTIN_FUNCTION_PROTOTYPE_FIELD },
            set(cursor),
            { op: "br", depth: 2 }, // Continue the lookup loop.
          ],
        },
      ]
    : [];
  const missing = (status: number): NeutralInstr[] => [
    n(status),
    { op: "object.null", type: d.entryTypeIdx },
    { op: "return" },
  ];
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "next", type: { kind: "externref" } },
      ...(sourcePrototype
        ? [{ name: "ordinal", type: { kind: "i32" } } as const, { name: "bag", type: { kind: "externref" } } as const]
        : []),
    ],
    body: [
      ...ensureBuiltinRealm(d),
      get(0),
      set(2),
      {
        op: "loop",
        blockType: empty,
        body: [
          get(2),
          { op: "object.is_null" },
          { op: "if", blockType: empty, then: missing(0) },
          get(2),
          { op: "value.to_object" },
          { op: "object.is", type: d.objectTypeIdx },
          {
            op: "if",
            blockType: empty,
            then: [
              ...findInStorage(d, 2, 1),
              set(3),
              // Do not follow a parent or report its incompleteness until the own entry misses.
              get(3),
              { op: "object.is_null" },
              { op: "if", blockType: empty, then: ordinaryParent(d, 2, 4, missing(2), 1) },
            ],
            else: [
              get(2),
              call(d.match),
              ...(sourcePrototype ? [{ op: "local.tee", index: ordinal } as const] : []),
              { op: "i32.eqz" },
              { op: "if", blockType: empty, then: missing(3) },
              ...sourceLookup,
              get(2),
              get(1),
              call(d.findOwn),
              set(3),
              get(2),
              call(d.getPrototypeOf),
              set(4),
            ],
          },
          get(3),
          { op: "object.is_null" },
          { op: "i32.eqz" },
          { op: "if", blockType: empty, then: [n(1), get(3), { op: "return" }] },
          get(4),
          set(2),
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}
export function buildBuiltinFunctionGet(
  d: BuiltinFunctionPrototypeOperands,
  result: "status-value" | "value" = "status-value",
): BuiltinFunctionDefinition {
  const [entry, getter, status] = [3, 4, 5];
  const foundStatus = (): NeutralInstr[] => (result === "value" ? [] : [n(1)]);
  const fast = buildHintedDataGet(d, entry, status + 1, foundStatus);
  return {
    locals: [
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "getter", type: { kind: "externref" } },
      { name: "status", type: { kind: "i32" } },
      ...fast.locals,
    ],
    body: [
      ...fast.body,
      get(0),
      get(1),
      call(d.lookup),
      set(entry),
      { op: "local.tee", index: status },
      n(1),
      { op: "i32.ne" },
      {
        op: "if",
        blockType: empty,
        then: [
          get(status),
          ...(result === "value" ? checkKernelGetStatus() : []),
          ...builtinUndefined(d),
          { op: "return" },
        ],
      },
      ...buildBuiltinFunctionEntryGet(d, entry, 2, getter, foundStatus),
    ],
  };
}
export function buildBuiltinFunctionHas(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const body: NeutralInstr[] = [get(0), get(1), call(d.lookup), { op: "drop" }];
  const enumerated = enumeratedGlobal(d);
  if (!enumerated) return { locals: [], body };
  // (#8045) A declared or unstored hidden key of the enumerated global object is present; its shape
  // (`partialObjectShapes`) and storage answer every other key.
  const present = testEachKey(d.sameValue, 1, [...enumerated.declared, ...enumerated.hidden].map(d.text), [
    { op: "if", blockType: empty, then: [n(1), { op: "return" }] },
  ]);
  return {
    locals: [],
    body: [
      get(0),
      { op: "global.get", index: enumerated.global },
      call(d.sameValue),
      { op: "if", blockType: empty, then: present },
      ...body,
    ],
  };
}

/** Prove a miss over ordinary objects, ending at explicit null or the catalogued Object.prototype.
 * The existing lookup checks live entries first without invoking an accessor. A miss can cross only plain ordinary
 * objects: other realm prototypes may omit members and functions have separate storage and prototype rules.
 */
export function buildComputedPropertyKnown(
  d: BuiltinFunctionPrototypeOperands,
  has: FuncHandle,
  rootKeys: readonly NeutralInstr[][],
): BuiltinFunctionDefinition {
  const [cursor, next, status] = [2, 3, 4];
  const answer = (value: number): NeutralInstr[] => [n(value), { op: "return" }];
  const when = (test: NeutralInstr[], then: NeutralInstr[]): NeutralInstr[] => [
    ...test,
    { op: "if", blockType: empty, then },
  ];
  const sameObject = (index: number): NeutralInstr[] => [get(cursor), { op: "global.get", index }, call(d.sameValue)];
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "next", type: { kind: "externref" } },
      { name: "status", type: { kind: "i32" } },
    ],
    body: [
      get(0),
      get(1),
      call(has),
      set(status),
      ...when([get(status), n(1), { op: "i32.eq" }], answer(1)),
      ...when([get(status), n(2), { op: "i32.gt_u" }], [{ op: "unreachable" }]),
      // A new name on this shared ancestor can hide an omitted member on a nearer native prototype.
      ...when([get(0), { op: "global.get", index: d.objectPrototype }, call(d.sameValue)], answer(0)),
      get(0),
      set(cursor),
      {
        op: "loop",
        blockType: empty,
        body: [
          ...when([get(cursor), { op: "object.is_null" }], answer(1)),
          ...when(sameObject(d.objectPrototype), [
            ...rootKeys.flatMap((key) => when([get(1), ...key, call(d.sameValue)], answer(0))),
            ...answer(1),
          ]),
          ...d.objects.flatMap(({ global }) => when(sameObject(global), answer(0))),
          ...when([get(cursor), call(d.match)], answer(0)),
          ...ordinaryParent(d, cursor, next, answer(0)),
          get(next),
          set(cursor),
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}
/**
 * One [[GetPrototypeOf]] step of a heterogeneous walk into `next`: a function object's link, or an ordinary object's
 * actual link. `unknown` runs for a carrier that is neither; `unresolved` for an ordinary object whose null link is the
 * storage's implicit parent rather than a known null. `next` differs from `cursor`: that check reads the cursor after
 * the link is stored.
 */
export function buildBuiltinFunctionParentStep(
  d: BuiltinFunctionPrototypeOperands,
  cursor: number,
  next: number,
  unknown: readonly NeutralInstr[],
  unresolved: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    get(cursor),
    call(d.match),
    {
      op: "if",
      blockType: empty,
      then: [get(cursor), call(d.getPrototypeOf), set(next)],
      else: [
        get(cursor),
        { op: "value.to_object" },
        { op: "object.is", type: d.objectTypeIdx },
        { op: "i32.eqz" },
        { op: "if", blockType: empty, then: structuredClone([...unknown]) },
        // Prototype population is irrelevant to the walk; the actual Object.prototype null link is known, while an
        // implicit parent is unresolved.
        ...parentLink(d, cursor),
        { op: "local.tee", index: next },
        { op: "object.is_null" },
        {
          op: "if",
          blockType: empty,
          then: [
            ...object(d, cursor),
            { op: "record.get", type: d.objectTypeIdx, field: 4 },
            n(128),
            { op: "i32.and" },
            { op: "i32.eqz" },
            { op: "if", blockType: empty, then: structuredClone([...unresolved]) },
          ],
        },
      ],
    },
  ];
}
/**
 * Bounded SetPrototypeOf on owned builtin targets. An unresolved or unknown walk
 * returns 2/3 before mutation. Ordinary objects cannot acquire function links here.
 */
export function buildBuiltinFunctionSetPrototype(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "next", type: { kind: "externref" } },
      { name: "targetOrdinal", type: { kind: "i32" } },
    ],
    body: [
      get(0),
      call(d.match),
      { op: "local.tee", index: 4 },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: builtinFailure(d) },
      // (#7354 C) A source closure's [[Prototype]] is fixed until a slice needs it mutable (ES5 has no way to ask).
      get(4),
      n(sourceClosureOrdinal(d)),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: [n(3), { op: "return" }] },
      get(0),
      call(d.getPrototypeOf),
      get(1),
      call(d.sameValue),
      { op: "if", blockType: empty, then: [n(1), { op: "return" }] },
      get(0),
      call(d.isExtensible),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: [n(0), { op: "return" }] },
      get(1),
      set(2),
      {
        op: "block",
        blockType: empty,
        body: [
          {
            op: "loop",
            blockType: empty,
            body: [
              get(2),
              { op: "object.is_null" },
              { op: "br_if", depth: 1 },
              get(2),
              get(0),
              call(d.sameValue),
              { op: "if", blockType: empty, then: [n(0), { op: "return" }] },
              ...buildBuiltinFunctionParentStep(d, 2, 3, [n(3), { op: "return" }], [n(2), { op: "return" }]),
              get(3),
              set(2),
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
      ...d.entries.flatMap((entry, ordinal): NeutralInstr[] => [
        get(4),
        n(ordinal + 1),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: empty,
          then: [
            get(0),
            { op: "value.to_object" },
            { op: "object.as", type: entry.typeIdx },
            get(1),
            { op: "record.set", type: entry.typeIdx, field: BUILTIN_FUNCTION_PROTOTYPE_FIELD },
            n(1),
            { op: "return" },
          ],
        },
      ]),
      { op: "unreachable" },
    ],
  };
}
