import math


def turned(x: float, y: float, angle: float) -> list[float]:
    return [x * math.cos(angle) - y * math.sin(angle), x * math.sin(angle) + y * math.cos(angle)]


print(math.pi, math.tau, math.e, math.inf, -math.inf, math.nan)
print(math.sin(0), math.cos(0), math.tan(0), math.atan(0), math.atan2(0, -1))
print(math.sin(-0.0), math.atan2(-0.0, -1.0), math.atan(math.inf), math.atan2(math.inf, -math.inf))
print(math.sin(math.nan), math.atan2(1, math.nan), math.sin(True) == math.sin(1.0))
for step in range(5):
    angle = step * math.tau / 5
    point = turned(1.0, 0.0, angle)
    print(int(point[0] * 1e9), int(point[1] * 1e9), int(math.tan(angle) * 1e9), int(math.atan2(point[1], point[0]) * 1e9))
