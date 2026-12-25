var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var x = Object(true).valueOf();
log(x, typeof Boolean.prototype);
