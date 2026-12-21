// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8332) A Uint8Array's base64 and hexadecimal forms (ES2026, §23.3), beside the TypedArrays' other built-ins
 * (`dynamic-typed-array-methods.ts`, `dynamic-typed-array-from.ts`): Uint8Array.fromBase64 and .fromHex, and
 * Uint8Array.prototype's setFromBase64, setFromHex, toBase64 and toHex, by the callee's identity.
 *
 * This module writes the steps the program can observe, in the specification's order: ValidateUint8Array of the
 * receiver, the test that the argument is a String (never its ToString), GetOptionsObject and each option's Get and
 * test, the bounds test after them, and the SyntaxError after the bytes before it are written. The realm's bodies own
 * the loops over the code units and the bytes (`realm-uint8-array-decode.ts`, `realm-uint8-array-encode.ts`), where no code of the program runs. The
 * two forms differ only in their options ({@link TextForm}), so each built-in is written once for both.
 */
import {
  BASE64_ALPHABETS,
  LAST_CHUNK_HANDLINGS,
  UINT8_ARRAY_TEXT_ALPHABETS,
  type Uint8ArrayMethod,
  type Uint8ArrayStatic,
} from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { NATIVE_STRING_MAX_LENGTH } from "../core/string-runtime.js";
import type { IrType } from "../core/types.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { REALM_BRAND, TYPED_ARRAY_CONSTRUCTORS } from "./builtin-prototype-keys.js";
import { arrayLength, requireInBounds } from "./dynamic-array-like.js";
import { incompatibleReceiver, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  dataObject,
  getNamed,
  rangeErrorAnswer,
  realmCall,
  syntaxErrorAnswer,
  typeErrorAnswer,
  typeErrorThen,
} from "./dynamic-realm-calls.js";
import { allocated } from "./dynamic-typed-array-elements.js";
import { I32, i32Const, type Arm } from "./dynamic-value-chains.js";
import { isOrdinaryObject } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
/** The value an option selects, into `result`: read from the `options` argument, or the same in every call. */
type Selection = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  options: IrValueId | undefined,
  result: IrValueId,
) => IrInstr[];
/** What an option's value selects, into `result` of `type`, and what an option that is not read does. */
interface OptionValue {
  readonly type: IrType;
  readonly absent: (result: IrValueId) => IrInstr;
  readonly of: (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
}

const UINT8 = TYPED_ARRAY_CONSTRUCTORS.indexOf("Uint8Array");

/** The TypeError `message` as an arm of a selection of `type`, which no code reads. */
const typeErrorSelection =
  (b: ObjectStaticBuilders, instr: IrInstr, message: string, type: IrType): Arm =>
  (r) =>
    typeErrorThen({ ...b, carrier: CARRIER }, message, b.unreadAnswer(instr, r, type));

/**
 * An option whose value must be one of the Strings `values` (never its ToString): the position of the one it is, the
 * first for `undefined`, the TypeError for any other value.
 */
const oneOf = (name: string, values: readonly string[]): OptionValue => ({
  type: I32,
  absent: (result) => i32Const(0, result),
  of: (b, instr, value, result) => {
    const invalid = typeErrorSelection(b, instr, `The ${name} option must be one of: ${values.join(", ")}`, I32);
    const matched = values.reduceRight<Arm>(
      (otherwise, text, position) => (r) => {
        const [native, candidate, same] = [b.fresh(), b.fresh(), b.fresh()];
        return [
          b.text(text, native),
          carried(native, candidate),
          b.intrinsic(instr, "js.value.strict_eq", [value, candidate], same),
          b.branch(same, (s) => [i32Const(position, s)], otherwise, r, I32),
        ];
      },
      invalid,
    );
    return b.answeringProxies.kindChain(
      instr,
      value,
      result,
      (kind, r) => (kind === "undefined" ? [i32Const(0, r)] : kind === "string" ? matched(r) : invalid(r)),
      b.kinds.kindsOf(value),
      I32,
    );
  },
});

/** An option read by ToBoolean. */
const TRUTHY: OptionValue = {
  type: BOOLEAN,
  absent: (result) => booleanConst(false, result),
  of: (b, instr, value, result) => [b.intrinsic(instr, "js.value.to_boolean", [value], result)],
};

/**
 * GetOptionsObject (§23.3.1) of the `options` argument, then Get of its `name` and what the value selects: an absent
 * or `undefined` argument reads nothing and selects the first value, an object (a function too) is read, any other
 * value is the TypeError. Each option of a call tests the argument anew, so the TypeError precedes the first Get.
 */
const option =
  (name: string, selected: OptionValue): Selection =>
  (b, instr, options, result) => {
    if (options === undefined) return [selected.absent(result)];
    const read: Arm = (r) => {
      const value = b.fresh();
      const get = getNamed(b, options, name, value);
      return [...get.instrs, get.get, ...selected.of(b, instr, value, r)];
    };
    return b.kindChain(
      instr,
      options,
      result,
      (kind, r) => {
        if (kind === "undefined") return [selected.absent(r)];
        if (isOrdinaryObject(kind) || kind === "function") return read(r);
        return typeErrorSelection(b, instr, "The options argument must be an object", selected.type)(r);
      },
      b.kinds.kindsOf(options),
      selected.type,
    );
  };

/** One form of the text: what selects its alphabet, the option of a decoding and of an encoding, and its size. */
interface TextForm {
  readonly name: string;
  readonly alphabet: Selection;
  readonly lastChunkHandling: Selection;
  readonly omitPadding: Selection;
  /** The encoding writes `chars` characters for each `bytes` bytes, a last partial group's included. */
  readonly group: { readonly bytes: number; readonly chars: number };
}
const BASE64: TextForm = {
  name: "base64",
  alphabet: option("alphabet", oneOf("alphabet", BASE64_ALPHABETS)),
  lastChunkHandling: option("lastChunkHandling", oneOf("lastChunkHandling", LAST_CHUNK_HANDLINGS)),
  omitPadding: option("omitPadding", TRUTHY),
  group: { bytes: 3, chars: 4 },
};
/** FromHex and toHex read no option: the alphabet is theirs, and the other two are unused. */
const HEX: TextForm = {
  name: "hex",
  alphabet: (_b, _instr, _options, result) => [i32Const(UINT8_ARRAY_TEXT_ALPHABETS.indexOf("hex"), result)],
  lastChunkHandling: (_b, _instr, _options, result) => [i32Const(0, result)],
  omitPadding: (_b, _instr, _options, result) => [booleanConst(false, result)],
  group: { bytes: 1, chars: 2 },
};

/** The form's alphabet and `second` option of the `options` argument, in that order, then `then` of both. */
function selected(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  form: TextForm,
  second: "lastChunkHandling" | "omitPadding",
  options: IrValueId | undefined,
  then: (alphabet: IrValueId, option: IrValueId) => Arm,
): Arm {
  const [alphabet, other] = [b.fresh(), b.fresh()];
  return (r) => [
    ...form.alphabet(b, instr, options, alphabet),
    ...form[second](b, instr, options, other),
    ...then(alphabet, other)(r),
  ];
}

/** `then` where the argument `text` is a String, else the TypeError: a decoding's first step, without ToString. */
function whereString(b: ObjectStaticBuilders, instr: IrInstr, text: IrValueId | undefined, then: Arm): Arm {
  const notString: Arm = (r) => typeErrorAnswer(b, instr, "The argument must be a string", r);
  if (text === undefined) return notString;
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      text,
      (kind) => kind === "string",
      then,
      () => notString,
      r,
      CARRIER,
    );
}

