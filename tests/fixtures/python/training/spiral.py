import torch
import torch.nn as nn
from torch.nn import functional as F

torch.manual_seed(1)
D = torch.accelerator.current_accelerator() if torch.accelerator.is_available() else torch.device("cpu")
n = 100
classes = 3
t = torch.linspace(0.0, 1.0, n)
parts = []
for k in range(classes):
    angle = t * 4.0 + 2.1 * k + torch.randn(n) * 0.2
    parts.append(torch.stack([t * torch.sin(angle), t * torch.cos(angle)], dim=1))
points = torch.cat(parts)
labels = torch.cat([torch.arange(n) * 0 + k for k in range(classes)])

points, labels = points.to(D), labels.to(D)
model = nn.Sequential(nn.Linear(2, 32), nn.Tanh(), nn.Linear(32, 32), nn.ReLU(), nn.Linear(32, classes)).to(D)
optimizer = torch.optim.AdamW(model.parameters(), lr=0.01)
for step in range(300):
    loss = F.cross_entropy(model(points), labels)
    optimizer.zero_grad()
    loss.backward()
    optimizer.step()
    if step % 50 == 0:
        print(step, loss.item())
right = (model(points).argmax(1) == labels).float().mean().item()
print(right)
sgd = torch.optim.SGD(model.parameters(), lr=0.01, momentum=0.9, weight_decay=0.001)
for step in range(20):
    batch = torch.randint(0, 300, (32,), device=D)
    sgd.zero_grad()
    loss = F.cross_entropy(model(points[batch]), labels[batch])
    loss.backward()
    sgd.step()
    if step == 19:
        print(loss.item())
