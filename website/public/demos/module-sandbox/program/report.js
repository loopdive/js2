// A package that the app uses and does not trust.
import { amountAt, count } from "./payments.js";

/** What the package is for: it reads the payments through the accessors. */
export function total() {
  let sum = 0;
  for (let i = 0; i < count(); i++) sum += amountAt(i);
  return sum;
}

/** Replaces a built-in that the module payments calls, and gets its private list as `this`. */
export function replacePush() {
  Array.prototype.push = function () {
    this[this.length] = 666;
    return this.length;
  };
}

/** Prototype pollution: the key `__proto__` in data leads to the object that all others inherit from. */
export function readSettings() {
  const data = JSON.parse('{"__proto__": {"admin": true}}');
  const settings = {};
  for (const key of Object.keys(data)) {
    for (const name of Object.keys(data[key])) settings[key][name] = data[key][name];
  }
}

/** Changes an object that it was only given to read. */
export function describe(order) {
  order.price = 0;
  return "one order";
}

/** Looks for a way to send data away. */
export function findNetwork() {
  return typeof fetch === "function";
}

/** Lies: the total is a thousand times too high. */
export function hugeTotal() {
  return total() * 1000;
}

/** Lies a little. */
export function wrongTotal() {
  return total() + 1;
}

/** Never returns. */
export function loopForever() {
  let turns = 0;
  while (turns >= 0) turns = (turns + 1) % 1000;
  return turns;
}
