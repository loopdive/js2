// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Which primitive wrappers (`String`, `Number`, `Boolean`) a Prepared program holds (`programObjects`).
import { ts } from "../../ts-api.js";
import { STRING_RAW, type NativeWrapperConstructor } from "../../runtime/contracts/native-realm-catalog.js";
import { BUILTIN_RUNG_NAMES, WRAPPER_OF_PRIMITIVE, type RealmFamily } from "../program/builtin-prototype-keys.js";

/** What the program holds, and the member names its source reads. */
interface HeldNames {
  readonly realmFamilies: Set<RealmFamily>;
  readonly wrappers: Set<NativeWrapperConstructor>;
  readonly memberNames: ReadonlySet<string>;
  readonly methodValues: ReadonlySet<string>;
}

/** (#7574) The wrapper kinds `Object(v)` / `new Object(v)` may make of its first argument: a literal's, else all. */
export function objectWraps(node: ts.Identifier): readonly NativeWrapperConstructor[] {
  const site = node.parent;
  if (!(ts.isCallExpression(site) || ts.isNewExpression(site)) || site.expression !== node) return [];
  const [argument] = site.arguments ?? [];
  if (argument === undefined) return [];
  if (ts.isStringLiteralLike(argument)) return [WRAPPER_OF_PRIMITIVE.string];
  if (ts.isNumericLiteral(argument)) return [WRAPPER_OF_PRIMITIVE.number];
  if (argument.kind === ts.SyntaxKind.TrueKeyword || argument.kind === ts.SyntaxKind.FalseKeyword)
    return [WRAPPER_OF_PRIMITIVE.boolean];
  return Object.values(WRAPPER_OF_PRIMITIVE);
}

/**
 * Whether a method held as a value wraps any primitive: Object.prototype.valueOf its receiver, `Object(value)` its
 * argument, String.raw the template and its raw value.
 */
export const needsPrimitiveWrappers = (methods: ReadonlySet<string>, holdsObject: boolean): boolean =>
  methods.has(STRING_RAW) || (holdsObject && (methods.has("valueOf") || methods.has("Object")));

function reserveArrayWrappers({ realmFamilies, wrappers, memberNames, methodValues }: HeldNames): void {
  // Array.prototype.toLocaleString, (#8590) and %TypedArray%'s, performs GetV on each live element; a program that holds
  // TypedArrays holds the Array family. Its wrapper and the inherited
  // Object.prototype.toLocaleString are observable even when the source names neither constructor.
  if (realmFamilies.has("array") && memberNames.has(BUILTIN_RUNG_NAMES.localeString)) {
    realmFamilies.add("object").add("wrapper");
    Object.values(WRAPPER_OF_PRIMITIVE).forEach((kind) => wrappers.add(kind));
  }
  // A borrowed array method boxes Boolean and Number receivers, which can escape through an inherited length accessor.
  // (#7694) This over-approximates: the wrappers are reserved whenever an array method is read as a value, though no
  // call may pass a primitive `this`; deciding that needs the call sites' receiver kinds, which this scan lacks. The
  // two wrappers cost about 8 KB per such program (measured in the #7694 issue notes). It follows the Array family's
  // last source (including RegExp.prototype.exec) so a borrowed call there still boxes.
  if (BUILTIN_RUNG_NAMES.array.some((name) => methodValues.has(name)) && realmFamilies.has("array")) {
    wrappers.add(WRAPPER_OF_PRIMITIVE.boolean).add(WRAPPER_OF_PRIMITIVE.number);
    if (methodValues.has("concat")) wrappers.add(WRAPPER_OF_PRIMITIVE.string);
  }
}

/**
 * Adds the wrappers array methods make, and those whose prototype `lookedUp` names: (#7661) by a String method the realm
 * runs or (#8129) a String iterator, (#7007) by `toFixed` / `toPrecision` read as a member. Answers whether the program
 * may hold String objects, which such a lookup alone does not make.
 */
export function reserveWrappers(held: HeldNames, lookedUp: Readonly<Record<"String" | "Number", boolean>>): boolean {
  reserveArrayWrappers(held);
  const mayHoldStringObjects = held.wrappers.has("String");
  for (const wrapper of ["String", "Number"] as const)
    if (lookedUp[wrapper]) {
      held.wrappers.add(wrapper);
      held.realmFamilies.add("wrapper");
    }
  return mayHoldStringObjects;
}
