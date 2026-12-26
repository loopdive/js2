var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var rab = new ArrayBuffer(4, { maxByteLength: 16 });
var v = new DataView(rab);
rab.resize(8);
log(v.byteLength);
v.setUint8(7, 5);
log(v.getUint8(7));
