// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import { NATIVE_INTRINSIC_SELECTORS, NATIVE_REALM_CATALOG } from "../src/runtime/contracts/native-realm-catalog.js";
import { REGEXP_LEGACY_STATIC_IDS } from "../src/runtime/contracts/realm-regexp-legacy.js";
import {
  deriveNativeRealmRequirements,
  assertNativeRealmRequirementsIssued,
} from "../src/ir/program/native-realm-requirements.js";
import {
  planNativeRealmLiterals,
  requireNativeRealmLiteralPlan,
  readNativeRealmLiteralInput,
} from "../src/backend/wasmgc/program/native-realm-literals.js";
import {
  prepareNativeProgramStringInput,
  reserveNativeProgramFoundation,
} from "../src/backend/wasmgc/program/native-realm.js";
import {
  assertNativeStringValueReservationInput,
  planNativeStringValuePhysical,
} from "../src/backend/wasmgc/program/native-string-values.js";
import { prepareGetterProgram } from "./helpers/native-getter-invocation-fixture.js";
import {
  REALM_CALL_SOURCE,
  REALM_NO_SOURCE,
  realmInput,
  prepareBackendRealmProgram,
} from "./helpers/native-realm-source-integration.js";
import { encodePreparedIrProgram, decodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { createEmptyModule } from "../src/ir/types.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { collectNativeStringValueDemands } from "../src/ir/program/native-string-value-demands.js";
import type { NativeStringValueReservationInput } from "../src/backend/wasmgc/program/native-string-values.js";
import { deriveNativeVectorResourcePlan } from "../src/ir/program/native-vector-resources.js";
import { nativeRealmReservationInventory } from "../src/backend/wasmgc/program/native-realm.js";

let encoded: string;
beforeAll(() => {
  vi.stubEnv("JS2WASM_IR_GVN", "0");
  encoded = encodePreparedIrProgram(prepareGetterProgram(REALM_CALL_SOURCE));
  vi.unstubAllEnvs();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await setImmediate();
});
const source = () => decodePreparedIrProgram(encoded);
const population = (module: ReturnType<typeof createEmptyModule>) => [
  module.types.length,
  module.functions.length,
  module.globals.length,
  module.tags.length,
];
function selected() {
  return realmInput(source());
}
const intrinsic = (id: string) => NATIVE_REALM_CATALOG.intrinsics.find((row) => row.id === id)!;
const property = (id: string, name: string) => intrinsic(id).properties.find((row) => row.key.value === name)!;

describe("semantic native realm catalog and real selected demands", () => {
  it("retains the complete Object/Function identity graph and unavailable algorithms", () => {
    const rows = NATIVE_REALM_CATALOG.intrinsics;
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(
      rows.filter((row) => row.callable?.implementation !== "unavailable" && row.callable).map((row) => row.id),
    ).toEqual([
      "%Function.prototype%",
      "%ThrowTypeError%",
      "%Object%",
      "%Function%",
      // (#7354 O1) the Object statics whose call form the Prepared path lowers
      "%Object.assign%",
      "%Object.create%",
      "%Object.defineProperties%",
      "%Object.defineProperty%",
      "%Object.entries%",
      "%Object.freeze%",
      "%Object.fromEntries%",
      "%Object.getOwnPropertyDescriptor%",
      "%Object.getOwnPropertyDescriptors%",
      "%Object.getOwnPropertyNames%",
      "%Object.getOwnPropertySymbols%",
      "%Object.getPrototypeOf%",
      "%Object.groupBy%",
      "%Object.hasOwn%",
      "%Object.is%",
      "%Object.isExtensible%",
      "%Object.isFrozen%",
      "%Object.isSealed%",
      "%Object.keys%",
      "%Object.preventExtensions%",
      "%Object.seal%",
      "%Object.setPrototypeOf%",
      "%Object.values%",
      // (#7354 P1) the Object.prototype methods the realm holds as function objects
      "%Object.prototype.hasOwnProperty%",
      "%Object.prototype.isPrototypeOf%",
      "%Object.prototype.propertyIsEnumerable%",
      "%Object.prototype.toLocaleString%",
      "%Object.prototype.toString%",
      "%Object.prototype.valueOf%",
      // (#9155) the functions of its accessor property
      "%get Object.prototype.__proto__%",
      "%set Object.prototype.__proto__%",
      // (#8725) its legacy accessor methods
      "%Object.prototype.__defineGetter__%",
      "%Object.prototype.__defineSetter__%",
      "%Object.prototype.__lookupGetter__%",
      "%Object.prototype.__lookupSetter__%",
      "%Function.prototype.apply%",
      "%Function.prototype.bind%",
      "%Function.prototype.call%",
      "%Function.prototype.toString%",
      // (#8589) OrdinaryHasInstance, held where the program reads @@hasInstance
      "%Function.prototype[@@hasInstance]%",
      // (#7354 G1) the Error family: the constructors and Error.prototype.toString
      "%Error%",
      "%Error.prototype.toString%",
      // (#8353) Error.isError
      "%Error.isError%",
      // (#8686) the accessor Error.prototype.stack
      "%get Error.prototype.stack%",
      "%set Error.prototype.stack%",
      "%EvalError%",
      "%RangeError%",
      "%ReferenceError%",
      "%SyntaxError%",
      "%TypeError%",
      "%URIError%",
      // (#8096) AggregateError, Promise.any's rejection
      "%AggregateError%",
      // (#8459) SuppressedError
      "%SuppressedError%",
      // (#7350 B3a) the wrapper constructors, identity rows until B3bc
      "%String%",
      "%String.fromCharCode%",
      "%String.fromCodePoint%",
      "%String.raw%",
      "%String.prototype.at%",
      "%String.prototype.charAt%",
      "%String.prototype.charCodeAt%",
      "%String.prototype.codePointAt%",
      "%String.prototype.concat%",
      "%String.prototype.endsWith%",
      "%String.prototype.includes%",
      "%String.prototype.indexOf%",
      "%String.prototype.isWellFormed%",
      "%String.prototype.lastIndexOf%",
      "%String.prototype.localeCompare%",
      "%String.prototype.match%",
      "%String.prototype.matchAll%",
      "%String.prototype.normalize%",
      "%String.prototype.padEnd%",
      "%String.prototype.padStart%",
      "%String.prototype.repeat%",
      "%String.prototype.replace%",
      "%String.prototype.replaceAll%",
      "%String.prototype.search%",
      "%String.prototype.slice%",
      "%String.prototype.split%",
      "%String.prototype.startsWith%",
      "%String.prototype.substring%",
      "%String.prototype.toLocaleLowerCase%",
      "%String.prototype.toLocaleUpperCase%",
      "%String.prototype.toLowerCase%",
      "%String.prototype.toString%",
      "%String.prototype.toUpperCase%",
      "%String.prototype.toWellFormed%",
      "%String.prototype.trim%",
      "%String.prototype.trimEnd%",
      "%String.prototype.trimStart%",
      "%String.prototype.valueOf%",
      // (#7693) substr, Annex B, follows the §22.1.3 members
      "%String.prototype.substr%",
      // (#8588) the Annex B HTML methods, CreateHTML each
      "%String.prototype.anchor%",
      "%String.prototype.big%",
      "%String.prototype.blink%",
      "%String.prototype.bold%",
      "%String.prototype.fixed%",
      "%String.prototype.fontcolor%",
      "%String.prototype.fontsize%",
      "%String.prototype.italics%",
      "%String.prototype.link%",
      "%String.prototype.small%",
      "%String.prototype.strike%",
      "%String.prototype.sub%",
      "%String.prototype.sup%",
      // (#8129) String.prototype[@@iterator], which creates a String iterator
      "%String.prototype[@@iterator]%",
      "%Number%",
      "%Number.isFinite%",
      "%Number.isInteger%",
      "%Number.isNaN%",
      "%Number.isSafeInteger%",
      // (#7007, #8588) the decimal formats precede thisNumberValue's two in §21.1.3 order
      "%Number.prototype.toExponential%",
      "%Number.prototype.toFixed%",
      "%Number.prototype.toPrecision%",
      "%Number.prototype.toString%",
      "%Number.prototype.valueOf%",
      "%Boolean%",
      "%Boolean.prototype.toString%",
      "%Boolean.prototype.valueOf%",
      // (#9162) the global number predicates
      "%parseInt%",
      "%parseFloat%",
      "%isNaN%",
      "%isFinite%",
      "%Array%",
      // (#8083) Array.from and Array.of, in §23.1.2 order
      "%Array.from%",
      "%Array.fromAsync%",
      "%Array.isArray%",
      "%Array.of%",
      // (#8512) Array.prototype.at, shift and unshift
      "%Array.prototype.at%",
      "%Array.prototype.concat%",
      "%Array.prototype.copyWithin%",
      // (#8114) entries, keys and values create an array iterator
      "%Array.prototype.entries%",
      "%Array.prototype.every%",
      "%Array.prototype.fill%",
      "%Array.prototype.filter%",
      // (#8100) Array.prototype.find, findIndex, lastIndexOf, map, reduce, reduceRight and some
      "%Array.prototype.find%",
      "%Array.prototype.findIndex%",
      "%Array.prototype.findLast%",
      "%Array.prototype.findLastIndex%",
      "%Array.prototype.flat%",
      "%Array.prototype.flatMap%",
      "%Array.prototype.forEach%",
      // (#8122) Array.prototype.includes
      "%Array.prototype.includes%",
      "%Array.prototype.indexOf%",
      "%Array.prototype.join%",
      "%Array.prototype.keys%",
      "%Array.prototype.lastIndexOf%",
      "%Array.prototype.map%",
      "%Array.prototype.pop%",
      "%Array.prototype.push%",
      "%Array.prototype.reduce%",
      "%Array.prototype.reduceRight%",
      "%Array.prototype.reverse%",
      "%Array.prototype.shift%",
      // (#8070) Array.prototype.slice
      "%Array.prototype.slice%",
      "%Array.prototype.some%",
      // (#8122) Array.prototype.sort
      "%Array.prototype.sort%",
      "%Array.prototype.splice%",
      "%Array.prototype.toLocaleString%",
      "%Array.prototype.toReversed%",
      "%Array.prototype.toSorted%",
      "%Array.prototype.toSpliced%",
      "%Array.prototype.unshift%",
      "%Array.prototype.values%",
      "%Array.prototype.with%",
      "%Date%",
      "%Date.parse%",
      "%Date.UTC%",
      "%Date.prototype.getTime%",
      "%Date.prototype.valueOf%",
      "%Date.prototype.setTime%",
      // (#8154) the component getters and Annex B getYear / setYear
      "%Date.prototype.getDate%",
      "%Date.prototype.getDay%",
      "%Date.prototype.getFullYear%",
      "%Date.prototype.getHours%",
      "%Date.prototype.getMilliseconds%",
      "%Date.prototype.getMinutes%",
      "%Date.prototype.getMonth%",
      "%Date.prototype.getSeconds%",
      "%Date.prototype.getTimezoneOffset%",
      "%Date.prototype.getUTCDate%",
      "%Date.prototype.getUTCDay%",
      "%Date.prototype.getUTCFullYear%",
      "%Date.prototype.getUTCHours%",
      "%Date.prototype.getUTCMilliseconds%",
      "%Date.prototype.getUTCMinutes%",
      "%Date.prototype.getUTCMonth%",
      "%Date.prototype.getUTCSeconds%",
      "%Date.prototype.toDateString%",
      "%Date.prototype.toISOString%",
      "%Date.prototype.toLocaleDateString%",
      "%Date.prototype.toLocaleString%",
      "%Date.prototype.toLocaleTimeString%",
      // (#8297) ToDateString's method, which ToPrimitive of a Date calls
      "%Date.prototype.toString%",
      "%Date.prototype.toTimeString%",
      "%Date.prototype.toUTCString%",
      // (#8621) the component setters
      "%Date.prototype.setDate%",
      "%Date.prototype.setMilliseconds%",
      "%Date.prototype.setUTCDate%",
      "%Date.prototype.setUTCMilliseconds%",
      "%Date.prototype.setMonth%",
      "%Date.prototype.setSeconds%",
      "%Date.prototype.setUTCMonth%",
      "%Date.prototype.setUTCSeconds%",
      "%Date.prototype.setFullYear%",
      "%Date.prototype.setMinutes%",
      "%Date.prototype.setUTCFullYear%",
      "%Date.prototype.setUTCMinutes%",
      "%Date.prototype.setHours%",
      "%Date.prototype.setUTCHours%",
      "%Date.prototype.toJSON%",
      "%Date.prototype.getYear%",
      "%Date.prototype.setYear%",
      // (#8402) the Math members whose intrinsic is exact, and random
      "%Math.abs%",
      "%Math.sqrt%",
      "%Math.floor%",
      "%Math.fround%",
      "%Math.f16round%",
      "%Math.ceil%",
      "%Math.clz32%",
      "%Math.imul%",
      "%Math.max%",
      "%Math.min%",
      "%Math.trunc%",
      "%Math.asin%",
      "%Math.acos%",
      "%Math.asinh%",
      "%Math.acosh%",
      "%Math.atan%",
      "%Math.atanh%",
      "%Math.cbrt%",
      "%Math.round%",
      "%Math.sign%",
      "%Math.sin%",
      "%Math.cos%",
      "%Math.tan%",
      "%Math.sinh%",
      "%Math.cosh%",
      "%Math.tanh%",
      "%Math.exp%",
      "%Math.expm1%",
      "%Math.log%",
      "%Math.log10%",
      "%Math.log1p%",
      "%Math.log2%",
      "%Math.pow%",
      "%Math.atan2%",
      // (#9126) Math.hypot
      "%Math.hypot%",
      "%Math.random%",
      // (#8359) Math.sumPrecise
      "%Math.sumPrecise%",
      "%console.log%",
      "%console.warn%",
      "%console.error%",
      "%console.info%",
      "%console.debug%",
      // (#7979) the native Reflect functions
      "%Reflect.apply%",
      "%Reflect.construct%",
      "%Reflect.defineProperty%",
      "%Reflect.deleteProperty%",
      "%Reflect.get%",
      "%Reflect.getOwnPropertyDescriptor%",
      "%Reflect.getPrototypeOf%",
      "%Reflect.has%",
      "%Reflect.isExtensible%",
      "%Reflect.ownKeys%",
      "%Reflect.preventExtensions%",
      "%Reflect.set%",
      "%Reflect.setPrototypeOf%",
      // (#7732) the BigInt family: the constructor and thisBigIntValue's two methods
      "%BigInt%",
      // (#8502) its two statics
      "%BigInt.asUintN%",
      "%BigInt.asIntN%",
      "%BigInt.prototype.toLocaleString%",
      "%BigInt.prototype.toString%",
      "%BigInt.prototype.valueOf%",
      "%Symbol%",
      "%Symbol.for%",
      "%Symbol.keyFor%",
      "%Symbol.prototype.toString%",
      "%Symbol.prototype.valueOf%",
      "%get Symbol.prototype.description%",
      "%Date.prototype[@@toPrimitive]%",
      "%IteratorPrototype[@@dispose]%",
      "%AsyncIteratorPrototype[@@asyncDispose]%",
      // (#8040) Promise: the constructor's TypeErrors
      "%Promise%",
      // (#8091) the statics over NewPromiseCapability
      "%Promise.all%",
      "%Promise.allSettled%",
      "%Promise.any%",
      "%Promise.race%",
      "%Promise.reject%",
      "%Promise.resolve%",
      // (#8420) Promise.try, (#8586) withResolvers and the keyed combinators
      "%Promise.try%",
      "%Promise.withResolvers%",
      "%Promise.allKeyed%",
      "%Promise.allSettledKeyed%",
      // (#8071) then, catch and the resolving functions' built-ins
      "%Promise.prototype.catch%",
      "%Promise.prototype.finally%",
      "%Promise.prototype.then%",
      "%PromiseResolveFunctions%",
      "%PromiseRejectFunctions%",
      // (#8091) GetCapabilitiesExecutor and the combinators' element functions
      "%GetCapabilitiesExecutorFunctions%",
      "%PromiseAllResolveElementFunctions%",
      "%PromiseAllSettledResolveElementFunctions%",
      "%PromiseAllSettledRejectElementFunctions%",
      // (#8096) Promise.any's reject element functions and finally's closures
      "%PromiseAnyRejectElementFunctions%",
      "%PromiseThenFinallyFunctions%",
      "%PromiseCatchFinallyFunctions%",
      "%PromiseValueThunkFunctions%",
      "%PromiseThrowerFunctions%",
      // (#7699) RegExp(pattern, flags) of strings
      "%RegExp%",
      // (#9545) the getters of its legacy statics
      ...REGEXP_LEGACY_STATIC_IDS.filter((id) => id.startsWith("%get ")),
      // (#8847) RegExp.escape
      "%RegExp.escape%",
      "%RegExp.prototype.exec%",
      "%RegExp.prototype.test%",
      "%RegExp.prototype.compile%",
      // (#7739) RegExp.prototype's getter-only accessors
      "%get RegExp.prototype.flags%",
      "%get RegExp.prototype.hasIndices%",
      "%get RegExp.prototype.global%",
      "%get RegExp.prototype.ignoreCase%",
      "%get RegExp.prototype.multiline%",
      "%get RegExp.prototype.dotAll%",
      "%get RegExp.prototype.unicode%",
      "%get RegExp.prototype.unicodeSets%",
      "%get RegExp.prototype.sticky%",
      "%get RegExp.prototype.source%",
      // (#7933) the keyed collections: each constructor, its modelled methods and, unless weak, its `size` getter
      "%Map%",
      // (#9201) Map.groupBy
      "%Map.groupBy%",
      "%Map.prototype.delete%",
      "%Map.prototype.has%",
      "%Map.prototype.clear%",
      // (#8126) entries, keys and values create a Map or Set iterator
      "%Map.prototype.entries%",
      "%Map.prototype.forEach%",
      "%Map.prototype.values%",
      "%Map.prototype.get%",
      // (#8331) getOrInsert and getOrInsertComputed, of Map and WeakMap
      "%Map.prototype.getOrInsert%",
      "%Map.prototype.getOrInsertComputed%",
      "%Map.prototype.set%",
      "%Map.prototype.keys%",
      "%get Map.prototype.size%",
      "%Set%",
      "%Set.prototype.delete%",
      "%Set.prototype.has%",
      "%Set.prototype.clear%",
      "%Set.prototype.entries%",
      "%Set.prototype.forEach%",
      "%Set.prototype.values%",
      "%Set.prototype.add%",
      // (#8407) the Set methods
      "%Set.prototype.difference%",
      "%Set.prototype.intersection%",
      "%Set.prototype.isDisjointFrom%",
      "%Set.prototype.isSubsetOf%",
      "%Set.prototype.isSupersetOf%",
      "%Set.prototype.symmetricDifference%",
      "%Set.prototype.union%",
      "%get Set.prototype.size%",
      "%WeakMap%",
      "%WeakMap.prototype.delete%",
      "%WeakMap.prototype.has%",
      "%WeakMap.prototype.get%",
      "%WeakMap.prototype.getOrInsert%",
      "%WeakMap.prototype.getOrInsertComputed%",
      "%WeakMap.prototype.set%",
      "%WeakSet%",
      "%WeakSet.prototype.delete%",
      "%WeakSet.prototype.has%",
      "%WeakSet.prototype.add%",
      // (#8358, #8371) Iterator.prototype's helpers, %Iterator%'s statics and (#9249) the two accessors
      "%IteratorPrototype.chunks%",
      "%IteratorPrototype.drop%",
      "%IteratorPrototype.every%",
      "%IteratorPrototype.filter%",
      "%IteratorPrototype.find%",
      "%IteratorPrototype.flatMap%",
      "%IteratorPrototype.forEach%",
      "%IteratorPrototype.includes%",
      "%IteratorPrototype.join%",
      "%IteratorPrototype.map%",
      "%IteratorPrototype.reduce%",
      "%IteratorPrototype.some%",
      "%IteratorPrototype.take%",
      "%IteratorPrototype.toArray%",
      "%IteratorPrototype.windows%",
      "%Iterator.from%",
      "%Iterator.concat%",
      "%get IteratorPrototype.constructor%",
      "%set IteratorPrototype.constructor%",
      "%get IteratorPrototype.Symbol.toStringTag%",
      "%set IteratorPrototype.Symbol.toStringTag%",
      // (#8138) %GeneratorFunction%, held as an identity whose call refuses
      "%GeneratorFunction%",
      // (#8038) %GeneratorPrototype%'s methods, each a resume of the receiver's frame
      "%GeneratorPrototype.next%",
      "%GeneratorPrototype.return%",
      "%GeneratorPrototype.throw%",
      // (#8119) %IteratorPrototype%[@@iterator], which answers its `this`
      "%IteratorPrototype[@@iterator]%",
      // (#8114) %ArrayIteratorPrototype%.next, (#8126) %MapIteratorPrototype%'s and %SetIteratorPrototype%'s
      "%ArrayIteratorPrototype.next%",
      "%MapIteratorPrototype.next%",
      "%SetIteratorPrototype.next%",
      // (#8129) %StringIteratorPrototype%.next
      "%StringIteratorPrototype.next%",
      "%RegExpStringIteratorPrototype.next%",
      // (#8361) the methods of the iterator helper objects
      "%IteratorHelperPrototype.next%",
      "%IteratorHelperPrototype.return%",
      // (#8371) the methods of Iterator.from's wrapper
      "%WrapForValidIteratorPrototype.next%",
      "%WrapForValidIteratorPrototype.return%",
      // (#8039) the Proxy constructor, (#8254) `revocable` and the revokers' algorithm
      "%Proxy%",
      "%Proxy.revocable%",
      "%Proxy.revoker%",
      // (#7932) the buffer family: the constructors, their prototypes' getters and DataView's accessors
      "%ArrayBuffer%",
      "%get ArrayBuffer.prototype.byteLength%",
      // (#8571) the getters of a buffer's state, and the transfers, (#8692) and resize
      "%get ArrayBuffer.prototype.detached%",
      "%get ArrayBuffer.prototype.maxByteLength%",
      "%get ArrayBuffer.prototype.resizable%",
      "%get ArrayBuffer.prototype.immutable%",
      "%ArrayBuffer.prototype.slice%",
      "%ArrayBuffer.prototype.transfer%",
      "%ArrayBuffer.prototype.transferToFixedLength%",
      "%ArrayBuffer.prototype.resize%",
      "%ArrayBuffer.prototype.transferToImmutable%",
      "%ArrayBuffer.prototype.sliceToImmutable%",
      "%ArrayBuffer.isView%",
      "%DataView%",
      "%get DataView.prototype.buffer%",
      "%get DataView.prototype.byteLength%",
      "%get DataView.prototype.byteOffset%",
      "%DataView.prototype.getInt8%",
      "%DataView.prototype.setInt8%",
      "%DataView.prototype.getUint8%",
      "%DataView.prototype.setUint8%",
      "%DataView.prototype.getInt16%",
      "%DataView.prototype.setInt16%",
      "%DataView.prototype.getUint16%",
      "%DataView.prototype.setUint16%",
      "%DataView.prototype.getInt32%",
      "%DataView.prototype.setInt32%",
      "%DataView.prototype.getUint32%",
      "%DataView.prototype.setUint32%",
      "%DataView.prototype.getFloat32%",
      "%DataView.prototype.setFloat32%",
      "%DataView.prototype.getFloat64%",
      "%DataView.prototype.setFloat64%",
      // (#8419) binary16
      "%DataView.prototype.getFloat16%",
      "%DataView.prototype.setFloat16%",
      "%DataView.prototype.getBigInt64%",
      "%DataView.prototype.setBigInt64%",
      "%DataView.prototype.getBigUint64%",
      "%DataView.prototype.setBigUint64%",
      // (#7978) %TypedArray%, its prototype's getters and the nine constructors
      "%TypedArray%",
      "%get TypedArray.prototype.buffer%",
      "%get TypedArray.prototype.byteLength%",
      "%get TypedArray.prototype.byteOffset%",
      "%get TypedArray.prototype.length%",
      "%get TypedArray.prototype.Symbol.toStringTag%",
      // (#8070) %TypedArray.prototype%'s methods, each validating its receiver
      "%TypedArray.prototype.at%",
      "%TypedArray.prototype.copyWithin%",
      "%TypedArray.prototype.entries%",
      "%TypedArray.prototype.every%",
      "%TypedArray.prototype.fill%",
      "%TypedArray.prototype.filter%",
      "%TypedArray.prototype.find%",
      "%TypedArray.prototype.findIndex%",
      "%TypedArray.prototype.findLast%",
      "%TypedArray.prototype.findLastIndex%",
      "%TypedArray.prototype.forEach%",
      "%TypedArray.prototype.includes%",
      "%TypedArray.prototype.indexOf%",
      "%TypedArray.prototype.join%",
      "%TypedArray.prototype.keys%",
      "%TypedArray.prototype.lastIndexOf%",
      "%TypedArray.prototype.map%",
      "%TypedArray.prototype.reduce%",
      "%TypedArray.prototype.reduceRight%",
      "%TypedArray.prototype.reverse%",
      "%TypedArray.prototype.set%",
      "%TypedArray.prototype.slice%",
      "%TypedArray.prototype.some%",
      "%TypedArray.prototype.sort%",
      "%TypedArray.prototype.subarray%",
      "%TypedArray.prototype.toLocaleString%",
      "%TypedArray.prototype.toReversed%",
      "%TypedArray.prototype.toSorted%",
      "%TypedArray.prototype.values%",
      "%TypedArray.prototype.with%",
      // (#8098) %TypedArray%'s statics, each constructing from its `this`
      "%TypedArray.from%",
      "%TypedArray.of%",
      "%Int8Array%",
      "%Uint8Array%",
      // (#8332) Uint8Array's own base64 and hex built-ins
      "%Uint8Array.prototype.setFromBase64%",
      "%Uint8Array.prototype.setFromHex%",
      "%Uint8Array.prototype.toBase64%",
      "%Uint8Array.prototype.toHex%",
      "%Uint8Array.fromBase64%",
      "%Uint8Array.fromHex%",
      "%Int16Array%",
      "%Uint16Array%",
      "%Int32Array%",
      "%Uint32Array%",
      "%Float32Array%",
      "%Float64Array%",
      "%Uint8ClampedArray%",
      "%Float16Array%",
      "%AwaitFulfilledFunctions%",
      "%AwaitRejectedFunctions%",
      // (#8386) the async generators
      "%AsyncIteratorPrototype[@@asyncIterator]%",
      "%AsyncGeneratorFunction%",
      "%AsyncGeneratorPrototype.next%",
      "%AsyncGeneratorPrototype.return%",
      "%AsyncGeneratorPrototype.throw%",
      "%AsyncGeneratorResumeFunctions%",
      "%AsyncGeneratorSettleFunctions%",
      "%AsyncGeneratorServeFunctions%",
      "%PromiseAllKeyedResolveElementFunctions%",
      "%PromiseAllSettledKeyedResolveElementFunctions%",
      "%PromiseAllSettledKeyedRejectElementFunctions%",
      // (#8368) the constructor of async functions
      "%AsyncFunction%",
      // (#8572) the URI functions
      "%decodeURI%",
      "%decodeURIComponent%",
      "%encodeURI%",
      "%encodeURIComponent%",
      // (#8612) Annex B's string functions
      "%escape%",
      "%unescape%",
      // (#8108) the constructors' `get [Symbol.species]`
      "%get Array[@@species]%",
      "%get ArrayBuffer[@@species]%",
      "%get Map[@@species]%",
      "%get Promise[@@species]%",
      "%get RegExp[@@species]%",
      "%get Set[@@species]%",
      "%get TypedArray[@@species]%",
      // (#8365) SharedArrayBuffer's species, itself, and its prototype's getters ((#8929) `growable`, `maxByteLength`),
      // slice and grow
      "%get SharedArrayBuffer[@@species]%",
      "%SharedArrayBuffer%",
      "%get SharedArrayBuffer.prototype.byteLength%",
      "%get SharedArrayBuffer.prototype.growable%",
      "%get SharedArrayBuffer.prototype.maxByteLength%",
      "%SharedArrayBuffer.prototype.slice%",
      "%SharedArrayBuffer.prototype.grow%",
      // (#8540) the Atomics functions
      "%Atomics.add%",
      "%Atomics.and%",
      "%Atomics.compareExchange%",
      "%Atomics.exchange%",
      "%Atomics.isLockFree%",
      "%Atomics.load%",
      "%Atomics.notify%",
      "%Atomics.or%",
      "%Atomics.pause%",
      "%Atomics.store%",
      "%Atomics.sub%",
      "%Atomics.wait%",
      "%Atomics.waitAsync%",
      "%Atomics.xor%",
      // (#9723) held by a read of its key, as Date.prototype's
      "%Symbol.prototype[@@toPrimitive]%",
      // (#8570) the weak holders
      "%WeakRef%",
      "%WeakRef.prototype.deref%",
      "%FinalizationRegistry%",
      "%FinalizationRegistry.prototype.register%",
      "%FinalizationRegistry.prototype.unregister%",
      // (#8565) DisposableStack
      "%DisposableStack%",
      "%DisposableStack.prototype.adopt%",
      "%DisposableStack.prototype.defer%",
      "%DisposableStack.prototype.dispose%",
      "%DisposableStack.prototype.move%",
      "%DisposableStack.prototype.use%",
      "%get DisposableStack.prototype.disposed%",
      // (#8653) the arrays of BigInt elements
      "%BigInt64Array%",
      "%BigUint64Array%",
      // (#8898) AsyncDisposableStack
      "%AsyncDisposableStack%",
      "%AsyncDisposableStack.prototype.adopt%",
      "%AsyncDisposableStack.prototype.defer%",
      "%AsyncDisposableStack.prototype.disposeAsync%",
      "%AsyncDisposableStack.prototype.move%",
      "%AsyncDisposableStack.prototype.use%",
      "%get AsyncDisposableStack.prototype.disposed%",
    ]);
    for (const row of rows) {
      expect(Object.isFrozen(row)).toBe(true);
      if (row.prototype !== null) expect(rows.some((parent) => parent.id === row.prototype)).toBe(true);
      for (const p of row.properties) {
        const refs =
          p.kind === "accessor"
            ? [p.get, ...(p.set === undefined ? [] : [p.set])]
            : p.value.kind === "intrinsic"
              ? [p.value.id]
              : [];
        for (const id of refs) expect(rows.some((target) => target.id === id)).toBe(true);
      }
      if (row.callable?.implementation === "unavailable") {
        expect(row.callable.algorithm.length).toBeGreaterThan(0);
        expect(row.callable.requires.length).toBeGreaterThan(0);
      }
    }
    expect(NATIVE_REALM_CATALOG.remaining).toContain("public Number(value) provider");
  });
  it("retains callable prototype, constructor cycles and immutable Object prototype semantics", () => {
    expect(intrinsic("%Object.prototype%")).toMatchObject({
      prototype: null,
      immutablePrototype: true,
      constructible: false,
    });
    expect(intrinsic("%Function.prototype%")).toMatchObject({
      prototype: "%Object.prototype%",
      callable: { length: 0, initialName: "" },
    });
    for (const name of ["Object", "Function"]) {
      expect(intrinsic(`%${name}%`).constructible).toBe(true);
      expect(property(`%${name}%`, "prototype")).toMatchObject({
        writable: false,
        configurable: false,
        value: { id: `%${name}.prototype%` },
      });
      expect(property(`%${name}.prototype%`, "constructor")).toMatchObject({
        writable: true,
        configurable: true,
        value: { id: `%${name}%` },
      });
    }
    expect(intrinsic("%Object.assign%").callable?.length).toBe(2);
    expect(intrinsic("%Function%").callable?.length).toBe(1);
  });
  it("retains restricted accessors, symbol-name attributes and legacy optional tags", () => {
    for (const name of ["caller", "arguments"])
      expect(property("%Function.prototype%", name)).toMatchObject({
        kind: "accessor",
        get: "%ThrowTypeError%",
        set: "%ThrowTypeError%",
        enumerable: false,
        configurable: true,
      });
    expect(intrinsic("%ThrowTypeError%").extensible).toBe(false);
    expect(property("%ThrowTypeError%", "length")).toMatchObject({ writable: false, configurable: false });
    expect(property("%Function.prototype%", "Symbol.hasInstance")).toMatchObject({
      key: { kind: "symbol" },
      writable: false,
      enumerable: false,
      configurable: false,
    });
    expect(intrinsic("%Function.prototype[@@hasInstance]%").callable).toMatchObject({
      initialName: "[Symbol.hasInstance]",
      length: 1,
    });
    // (#8589) §23.1.3.41: a read-only, configurable reference to a null-prototype object of `true` properties.
    expect(property("%Array.prototype%", "Symbol.unscopables")).toMatchObject({
      value: { kind: "intrinsic", id: "%Array.prototype[@@unscopables]%" },
      writable: false,
      enumerable: false,
      configurable: true,
    });
    expect(intrinsic("%Array.prototype[@@unscopables]%")).toMatchObject({ prototype: null, extensible: true });
    expect(property("%Array.prototype[@@unscopables]%", "flat")).toMatchObject({
      value: { kind: "boolean", value: true },
      writable: true,
      enumerable: true,
      configurable: true,
    });
    for (const name of ["__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__"])
      expect(property("%Object.prototype%", name)).toMatchObject({ normativeOptional: true, legacy: true });
    expect(intrinsic("%Function.prototype%").aliases).toContain("Function.prototype");
  });
  it("issues only from actual selected program/projection/source occurrences", () => {
    const { requirements: r, program, projection } = selected();
    expect(r.program).toBe(program);
    expect(r.projection).toBe(projection);
    expect(r.source!.units).toHaveLength(1);
    expect(r.description.sourceUnits).toEqual(r.source!.units.map((row) => row.unitId));
    // The source closure is a function object (F1a), so its creation is the one object use.
    expect(r.access.uses.map((row) => row.feature)).toEqual(["js.object.init-function"]);
    expect(r.description.features).toEqual(["js.object.init-function"]);
    expect(r.description.catalog).toEqual(NATIVE_REALM_CATALOG);
    expect(r.description.completionScope).toBe("native-realm-bootstrap");
    expect(r.description.unavailable.length).toBeGreaterThan(20);
    expect(() => assertNativeRealmRequirementsIssued(r)).not.toThrow();
  });
  it("(#8670) describes a realm by what it provides, not by how often the program uses it", () => {
    const [math, object] = ["%Math%", "%Object%"].map((id) => NATIVE_INTRINSIC_SELECTORS.indexOf(id));
    const { access, description } = realmInput(
      prepareBackendRealmProgram([object!, "js.object.create-null", math!, object!, "js.object.create-null"]),
    ).requirements;
    expect(access.uses).toHaveLength(5);
    expect(description.features).toEqual(["js.object.intrinsic", "js.object.create-null"]);
    expect(description.intrinsicSelectors).toEqual([object, math]);
  });
  it("selects a constructed typed-IR no-source object demand through genuine preparation", () => {
    const program = prepareBackendRealmProgram();
    const { requirements: r, input } = realmInput(program);
    expect(r.source).toBeUndefined();
    expect(r.description.sourceUnits).toEqual([]);
    expect(r.description.features).toEqual(["js.object.create-null"]);
    for (const functions of [program.ir.functions, r.projection.prepared.functions]) {
      const calls = functions
        .flatMap((fn) => fn.blocks.flatMap((block) => block.instrs))
        .filter((row) => row.kind === "call");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        target: { binding: { kind: "intrinsic" }, name: "js.object.create-null" },
        args: [],
        resultType: { kind: "val", val: { kind: "externref" } },
      });
    }
    expect(input.invocationRequirements).toBeUndefined();
    expect(input.plan.mode).toBe("realm-bootstrap");
  });
  it("takes the legalized ToNumber for Number of an object, which this module policy cannot serve", () => {
    // (#7350 B3a) On the Prepared lane `Number(v)` no longer routes an operand to js.number.from-value: the object is
    // boxed into the carrier and converted by the legalization, whose kind tests need the extern-is-undefined probe
    // this fixture's policy leaves unsupported (the test262 lane's policy has it).
    expect(() => prepareGetterProgram(REALM_NO_SOURCE)).toThrow(/js\.extern\.is_undefined is unavailable/);
  });
  it("does not select a scalar program with no realm use", () => {
    const program = prepareGetterProgram("export function run(): number { return 7; }");
    expect(deriveNativeRealmRequirements(program, program.runtime[0]!)).toBeUndefined();
  });
  it("rejects copied realm packs, foreign projections and foreign source issuers", () => {
    const a = selected(),
      b = selected();
    expect(() => assertNativeRealmRequirementsIssued({ ...a.requirements })).toThrow(/unissued|copied/);
    expect(() => deriveNativeRealmRequirements(a.program, b.projection)).toThrow();
    expect(() => deriveNativeRealmRequirements(a.program, a.projection, b.requirements.source)).toThrow(
      /foreign|detached/,
    );
  });
});

