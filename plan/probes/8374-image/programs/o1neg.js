function T(m) {
  this.message = m || "";
}
T.prototype.toString = function () {
  return "T: " + this.message;
};
function same(a, b) {
  if (a === 0 && b === 0) return 1 / a === 1 / b;
  if (a !== a && b !== b) return true;
  return a === b;
}
function eq(a, b, m) {
  if (!same(a, b)) {
    throw new T(m + " got " + String(a) + " want " + String(b));
  }
}
function get(o, k) {
  return o[k];
}
function set(o, k, v) {
  o[k] = v;
  o.z = v;
  return o.z;
}
function add(a, b) {
  return a + b;
}
function push(a, b) {
  a.push(b);
  return a.length;
}
function make(C, x) {
  return new C(x);
}
var o = {
  a: 1,
  b: "x",
  get g() {
    return 7;
  },
};
eq(get(o, "a"), 1, "a");
eq(get(o, "g"), 7, "g");
eq(o.b + 1, "x2", "b");
eq(set(o, "q", 5), 5, "set");
eq(o.q, 5, "q");
eq(add(1, 2), 3, "add");
eq(add("1", 2), "12", "adds");
eq(push([1, 2], 3), 3, "push");
eq(make(T, "hi").message, "hi", "new");
eq(String(make(T, "hi")), "T: hi", "str");
eq(
  add(
    {
      valueOf: function () {
        return 4;
      },
    },
    1,
  ),
  5,
  "valueOf",
);
eq("" + (o.a < 2), "true", "lt");
eq(delete o.a, true, "del");
eq("a" in o, false, "in");
eq(typeof get(o, "g"), "number", "typeof");
var t;
try {
  get(undefined, "x");
  t = "no";
} catch (e) {
  t = e instanceof TypeError;
}
eq(t, true, "throws");
eq("abc".charAt(1) + "abc".length, "b3", "str method");
eq([3, 1, 2].join("-"), "3-1-2", "join");
eq(1 == "1", true, "loose");
eq(add(null, 1), 1, "null");
eq({}.x, undefined, "undef");
