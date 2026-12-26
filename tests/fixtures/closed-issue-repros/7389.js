var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var out = "";
var c = 1;
out += c ? "a" : 1;
c = 0;
out += c ? "a" : 1;
log(out);
