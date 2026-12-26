var out = "";
var o = { toString: String.prototype.valueOf };
try {
  o.toString();
  out += "n";
} catch (e) {
  out += e instanceof TypeError;
}
var n = { f: Boolean.prototype.toString };
try {
  n.f();
  out += "n";
} catch (e) {
  out += e instanceof TypeError;
}
String.prototype.zz = Number.prototype.toString;
try {
  "a".zz();
  out += "n";
} catch (e) {
  out += e instanceof TypeError;
}
Boolean.prototype.bs = Boolean.prototype.toString;
out += true.bs();
