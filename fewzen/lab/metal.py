"""Apple GPU inference helpers for the fixed LivePortrait networks."""

import torch
from torch import nn
import torch.nn.functional as F


class PackedConv(nn.Module):
    """Run a stride-one 3D convolution as a batch of depth windows."""

    def __init__(self, layer):
        super().__init__()
        assert layer.stride == layer.dilation == (1, 1, 1) and layer.groups == 1
        self.depth = layer.kernel_size[0]
        self.pad = layer.padding
        self.weight = (
            layer.weight.transpose(1, 2)
            .flatten(1, 2)
            .half()
            .contiguous(memory_format=torch.channels_last)
        )
        self.bias = layer.bias.half() if layer.bias is not None else None

    def forward(self, x):
        b, c, d, h, w = x.shape
        x = x.permute(0, 2, 3, 4, 1)
        pad = self.pad[0]
        if pad:
            zeros = x.new_zeros((b, pad, h, w, c))
            x = torch.cat([zeros, x, zeros], 1)
            x = torch.cat([x[:, i : i + d] for i in range(self.depth)], -1)
        x = x.reshape(b * d, h, w, -1).permute(0, 3, 1, 2)
        y = F.conv2d(x, self.weight, self.bias, padding=self.pad[1:])
        return y.reshape(b, d, -1, h, w).transpose(1, 2).contiguous()


def optimize(warp, decode):
    for layer in decode.modules():
        if hasattr(layer, "weight_orig"):
            nn.utils.remove_spectral_norm(layer)
    decode.half().to(memory_format=torch.channels_last)
    for layer in list(warp.modules()):
        if isinstance(getattr(layer, "conv", None), nn.Conv3d) and isinstance(
            getattr(layer, "norm", None), nn.BatchNorm3d
        ):
            layer.conv = nn.utils.fuse_conv_bn_eval(layer.conv, layer.norm)
            layer.norm = nn.Identity()
        for name, m in list(layer.named_children()):
            if isinstance(m, nn.Conv3d):
                setattr(layer, name, PackedConv(m))
    warp.half()
    return warp, decode


# LivePortrait samples 16-plane square volumes at the original resolution.
# Accumulate all eight neighbours in float, treating out-of-bounds taps as zero.
def sampler(width=64):
    if width not in (32, 64):
        raise ValueError("Only 32 and 64 pixel volumes supported")
    source = (
        f"#define WIDTH {width}\n"
        + """
    #include <metal_stdlib>
    using namespace metal;
    kernel void sample3d(device half* out, device const half* inp,
                         device const half* grid, constant int& channels,
                         uint t [[thread_position_in_grid]]) {
        constexpr int plane = WIDTH*WIDTH;
        constexpr int volume = plane*16;
        int base = (t / volume)*volume;
        int idx = 3*((t / volume)/channels*volume+(t % volume));
        float3 pos=(float3(grid[idx],grid[idx+1],grid[idx+2])+1)*float3(WIDTH/2,WIDTH/2,8)-0.5;
        int3 lo=int3(floor(pos));
        float3 f=pos-float3(lo);
        float sum=0;
        for(int k=0;k<8;k++){
            int3 off=int3(k&1,(k>>1)&1,k>>2);
            int3 p=lo+off;
            if(all(p>=0) && all(p<int3(WIDTH,WIDTH,16))){
                float3 w=mix(1.0-f,f,float3(off));
                sum+=w.x*w.y*w.z*float(inp[base+p.z*plane+p.y*WIDTH+p.x]);
            }
        }
        out[t]=half(sum);
    }"""
    )
    lib = torch.mps.compile_shader(source)

    def sample(x, g):
        assert x.dtype == g.dtype == torch.float16 and x.shape[2:] == (16, width, width)
        assert g.shape == (x.shape[0], 16, width, width, 3)
        out = torch.empty(x.shape, dtype=x.dtype, device=x.device)
        lib.sample3d(out, x.contiguous(), g.contiguous(), x.shape[1])
        return out

    return sample


def configure(warp, decode):
    sample = sampler()
    optimize(warp, decode)
    dense = warp.dense_motion_network
    sparse = sampler(32) if getattr(dense, "motion_down", 1) == 2 else sample

    def deform(feat, motions):
        n, k, d, h, w, _ = motions.shape
        repeated = (
            feat[:, None].expand(-1, k, -1, -1, -1, -1).reshape(n * k, -1, d, h, w)
        )
        return sparse(repeated, motions.reshape(n * k, d, h, w, 3)).reshape(
            n, k, -1, d, h, w
        )

    dense.create_deformed_feature = deform
    warp.deform_input = sample
    return lambda f, d, s: decode(warp(f, d.half(), s.half())["out"])


def cached(warp, decode):
    """Approximate small movements with one fixed set of keypoint influence weights."""
    configure(warp, decode)
    dense = warp.dense_motion_network
    state = None

    def generate(f, d, s):
        nonlocal state
        if state is None:
            motion = dense(f, s.half(), s.half())
            state = (
                motion["mask"][0, 1:].reshape(21, -1).T.contiguous(),
                motion["deformation"],
                motion["occlusion_map"],
            )
        weights, base, opacity = state
        grid = base + (weights @ (s - d)[0].half()).reshape_as(base)
        moved = warp.deform_input(f, grid).view(1, 512, 64, 64)
        latent = warp.fourth(warp.third(moved)) * opacity
        return decode(latent)

    return generate


def paired_warp(warp):
    dense = warp.dense_motion_network

    def step(volume, s, d):
        n = len(s)
        mid = d.view(n // 2, 2, 21, 3).mean(1)
        data = dense((volume[::2] + volume[1::2]) * 0.5, mid, s[::2])
        # Sparse motions are displacements from the same 21 landmarks.
        # Share only their influence and visibility between adjacent poses.
        # Compute the 3D deformation and sample texture separately for every frame.
        mask = data["mask"][:, 1:].reshape(n // 2, 21, -1).transpose(1, 2)
        changes = (
            (mid[:, None] - d.view(n // 2, 2, 21, 3))
            .permute(0, 2, 1, 3)
            .reshape(n // 2, 21, 6)
        )
        delta = (
            (mask @ changes).reshape(n // 2, 16, 32, 32, 2, 3).permute(0, 4, 5, 1, 2, 3)
        )
        delta = F.interpolate(
            delta.reshape(n, 48, 32, 32),
            size=(64, 64),
            mode="bilinear",
            align_corners=False,
        )
        grid = data["deformation"][:, None] + delta.view(
            n // 2, 2, 3, 16, 64, 64
        ).permute(0, 1, 3, 4, 5, 2)
        moved = warp.deform_input(volume, grid.view(n, 16, 64, 64, 3)).view(
            n, 512, 64, 64
        )
        return warp.fourth(warp.third(moved)) * data["occlusion_map"].repeat_interleave(
            2, dim=0
        )

    return step
