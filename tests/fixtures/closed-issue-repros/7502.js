var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var [a = 1, b = 2] = [undefined, null];
var [c = 3] = [];
var [d = 4] = [, 5];
var [e = "x"] = ["y"];
function f([p = 7, q = 8]) {
  return p + "," + q;
}
log(a, b, c, d, e, f([undefined, 0]), f([]));
