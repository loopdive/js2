import codecs
import encodings

print(codecs.BOM_UTF8.hex(), encodings.normalize_encoding(b"  UTF-8  "))
entry = codecs.lookup("Windows-1252")
print(entry.name, entry is codecs.lookup("windows 1252"))
print(isinstance(entry, tuple), len(entry), entry[0] is entry.encode, tuple(entry)[1] is entry.decode)
print(entry.encode("A€Ÿé"), entry.decode(b"\x80\x81\xff", "replace"))
print(codecs.getencoder("latin-1")("ë"), codecs.getdecoder("ascii")(b"hi\xff", "ignore"))
print("😀€".encode().hex(), b"\xe2\x82\xac".decode(), "æ".encode(encoding="ascii", errors="replace"))
print(str(b"\xe9", "latin1"), bytes("é", "utf-8"), b"x\x80".decode("windows-1252"))
print([ord(c) for c in codecs.iterdecode([b"A\xf0", b"\x9f\x98", b"\x80"], "utf8")])
print(list(codecs.iterencode(["α", "ß"], "utf-8-sig")))
decoder = codecs.getincrementaldecoder("UTF-8-sig")()
for data in [b"\xef", b"\xbb", b"\xbf\xe2", b"\x82\xac"]:
    print(decoder.decode(data), decoder.getstate())
print(decoder.decode(b"", True))
for data in [b"\xc0\x80", b"\xed\xa0\x80", b"\xf4\x90\x80\x80", b"x\xe2\x82", b"\xe2\x82B"]:
    print(codecs.utf_8_decode(data, "replace"), codecs.utf_8_decode(data, "ignore", True))
    try:
        data.decode()
    except UnicodeDecodeError as error:
        print(error.start, error.end, error.reason, error.object, str(error))
try:
    "X€øZ".encode("ascii")
except UnicodeError as error:
    print(error.encoding, error.start, error.end, error.reason, str(error))
print(codecs.lookup_error("strict") is codecs.strict_errors)
print(codecs.make_encoding_map({1:99,2:99,3:87}))


def search(name):
    if name == "my_latin":
        return codecs.lookup("latin-1")


codecs.register(search)
print(codecs.encode("é", "My-latin"), codecs.decode(b"\xf8", encoding="my latin"))

for cls, value in [(UnicodeDecodeError, 'x'), (UnicodeEncodeError, b'x')]:
    try:
        cls('ascii', value, 0, 1, 'wrong input')
    except TypeError as error:
        print(error)
