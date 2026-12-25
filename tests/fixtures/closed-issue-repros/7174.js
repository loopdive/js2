var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const o = { a: 1, b: 2 };
delete o.a;
__log(o.a, 0, 0); // js2 native-first: NaN   (node: undefined)
__log("a" in o, 0, 0); // check

var out = __out;
