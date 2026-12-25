var out = "";
var n = null;
try {
  n.foo();
  out += "no";
} catch (e) {
  out += e instanceof TypeError;
}
try {
  undefined.x;
  out += "no";
} catch (e) {
  out += e instanceof TypeError;
}
