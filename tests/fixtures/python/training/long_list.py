import torch

torch.manual_seed(7)
print(torch.nn.init.uniform_(torch.empty(300)).tolist())
