"""The methods of str, and the module textwrap."""
import textwrap
from textwrap import dedent, fill


def report(text: str) -> None:
    print(text.split(), text.split(",", 1), text.rsplit(None, 1), text.splitlines(True))
    print(repr(text.strip()), repr(text.lstrip(" a")), repr(text.expandtabs(4)), text.partition(","))
    print(text.upper(), text.title(), text.capitalize(), text.swapcase(), sep="|")
    print(text.isalpha(), text.isspace(), text.islower(), text.istitle(), text.isprintable(), text.isascii())


for each in ["a, b,c", " Hello\tWorld\r\nagain ", "", "straße ÄÖ Σας", "'tis 2²½ ªb"]:
    report(each)

print("a-b-c".replace("-", "+", 1), "abc".replace("", "."), "aaa".count("aa"), "abc".count(""))
print("banana".find("an", 2), "banana".rfind("an", 0, 4), "banana".find("x"), "abc".find("", 4))
print("a.py".endswith((".ts", ".py")), "abc".startswith("b", 1), "abc".startswith("", 4))
print("x".center(4, "*"), "xy".center(5, "*"), "-7".zfill(4), "7".rjust(3) + "|" + "7".ljust(3) + "|")
print(", ".join(str(n) for n in range(3)), "-".join("abc"), "".join([]))
print("a.b".removeprefix("a."), "a.b".removesuffix("c"), "1.5".isdecimal(), "²".isdigit(), "½".isnumeric())
print(sorted(["b", "C", "a"], key=str.lower), list(map(str.strip, " a, b ".split(","))))
for attempt in ["index", "separator"]:
    try:
        print("a".index("b") if attempt == "index" else "a".split(""))
    except ValueError as error:
        print(error)

STORY = """The well-known fox -- quick, brown and long-legged -- jumps
over a "lazy" dog.  It does so again and again. Unbelievable!"""
print(fill(STORY, 24, initial_indent="* ", subsequent_indent="  "))
print(textwrap.wrap(STORY, 12, break_on_hyphens=False, max_lines=3))
print(textwrap.wrap("a.  b? c", 9, fix_sentence_endings=True), textwrap.wrap("abcdefgh ij", 3, break_long_words=False))
print(textwrap.shorten(STORY, 40), textwrap.shorten(STORY, 20, placeholder="…"))
print(textwrap.indent(dedent("""
    first
      second

    third"""), "> "))
