// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions of the language that give one primitive type and store nothing.
import {
  BOOLEAN,
  INT32,
  isNumber,
  join,
  keep,
  type Known,
  NONE,
  NUMBER,
  numeric,
  only,
  STRING,
  UNDEFINED,
  WHOLE,
} from "../known.js";
import { argumentsFrom } from "../objects.js";
import type { Call, Row } from "./calls.js";

/** (#10720) A whole number where the arguments are whole. */
const likeArguments = ({ args }: Call): Known =>
  join(keep(numeric(argumentsFrom(args, 0)), isNumber), args.listed.length === 0 ? NUMBER : NONE);

/** By owner, the names of its functions. */
export const RESULTS: readonly (readonly [Row, Record<string, string>])[] = [
  [
    NUMBER,
    {
      "Date.prototype":
        "getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds getTime getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMilliseconds getUTCMinutes getUTCMonth getUTCSeconds setTime valueOf",
      "DataView.prototype": "getFloat16 getFloat32 getFloat64 getUint32",
      Date: "now parse UTC",
      Math: "acos acosh asin asinh atan atan2 atanh cbrt cos cosh exp expm1 fround hypot log log10 log1p log2 random sin sinh sqrt tan tanh",
      Number: "parseFloat",
      "Number.prototype": "valueOf",
      performance: "now",
      "": "Number parseFloat",
    },
  ],
  [
    WHOLE,
    {
      "Array.prototype": "indexOf lastIndexOf",
      "String.prototype": "charCodeAt indexOf lastIndexOf localeCompare",
      Math: "ceil floor round sign trunc",
      Number: "parseInt",
      "": "parseInt",
    },
  ],
  [likeArguments, { Math: "abs max min pow" }],
  [INT32, { Math: "clz32 imul", "DataView.prototype": "getInt8 getInt16 getInt32 getUint8 getUint16" }],
  [
    STRING,
    {
      "Array.prototype": "join toLocaleString",
      "Function.prototype": "toString",
      "Object.prototype": "toString",
      "Error.prototype": "toString",
      "RegExp.prototype": "toString",
      "Number.prototype": "toExponential toFixed toLocaleString toPrecision toString",
      "BigInt.prototype": "toLocaleString toString",
      "Boolean.prototype": "toString",
      "Symbol.prototype": "toString",
      "Date.prototype":
        "toDateString toISOString toLocaleDateString toLocaleString toLocaleTimeString toString toTimeString toUTCString",
      "String.prototype":
        "charAt concat normalize padEnd padStart repeat slice substr substring toLocaleLowerCase toLocaleUpperCase toLowerCase toString toUpperCase toWellFormed trim trimEnd trimStart valueOf",
      String: "fromCharCode fromCodePoint",
      "": "String decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape",
    },
  ],
  [
    BOOLEAN,
    {
      "Array.prototype": "includes",
      Array: "isArray",
      ArrayBuffer: "isView",
      "Map.prototype": "delete has",
      "Set.prototype": "delete has",
      "WeakMap.prototype": "delete has",
      "WeakSet.prototype": "delete has",
      "Object.prototype": "hasOwnProperty isPrototypeOf propertyIsEnumerable",
      Object: "hasOwn is isExtensible isFrozen isSealed",
      Reflect: "has isExtensible",
      Number: "isFinite isInteger isNaN isSafeInteger",
      "RegExp.prototype": "test",
      "String.prototype": "endsWith includes isWellFormed startsWith",
      "Boolean.prototype": "valueOf",
      "": "Boolean isFinite isNaN",
    },
  ],
  [
    UNDEFINED,
    {
      console: "debug error info log trace warn",
      "%TypedArray%.prototype": "set",
      "DataView.prototype":
        "setBigInt64 setBigUint64 setFloat16 setFloat32 setFloat64 setInt8 setInt16 setInt32 setUint8 setUint16 setUint32",
      "SharedArrayBuffer.prototype": "grow",
      "Map.prototype": "clear",
      "Set.prototype": "clear",
    },
  ],
  [only("symbol"), { Symbol: "for", "Symbol.prototype": "valueOf", "": "Symbol" }],
  [
    only("bigint"),
    {
      BigInt: "asIntN asUintN",
      "BigInt.prototype": "valueOf",
      "DataView.prototype": "getBigInt64 getBigUint64",
      "": "BigInt",
    },
  ],
  [only("number", "undefined"), { "String.prototype": "codePointAt" }],
  [only("string", "undefined"), { "String.prototype": "at" }],
];
