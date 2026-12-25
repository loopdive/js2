var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var x = [1, , 3];
var n = 0;
x.forEach(() => n++);
var b = [];
b[5] = 9;
log(n, b.join("-"), 1 in x, b.length);