/**
 * ValidateUint8Array (§23.3.2) of the receiver of `call` to `method`, then `whole`: RequireInternalSlot
 * ([[TypedArrayName]]) and the TypeError where the name is not "Uint8Array".
 */
function validateUint8Array(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: Uint8ArrayMethod,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const other: Arm = (r) => typeErrorAnswer(b, call.instr, incompatibleReceiver("Uint8Array", method), r);
  const uint8Array: Arm = (r) => {
    const [element, uint8, same] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      realmCall("js.object.typed-array-element", [call.receiver], element),
      i32Const(UINT8, uint8),
      booleanOf("i32.eq", element, uint8, same),
      b.branch(same, whole, other, r, CARRIER),
    ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND.typedArray, "Uint8Array", method, uint8Array, result);
}

/** What a decoding reads: the String and the selectors of its alphabet and its last chunk's handling. */
type Source = readonly [text: IrValueId, alphabet: IrValueId, lastChunkHandling: IrValueId];

/**
 * The length of the bytes `source` decodes to under the Number `maxLength`, then `write` and the SyntaxError where the
 * decoding has an error, else `answer` of the length.
 */
function decoded(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  form: TextForm,
  source: Source,
  maxLength: IrValueId,
  write: IrInstr[],
  answer: (length: IrValueId) => Arm,
): Arm {
  const [length, zero, failed] = [b.fresh(), b.fresh(), b.fresh()];
  const invalid: Arm = (r) => syntaxErrorAnswer(b, instr, `The string is not valid ${form.name}`, r);
  return (r) => [
    realmCall("js.object.uint8-array-decoded-length", [...source, maxLength], length),
    numberConst(0, zero),
    booleanOf("f64.lt", length, zero, failed),
    ...write,
    b.branch(failed, invalid, answer(length), r, CARRIER),
  ];
}

