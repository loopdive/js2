// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions of the language that give one primitive type and store nothing.
import { BOOLEAN, INT32, type Known, NUMBER, only, STRING, UNDEFINED } from "../known.js";

/** By owner, the names of its functions. */
export const RESULTS: readonly (readonly [Known, Record<string, string>])[] = [
  [
    NUMBER,
    {
      "Array.prototype": "indexOf lastIndexOf",
      "String.prototype": "charCodeAt indexOf lastIndexOf localeCompare",
      "Date.prototype":
        "getDate getDay getFullYear getHours getMilliseconds getMinutes getMonth getSeconds getTime getTimezoneOffset getUTCDate getUTCDay getUTCFullYear getUTCHours getUTCMilliseconds getUTCMinutes getUTCMonth getUTCSeconds setTime valueOf",
      "%TypedArray%.prototype": "indexOf lastIndexOf",
      "DataView.prototype": "getFloat16 getFloat32 getFloat64 getUint32",
      Date: "now parse UTC",
      Math: "abs acos acosh asin asinh atan atan2 atanh cbrt ceil cos cosh exp expm1 floor fround hypot log log10 log1p log2 max min pow random round sign sin sinh sqrt tan tanh trunc",
      Number: "parseFloat parseInt",
      "Number.prototype": "valueOf",
      "": "Number parseFloat parseInt",
    },
  ],
  [INT32, { Math: "clz32 imul", "DataView.prototype": "getInt8 getInt16 getInt32 getUint8 getUint16" }],
  [
    STRING,
    {
      "Array.prototype": "join toLocaleString",
      "%TypedArray%.prototype": "join toLocaleString",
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
      "%TypedArray%.prototype": "includes",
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
  [only("symbol"), { Symbol: "for", "": "Symbol" }],
  [only("bigint"), { BigInt: "asIntN asUintN", "DataView.prototype": "getBigInt64 getBigUint64", "": "BigInt" }],
  [only("number", "undefined"), { "String.prototype": "codePointAt" }],
  [only("string", "undefined"), { "String.prototype": "at" }],
];
