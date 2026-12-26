var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function* gen() {
  const x = yield 1; // x should be whatever .next(value) passes
  __log(x, 0, 0); // currently: undefined (argument dropped)
}
const g = gen();
g.next(); // { value: 1, done: false }
g.next("hello"); // x should be "hello", { value: undefined, done: true }

var out = __out;
