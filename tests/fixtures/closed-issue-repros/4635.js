var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var TA = Int8Array;
var s = new TA([5]);
log(s.length, s[0]);
