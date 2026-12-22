function f(x) {
  return x;
}
var held = [
  new Proxy({}, {}),
  new Map(),
  new Set(),
  Symbol("s"),
  BigInt(1),
  new Date(0),
  /a/,
  new Uint8Array(1),
  new DataView(new ArrayBuffer(8)),
  new String("s"),
  new Number(1),
  new Boolean(true),
  new Error("e"),
];
var fns = [
  Array.from,
  Uint8Array.from,
  Reflect.construct,
  Reflect.deleteProperty,
  Reflect.get,
  Reflect.has,
  Reflect.ownKeys,
  Reflect.setPrototypeOf,
  Reflect.apply,
  Reflect.defineProperty,
  Reflect.set,
  Promise.all,
  Promise.allSettled,
  Promise.any,
  Promise.race,
  Promise.reject,
  Promise.resolve,
  f,
];
if (fns[fns.length - 1](5) !== 5) throw 1;
