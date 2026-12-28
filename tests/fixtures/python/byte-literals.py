def tail(data: bytes = b"\x00\177\200\377"):
    return data[1:]

data = (B"A" b'\0' b"\xff"
        br"\n" Rb"\\")
print(data, len(data), data.hex())
print(data[0], data[-1], data[::-2], data[2:4], data[1:1])
print(b"""line
break""", b"'", b'\t\n\r', b"\"" b"'")
print(b"\u0061\U00000061\N{SPACE}", b"line\
break")
print(tail(), tail(data), bool(b""), bool(data))
print(b"ab" + b"c", b"a" * 2, 3 * b"z", b"q" * -1)
print(b"\x7f" < b"\x80", b"k" == "k", b"ab" == b"a" + b"b")
print(0 in data, 255 in data, b"\xff\\" in data, b"" in data, 96 not in data)
print(bytes(), bytes(2), bytes([0, 255]), bytes(data), list(data))
mapping = {b"k": 1, "k": 2}
print(mapping[b"k"], mapping["k"])
print(ord(b"\xff"), isinstance(b"x", bytes), isinstance(b"x", str))
print(b"\400\777", b"\x7f", b"\x80", b"\a\b\f\v")
