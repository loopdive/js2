// Specification arithmetic must not consult a replacement installed by user code.
export const floor = Math.floor;
// Number/BigInt calls retain constructor conversion semantics.
export const numberFrom = Number;
export const bigIntFrom = BigInt;
export const objectFrom = Object;
// A derived class can allocate its receiver without the base-class prototype read.
export const nullClassBase = null;
export const objectCreate = Object.create;
// ECMA-262 §10.1.13–14 use the requested prototype or the intrinsic fallback.
// This fallback is limited to the polyfill's own realm.
// https://tc39.es/ecma262/#sec-getprototypefromconstructor
export function createFromConstructor(newTarget, defaultPrototype) {
	const prototype = newTarget.prototype;
	return objectCreate(objectFrom(prototype) === prototype ? prototype : defaultPrototype);
}
export const mathAbs = Math.abs;
export const mathMin = Math.min;
export const mathMax = Math.max;
export const mathTrunc = Math.trunc;
export const mathSign = Math.sign;
export const numberIsInteger = Number.isInteger;
export const numberIsFinite = Number.isFinite;
export const numberIsSafeInteger = Number.isSafeInteger;
// Specification exceptions use the original constructors of this realm.
export const ErrorConstructor = Error;
export const TypeErrorConstructor = TypeError;
export const RangeErrorConstructor = RangeError;
const arrayApply = Reflect.apply;
const every = Array.prototype.every;
const some = Array.prototype.some;
// Specification Lists do not consult mutable Array.prototype methods.
export function arrayEvery(values, predicate) {
	return arrayApply(every, values, [predicate]);
}
export function arraySome(values, predicate) {
	return arrayApply(some, values, [predicate]);
}
const includes = Array.prototype.includes;
const indexOf = Array.prototype.indexOf;
export function arrayIncludes(values, search) {
	return arrayApply(includes, values, [search]);
}
export function arrayIndexOf(values, search) {
	return arrayApply(indexOf, values, [search]);
}
const defineProperty = Object.defineProperty;
// Private Record fields must not invoke inherited setters or descriptor getters.
export function setDataProperty(target, key, value) {
	const descriptor = {
		__proto__: null,
		value,
		writable: true,
		enumerable: true,
		configurable: true
	};
	defineProperty(target, key, descriptor);
}