describe("authenticated supplemental literals and reservation input", () => {
  for (const utf8 of [false, true])
    it(`preserves prior literal order and distinct UTF16 empty sentinel, utf8=${utf8}`, () => {
      const program = source(),
        projection = program.runtime[0]!,
        r = deriveNativeRealmRequirements(program, projection)!;
      const input = prepareNativeProgramStringInput(program, projection, { utf8Storage: utf8 }, undefined, r)!;
      if ("kind" in input) throw Error(JSON.stringify(input));
      const prior = planNativeStringValuePhysical(
        collectNativeStringValueDemands(program, projection),
        { representation: "native-string", utf8Storage: utf8, stringConcatEmptyIdentity: true },
        input.invocationRequirements,
      );
      if (prior.kind !== "planned") throw Error("real invocation lost original string plan");
      expect(input.plan.literalRequirements.literals.slice(0, prior.plan.literalRequirements.literals.length)).toEqual(
        prior.plan.literalRequirements.literals,
      );
      expect(input.plan.literalRequirements.literals).toContainEqual({ value: "", encoding: "wtf16" });
      const utf16 = planNativeRealmLiterals(r, false).literals;
      expect(utf16.every((row) => row.encoding === "wtf16")).toBe(true);
      expect(utf16.filter((row) => row.value === "")).toEqual([{ value: "", encoding: "wtf16" }]);
      expect(utf16.filter((row) => row.value === "length")).toEqual([{ value: "length", encoding: "wtf16" }]);
      const selectedLiterals = utf16.map((row) => ({
        value: row.value,
        encoding: utf8 ? "utf8-guaranteed" : "wtf16",
      }));
      expect(input.realmLiterals!.literals).toEqual([
        ...selectedLiterals,
        ...(utf8
          ? [
              { value: "", encoding: "wtf16" },
              { value: "length", encoding: "wtf16" },
            ]
          : []),
      ]);
      if (utf8) {
        expect(input.realmLiterals!.literals).toContainEqual({ value: "", encoding: "utf8-guaranteed" });
        expect(input.realmLiterals!.literals).toContainEqual({ value: "length", encoding: "utf8-guaranteed" });
        expect(input.realmLiterals!.literals.filter((row) => row.encoding === "wtf16")).toEqual([
          { value: "", encoding: "wtf16" },
          { value: "length", encoding: "wtf16" },
        ]);
      }
      expect(planNativeRealmLiterals(r, utf8)).toBe(input.realmLiterals);
      expect(input.invocationRequirements!.source).toBe(r.source);
      expect(() => assertNativeStringValueReservationInput(input)).not.toThrow();
    });
  it("retains the automatically derived invocation when no optional issuers are supplied", () => {
    const program = source(),
      input = prepareNativeProgramStringInput(program, program.runtime[0]!, {})!;
    if ("kind" in input) throw Error(JSON.stringify(input));
    expect(input.invocationRequirements!.uses.length).toBeGreaterThan(0);
    expect(input.realmRequirements).toBeUndefined();
    expect(() => assertNativeStringValueReservationInput(input)).not.toThrow();
  });
  it("rejects copied, cross-program and wrong-encoding supplemental literal plans", () => {
    const a = selected(),
      b = selected(),
      literals = a.input.realmLiterals!;
    expect(() => requireNativeRealmLiteralPlan({ ...literals }, a.requirements, false)).toThrow(/copied/);
    expect(() => requireNativeRealmLiteralPlan(literals, b.requirements, false)).toThrow(/foreign/);
    expect(() => requireNativeRealmLiteralPlan(literals, a.requirements, true)).toThrow(/substituted/);
  });
  it.each([
    "missing-requirements",
    "missing-literals",
    "null",
    "accessor",
    "hidden",
    "inherited",
    "copy",
    "foreign",
  ] as const)("refuses %s pair before any physical reservation", (kind) => {
    const f = selected(),
      input = { ...f.input } as Record<string, unknown>;
    let calls = 0;
    if (kind === "missing-requirements") Reflect.deleteProperty(input, "realmRequirements");
    if (kind === "missing-literals") Reflect.deleteProperty(input, "realmLiterals");
    if (kind === "null") input.realmRequirements = null;
    if (kind === "accessor")
      Object.defineProperty(input, "realmRequirements", {
        enumerable: true,
        get: () => {
          calls++;
          return f.requirements;
        },
      });
    if (kind === "hidden")
      Object.defineProperty(input, "realmLiterals", { value: f.input.realmLiterals, enumerable: false });
    if (kind === "inherited") {
      Reflect.deleteProperty(input, "realmRequirements");
      Reflect.deleteProperty(input, "realmLiterals");
      Object.setPrototypeOf(input, { realmRequirements: f.requirements, realmLiterals: f.input.realmLiterals });
    }
    if (kind === "copy") input.realmLiterals = { ...f.input.realmLiterals };
    if (kind === "foreign") input.realmRequirements = selected().requirements;
    const module = createEmptyModule(),
      tx = new PhysicalModuleReservations(module),
      before = population(module);
    expect(() =>
      reserveNativeProgramFoundation(
        tx,
        f.vectorPlan,
        f.input.plan.literalRequirements,
        input as unknown as NativeStringValueReservationInput,
      ),
    ).toThrow();
    expect(population(module)).toEqual(before);
    expect(calls).toBe(0);
  });
  it("does not reinterpret ordinary absent supplemental fields as a selected realm", () => {
    expect(readNativeRealmLiteralInput({}, false)).toBeUndefined();
  });
  it("rejects a shortened literal declaration before allocation", () => {
    const f = selected(),
      module = createEmptyModule(),
      tx = new PhysicalModuleReservations(module);
    const literals = {
      ...f.input.plan.literalRequirements,
      literals: f.input.plan.literalRequirements.literals.slice(1),
    };
    expect(() => reserveNativeProgramFoundation(tx, f.vectorPlan, literals, f.input)).toThrow(/declaration differs/);
    expect(population(module)).toEqual([0, 0, 0, 0]);
  });
  it.each(["foreign", "omitted-owner"] as const)("refuses the %s vector census before allocation", (kind) => {
    const f = selected(),
      module = createEmptyModule(),
      tx = new PhysicalModuleReservations(module);
    const program = prepareGetterProgram("export function run(): number { return 2; }", false, "./foreign.ts");
    const projection = program.runtime[0]!;
    const foreign = deriveNativeVectorResourcePlan({
      functions: program.ir.functions,
      abiEntries: program.abi.entries,
      policy: projection.prepared.manifest.policy,
      providers: projection.prepared.manifest.providers,
      backend: projection.backend,
      target: projection.target,
    });
    const plan = kind === "foreign" ? foreign : { ...f.vectorPlan, demands: f.vectorPlan.demands.slice(1) };
    if (kind === "omitted-owner") {
      expect(f.vectorPlan.demands.length).toBeGreaterThan(0);
      expect(plan.anchor).toBe(f.vectorPlan.anchor);
      expect(plan.layouts).toEqual(f.vectorPlan.layouts);
    }
    expect(() => reserveNativeProgramFoundation(tx, plan, f.input.plan.literalRequirements, f.input)).toThrow(
      /vector plan differs/,
    );
    expect(population(module)).toEqual([0, 0, 0, 0]);
  });
  it("accepts an equal vector description and rejects its later changed owner census", () => {
    const f = selected(),
      module = createEmptyModule(),
      tx = new PhysicalModuleReservations(module);
    const plan = structuredClone(f.vectorPlan);
    const foundation = reserveNativeProgramFoundation(tx, plan, f.input.plan.literalRequirements, f.input);
    expect(foundation.realm).toBeDefined();
    expect(() => nativeRealmReservationInventory(tx, foundation.realm!)).toThrow(/incomplete realm reservation/);
    (plan.demands as unknown[]).pop();
    expect(() => nativeRealmReservationInventory(tx, foundation.realm!)).toThrow(/vector plan differs/);
  });
});
