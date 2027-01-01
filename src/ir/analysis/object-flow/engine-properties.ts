// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) The properties of the objects that the language makes, so that what the analysis finds does not depend on
// the engine it runs in. Has what Node 22 and Node 25 have and (#9943) what js2 itself has beyond them; a name that is
// missing here is taken for a property that is not there.

/**
 * By path, the global object under the empty one. A name alone holds an object or a function, `:get` stands for a
 * getter, and `:number`, … for the type of what it holds. `@` stands for the properties with a symbol for a name, with
 * the name of the method that iterates the object where it has one.
 */
const PROPERTIES: Readonly<Record<string, string>> = {
  // What the iterators of the language inherit from, which has no path. Those of `Iterator.from` and its helpers have `return`.
  "%Iterator%.prototype": "next return:get @",
  // What the constructors of typed arrays inherit from, which has no path either.
  "%TypedArray%": "from of prototype @",
  "%TypedArray%.prototype":
    "at copyWithin every fill filter find findIndex findLast findLastIndex forEach includes indexOf join lastIndexOf map reverse reduce reduceRight set slice some sort subarray toReversed toSorted with entries keys values toLocaleString toString buffer:get byteLength:get byteOffset:get length:get @values",
  "": "parseFloat parseInt decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape eval isFinite isNaN globalThis JSON Math Intl Atomics Reflect console performance Object Function Array Number Boolean String Symbol Date Promise RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError ArrayBuffer Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array Float16Array Float32Array Float64Array Uint8ClampedArray BigUint64Array BigInt64Array DataView Map BigInt Set WeakMap WeakSet Proxy FinalizationRegistry WeakRef Iterator SharedArrayBuffer Infinity:number NaN:number undefined:undefined",
  AggregateError: "prototype",
  "AggregateError.prototype": "name:string message:string",
  Array: "isArray from of fromAsync prototype @",
  "Array.prototype":
    "at concat copyWithin fill find findIndex findLast findLastIndex lastIndexOf pop push reverse shift unshift slice sort splice includes indexOf join keys entries values forEach filter flat flatMap map every some reduce reduceRight toReversed toSorted toSpliced with toLocaleString toString length:number @values",
  ArrayBuffer: "isView prototype @",
  "ArrayBuffer.prototype":
    "slice resize transfer transferToFixedLength transferToImmutable sliceToImmutable byteLength:get maxByteLength:get resizable:get detached:get immutable:get @",
  "AsyncFunction.prototype": "@",
  "AsyncGeneratorFunction.prototype": "prototype @",
  "AsyncGeneratorFunction.prototype.prototype": "next return throw @",
  "AsyncIterator.prototype": "@",
  Atomics: "pause load store add sub and or xor exchange compareExchange isLockFree wait waitAsync notify @",
  BigInt: "asUintN asIntN prototype",
  "BigInt.prototype": "toLocaleString toString valueOf @",
  BigInt64Array: "prototype BYTES_PER_ELEMENT:number",
  "BigInt64Array.prototype": "BYTES_PER_ELEMENT:number",
  BigUint64Array: "prototype BYTES_PER_ELEMENT:number",
  "BigUint64Array.prototype": "BYTES_PER_ELEMENT:number",
  Boolean: "prototype",
  "Boolean.prototype": "toString valueOf",
  DataView: "prototype",
  "DataView.prototype":
    "getFloat16 setFloat16 getInt8 setInt8 getUint8 setUint8 getInt16 setInt16 getUint16 setUint16 getInt32 setInt32 getUint32 setUint32 getFloat32 setFloat32 getFloat64 setFloat64 getBigInt64 setBigInt64 getBigUint64 setBigUint64 buffer:get byteLength:get byteOffset:get @",
  Date: "now parse UTC prototype",
  "Date.prototype":
    "toString toDateString toTimeString toISOString toUTCString toGMTString getDate setDate getDay getFullYear setFullYear getHours setHours getMilliseconds setMilliseconds getMinutes setMinutes getMonth setMonth getSeconds setSeconds getTime setTime getTimezoneOffset getUTCDate setUTCDate getUTCDay getUTCFullYear setUTCFullYear getUTCHours setUTCHours getUTCMilliseconds setUTCMilliseconds getUTCMinutes setUTCMinutes getUTCMonth setUTCMonth getUTCSeconds setUTCSeconds valueOf getYear setYear toJSON toLocaleString toLocaleDateString toLocaleTimeString toTemporalInstant @",
  Error: "isError captureStackTrace prototype stackTraceLimit:number",
  "Error.prototype": "toString name:string message:string",
  EvalError: "prototype",
  "EvalError.prototype": "name:string message:string",
  FinalizationRegistry: "prototype",
  "FinalizationRegistry.prototype": "register unregister @",
  Float16Array: "prototype BYTES_PER_ELEMENT:number",
  "Float16Array.prototype": "BYTES_PER_ELEMENT:number",
  Float32Array: "prototype BYTES_PER_ELEMENT:number",
  "Float32Array.prototype": "BYTES_PER_ELEMENT:number",
  Float64Array: "prototype BYTES_PER_ELEMENT:number",
  "Float64Array.prototype": "BYTES_PER_ELEMENT:number",
  Function: "prototype",
  "Function.prototype": "apply bind call toString arguments:get caller:get @",
  "GeneratorFunction.prototype": "prototype @",
  "GeneratorFunction.prototype.prototype": "next return throw @",
  Int16Array: "prototype BYTES_PER_ELEMENT:number",
  "Int16Array.prototype": "BYTES_PER_ELEMENT:number",
  Int32Array: "prototype BYTES_PER_ELEMENT:number",
  "Int32Array.prototype": "BYTES_PER_ELEMENT:number",
  Int8Array: "prototype BYTES_PER_ELEMENT:number",
  "Int8Array.prototype": "BYTES_PER_ELEMENT:number",
  Intl: "DurationFormat getCanonicalLocales supportedValuesOf DateTimeFormat NumberFormat Collator PluralRules RelativeTimeFormat ListFormat Locale DisplayNames Segmenter @",
  "Intl.Collator": "supportedLocalesOf prototype",
  "Intl.Collator.prototype": "resolvedOptions compare:get @",
  "Intl.DateTimeFormat": "supportedLocalesOf prototype",
  "Intl.DateTimeFormat.prototype": "resolvedOptions formatToParts formatRange formatRangeToParts format:get @",
  "Intl.DisplayNames": "supportedLocalesOf prototype",
  "Intl.DisplayNames.prototype": "resolvedOptions of @",
  "Intl.DurationFormat": "supportedLocalesOf prototype",
  "Intl.DurationFormat.prototype": "resolvedOptions format formatToParts @",
  "Intl.ListFormat": "supportedLocalesOf prototype",
  "Intl.ListFormat.prototype": "resolvedOptions format formatToParts @",
  "Intl.Locale": "prototype",
  "Intl.Locale.prototype":
    "getCalendars getCollations getHourCycles getNumberingSystems getTextInfo getTimeZones getWeekInfo firstDayOfWeek:get toString maximize minimize language:get script:get region:get baseName:get calendar:get caseFirst:get collation:get hourCycle:get numeric:get numberingSystem:get calendars:get collations:get hourCycles:get numberingSystems:get textInfo:get timeZones:get weekInfo:get @",
  "Intl.NumberFormat": "supportedLocalesOf prototype",
  "Intl.NumberFormat.prototype": "resolvedOptions formatToParts formatRange formatRangeToParts format:get @",
  "Intl.PluralRules": "supportedLocalesOf prototype",
  "Intl.PluralRules.prototype": "resolvedOptions select selectRange @",
  "Intl.RelativeTimeFormat": "supportedLocalesOf prototype",
  "Intl.RelativeTimeFormat.prototype": "resolvedOptions format formatToParts @",
  "Intl.Segmenter": "supportedLocalesOf prototype",
  "Intl.Segmenter.prototype": "resolvedOptions segment @",
  Iterator: "concat from zip zipKeyed prototype",
  "Iterator.prototype":
    "reduce toArray forEach some every find map filter take drop flatMap chunks windows includes join @",
  JSON: "parse stringify rawJSON isRawJSON @",
  Map: "groupBy prototype @",
  "Map.prototype":
    "getOrInsert getOrInsertComputed get set has delete clear entries forEach keys values size:get @entries",
  Math: "f16round sumPrecise abs acos acosh asin asinh atan atanh atan2 ceil cbrt expm1 clz32 cos cosh exp floor fround hypot imul log log1p log2 log10 max min pow random round sign sin sinh sqrt tan tanh trunc E:number LN10:number LN2:number LOG10E:number LOG2E:number PI:number SQRT1_2:number SQRT2:number @",
  Number:
    "isFinite isInteger isNaN isSafeInteger parseFloat parseInt prototype MAX_VALUE:number MIN_VALUE:number NaN:number NEGATIVE_INFINITY:number POSITIVE_INFINITY:number MAX_SAFE_INTEGER:number MIN_SAFE_INTEGER:number EPSILON:number",
  "Number.prototype": "toExponential toFixed toPrecision toString valueOf toLocaleString",
  Object:
    "assign getOwnPropertyDescriptor getOwnPropertyDescriptors getOwnPropertyNames getOwnPropertySymbols hasOwn is preventExtensions seal create defineProperties defineProperty freeze getPrototypeOf setPrototypeOf isExtensible isFrozen isSealed keys entries fromEntries values groupBy prototype",
  "Object.prototype":
    "__defineGetter__ __defineSetter__ hasOwnProperty __lookupGetter__ __lookupSetter__ isPrototypeOf propertyIsEnumerable toString valueOf toLocaleString __proto__:get",
  Promise: "try all allKeyed allSettled allSettledKeyed any race resolve reject withResolvers prototype @",
  "Promise.prototype": "then catch finally @",
  Proxy: "revocable",
  RangeError: "prototype",
  "RangeError.prototype": "name:string message:string",
  ReferenceError: "prototype",
  "ReferenceError.prototype": "name:string message:string",
  Reflect:
    "defineProperty deleteProperty apply construct get getOwnPropertyDescriptor getPrototypeOf has isExtensible ownKeys preventExtensions set setPrototypeOf @",
  RegExp:
    "escape prototype input:get $_:get lastMatch:get $&:get lastParen:get $+:get leftContext:get $`:get rightContext:get $':get $1:get $2:get $3:get $4:get $5:get $6:get $7:get $8:get $9:get @",
  "RegExp.prototype":
    "exec compile toString test dotAll:get flags:get global:get hasIndices:get ignoreCase:get multiline:get source:get sticky:get unicode:get unicodeSets:get @",
  Set: "prototype @",
  "Set.prototype":
    "has add delete clear entries forEach values keys union intersection difference symmetricDifference isSubsetOf isSupersetOf isDisjointFrom size:get @values",
  SharedArrayBuffer: "prototype @",
  "SharedArrayBuffer.prototype": "slice grow byteLength:get maxByteLength:get growable:get @",
  String: "fromCharCode fromCodePoint raw prototype",
  "String.prototype":
    "anchor at big blink bold charAt charCodeAt codePointAt concat endsWith fontcolor fontsize fixed includes indexOf isWellFormed italics lastIndexOf link localeCompare match matchAll normalize padEnd padStart repeat replace replaceAll search slice small split strike sub substr substring sup startsWith toString toWellFormed trim trimStart trimLeft trimEnd trimRight toLocaleLowerCase toLocaleUpperCase toLowerCase toUpperCase valueOf length:number @",
  Symbol:
    "asyncDispose:symbol dispose:symbol for keyFor prototype asyncIterator:symbol hasInstance:symbol isConcatSpreadable:symbol iterator:symbol match:symbol matchAll:symbol replace:symbol search:symbol species:symbol split:symbol toPrimitive:symbol toStringTag:symbol unscopables:symbol",
  "Symbol.prototype": "toString valueOf description:get @",
  SyntaxError: "prototype",
  "SyntaxError.prototype": "name:string message:string",
  TypeError: "prototype",
  "TypeError.prototype": "name:string message:string",
  URIError: "prototype",
  "URIError.prototype": "name:string message:string",
  Uint16Array: "prototype BYTES_PER_ELEMENT:number",
  "Uint16Array.prototype": "BYTES_PER_ELEMENT:number",
  Uint32Array: "prototype BYTES_PER_ELEMENT:number",
  "Uint32Array.prototype": "BYTES_PER_ELEMENT:number",
  Uint8Array: "fromBase64 fromHex prototype BYTES_PER_ELEMENT:number",
  "Uint8Array.prototype": "toBase64 toHex setFromBase64 setFromHex BYTES_PER_ELEMENT:number",
  Uint8ClampedArray: "prototype BYTES_PER_ELEMENT:number",
  "Uint8ClampedArray.prototype": "BYTES_PER_ELEMENT:number",
  WeakMap: "prototype",
  "WeakMap.prototype": "getOrInsert getOrInsertComputed delete get set has @",
  WeakRef: "prototype",
  "WeakRef.prototype": "deref @",
  WeakSet: "prototype",
  "WeakSet.prototype": "delete has add @",
  console:
    "debug error info log warn dir dirxml table trace group groupCollapsed groupEnd clear count countReset assert profile profileEnd time timeLog timeEnd timeStamp context createTask @",
  // (#10829) Only what js2 has: that of Node has more, which a program does not find.
  performance: "now timeOrigin:get",
};

