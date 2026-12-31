import torch

line = torch.linspace(-1.0, 1.0, 4)
print(line.repeat(2).tolist(), line.repeat(2, 1).shape)
print(line.repeat_interleave(2).tolist())
print(line.view(2, 1, 2).expand(2, 3, 2).tolist())
print(torch.full((2, 2), 7).dtype, torch.full((3,), 0.5).tolist())
many = torch.stack([line.repeat(300), line.repeat_interleave(300)], dim=1).flatten().tolist()
print(len(many), many[1], many[2399])