/** The bytes of `source` written into the in-bounds Uint8Array `into`, as many as it holds; `read`: the code units read. */
const writtenInto = (source: Source, into: IrValueId, read: IrValueId): IrInstr =>
  realmCall("js.object.uint8-array-decode", [...source, into], read);

/**
 * Uint8Array.fromBase64(string, options) and .fromHex(string) (§23.3.3, §23.3.8): the String test, the options, the
 * decoding's SyntaxError, then a new Uint8Array of its length (never `this`'s construction) holding its bytes.
 */
const from =
  (form: TextForm): Algorithm =>
  (b, { instr, args: [text, options] }, result) => {
    const created = (alphabet: IrValueId, lastChunkHandling: IrValueId): Arm => {
      const source: Source = [text!, alphabet, lastChunkHandling];
      const [unbounded, element, target] = [b.fresh(), b.fresh(), b.fresh()];
      const filled =
        (length: IrValueId): Arm =>
        (r) => [
          i32Const(UINT8, element),
          ...allocated(length)(element)(target),
          writtenInto(source, target, b.fresh()),
          carried(target, r),
        ];
      return (r) => [numberConst(Infinity, unbounded), ...decoded(b, instr, form, source, unbounded, [], filled)(r)];
    };
    return whereString(b, instr, text, selected(b, instr, form, "lastChunkHandling", options, created))(result);
  };

/**
 * Uint8Array.prototype.setFromBase64(string, options) and .setFromHex(string) (§23.3.9, §23.3.10): the receiver's
 * validation, the String test, the options, the bounds test, then the decoding of at most the receiver's length
 * written into it, the bytes before a SyntaxError too; the answer is `{ read, written }`.
 */
const setFrom =
  (method: Uint8ArrayMethod, form: TextForm): Algorithm =>
  (b, call, result) => {
    const {
      instr,
      receiver,
      args: [text, options],
    } = call;
    const written = (alphabet: IrValueId, lastChunkHandling: IrValueId): Arm => {
      const source: Source = [text!, alphabet, lastChunkHandling];
      const [limit, read] = [b.fresh(), b.fresh()];
      const record =
        (count: IrValueId): Arm =>
        (r) => {
          const [boxedRead, boxedCount] = [b.fresh(), b.fresh()];
          return [
            b.intrinsic(instr, "js.number.box", [read], boxedRead),
            b.intrinsic(instr, "js.number.box", [count], boxedCount),
            ...dataObject(
              b,
              [
                ["read", boxedRead],
                ["written", boxedCount],
              ],
              r,
            ),
          ];
        };
      const write = [writtenInto(source, receiver, read)];
      return (r) => [
        ...requireInBounds(b, receiver),
        arrayLength(receiver, limit),
        ...decoded(b, instr, form, source, limit, write, record)(r),
      ];
    };
    const decode = whereString(b, instr, text, selected(b, instr, form, "lastChunkHandling", options, written));
    return validateUint8Array(b, call, method, decode, result);
  };

/**
 * Uint8Array.prototype.toBase64(options) and .toHex() (§23.3.5, §23.3.7): the receiver's validation, the options, the
 * bounds test, then the encoding of its bytes; the RangeError an engine throws for a string past its limit.
 */
const to =
  (method: Uint8ArrayMethod, form: TextForm): Algorithm =>
  (b, call, result) => {
    const { instr, receiver, args } = call;
    const { bytes, chars } = form.group;
    const encoded =
      (alphabet: IrValueId, omitPadding: IrValueId): Arm =>
      (r) => {
        const [length, longest, tooLong] = [b.fresh(), b.fresh(), b.fresh()];
        return [
          ...requireInBounds(b, receiver),
          arrayLength(receiver, length),
          numberConst((NATIVE_STRING_MAX_LENGTH / chars) * bytes, longest),
          booleanOf("f64.lt", longest, length, tooLong),
          b.branch(
            tooLong,
            (s) => rangeErrorAnswer(b, instr, "Invalid string length", s),
            (s) => [realmCall("js.object.uint8-array-encode", [receiver, alphabet, omitPadding], s)],
            r,
            CARRIER,
          ),
        ];
      };
    return validateUint8Array(b, call, method, selected(b, instr, form, "omitPadding", args[0], encoded), result);
  };

/** Uint8Array's own statics and its prototype's own methods, each over a call the callee's identity answers. */
export const UINT8_ARRAY_STATIC_ALGORITHMS: Readonly<Record<Uint8ArrayStatic, Algorithm>> = {
  fromBase64: from(BASE64),
  fromHex: from(HEX),
};
export const UINT8_ARRAY_METHOD_ALGORITHMS: Readonly<Record<Uint8ArrayMethod, Algorithm>> = {
  setFromBase64: setFrom("setFromBase64", BASE64),
  setFromHex: setFrom("setFromHex", HEX),
  toBase64: to("toBase64", BASE64),
  toHex: to("toHex", HEX),
};
