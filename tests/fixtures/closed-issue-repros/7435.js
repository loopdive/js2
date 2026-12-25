var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var b = new ArrayBuffer(8);
var u = new Uint8Array(3);
log(b?.byteLength, u?.byteLength, u?.length);
