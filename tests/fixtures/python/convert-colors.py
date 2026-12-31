import colorsys, math
from colorsys import hls_to_rgb

def red(h: float, l: float, s: float) -> float:
    return hls_to_rgb(h, l, s)[0]


def convert(r: float, g: float, b: float) -> None:
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    print(h, l, s)
    print(hls_to_rgb(h, l, s))
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    print(h, s, v)
    print(colorsys.hsv_to_rgb(h, s, v))
    y, i, q = colorsys.rgb_to_yiq(r, g, b)
    print(y, i, q)
    print(colorsys.yiq_to_rgb(y, i, q))


convert(0.5, 0.5, 0.5)
convert(1.0, math.sqrt(0.25), 0.0)
convert(0.125, 0.75, 0.25)
convert(0.625, 0.5, 1.0)
