// The compiler binds these calls directly to the linked C function.
function __js2b_reactor(op, address, length) {
  throw new Error("Missing linked C reactor");
}
function begin() {
  return __js2b_reactor(0, 0, 0);
}
function transfer(bytes) {
  const size = __js2b_reactor(1, BYTES, bytes.length);
  if (size < 0) throw new Error("llhttp error " + -size);
  return size;
}
function complete() {
  if (__js2b_reactor(2, 0, 0) !== 0) throw new ParseFailure("INVALID_EOF_STATE", "Invalid EOF state", 0);
}
