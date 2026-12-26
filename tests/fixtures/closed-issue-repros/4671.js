function leak() {
  try {
    throw 1;
  } catch (scoped) {}
  try {
    return String(scoped);
  } catch (e) {
    return e.name;
  }
}
var x = 0;
function hoisted() {
  function inner() {
    return typeof x;
  }
  var first = typeof x + inner();
  return first;
  var x = 1;
}
var o = Object.preventExtensions({});
var refused = "set";
try {
  o.__proto__ = { p: 1 };
} catch (e) {
  refused = e.name;
}
var out = [leak(), hoisted(), refused, o.p].join("|");
