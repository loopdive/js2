import torch
n = int(torch.zeros(1).item()) + 1
for k in range(n):
    for v in (0.5, 1.5, 2.5, 0.125, 0.375, 2.675, 1.005, 1e-9, 0.0, -0.0, -0.04, 123456.789, 0.1+0.2, 99.995, 1e12):
        x = v * n
        print(f"{x:.0f} {x:.1f} {x:.2f} {x:8.3f}|")
    print(f"{n*7:4d} {n:.1f} {n*5:3}")
    x = float("inf") * n
    print(f"{x:.2f} {-x:6.1f} {x - x:.3f}")