/** Objects that are neither a function nor a prototype. */
const NAMESPACES: ReadonlySet<string> = new Set([
  "Atomics",
  "Intl",
  "JSON",
  "Math",
  "Reflect",
  "console",
  "globalThis",
  "performance",
]);

const listedAt = (path: string): readonly string[] =>
  Object.hasOwn(PROPERTIES, path) ? PROPERTIES[path]!.split(" ") : [];

const parsed = new Map<string, ReadonlyMap<string, string>>();

function propertiesOf(path: string): ReadonlyMap<string, string> {
  let properties = parsed.get(path);
  if (!properties) {
    properties = new Map(
      listedAt(path)
        .map((each) => each.split(":") as [string, string?])
        .map(([name, kind = "object"]) => [name, kind]),
    );
    parsed.set(path, properties);
  }
  return properties;
}

/** What the property holds: `object` (also for a function), `get` for a getter, or a primitive type. */
export function engineProperty(path: string, name: string): string | undefined {
  if (isEngineFunction(path) && (name === "length" || name === "name")) return name === "name" ? "string" : "number";
  return propertiesOf(path).get(name);
}

/** The names of all that `engineProperty` knows, but for `__proto__`. */
export const engineProperties = (path: string): string[] =>
  [...propertiesOf(path).keys()].filter((name) => name !== "__proto__" && !name.startsWith("@"));

/** (#9765) The path of the function of arrays that has the name of one of typed arrays; any other path as it is. */
export const asOfArray = (path: string): string => path.replace(/^%TypedArray%/, "Array");

export const isEngineFunction = (path: string): boolean =>
  path === "Function.prototype" || !(path === "" || path.endsWith(".prototype") || NAMESPACES.has(path));

/** The names of the methods of prototypes, and those of iterators, whose prototypes have no name. */
const METHODS: ReadonlySet<string> = new Set([
  "next",
  "return",
  "throw",
  ...Object.keys(PROPERTIES)
    .filter((path) => path.endsWith(".prototype"))
    .flatMap((path) => engineProperties(path).filter((name) => engineProperty(path, name) === "object")),
]);

/** Whether a prototype of the language has a function of this name. */
export const isEngineMethod = (name: string): boolean => METHODS.has(name);

/** The name of the method that iterates the object: empty where it has none, undefined without any symbol. */
export const engineIterator = (path: string): string | undefined =>
  listedAt(path)
    .find((each) => each.startsWith("@"))
    ?.slice(1);
