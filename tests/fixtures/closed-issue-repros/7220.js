var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class A {
  a = 1;
}
const o = new A();
Object.defineProperties(o, { a: { value: 5 } });
__log(o.a, JSON.stringify(o)); // node: 5 {"a":5} — we: 1 {"a":5}

var out = __out;
