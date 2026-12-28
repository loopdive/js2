// Descriptor 5 belongs to the host-side parser. The host resets and finishes it.
function begin() {
  return BYTES;
}
function complete() {}
function transfer(bytes) {
  const vector = WORDS + 16;
  storeNumber(vector, BYTES);
  storeNumber(vector + 4, bytes.length);
  if (calls.fd_write(5, vector, 1, WORDS) !== 0 || loadWord(WORDS) !== bytes.length)
    throw new Error("llhttp input failed");
  storeNumber(vector + 4, BYTES_SIZE);
  if (calls.fd_read(5, vector, 1, WORDS) !== 0) throw new Error("llhttp events failed");
  return loadWord(WORDS);
}
