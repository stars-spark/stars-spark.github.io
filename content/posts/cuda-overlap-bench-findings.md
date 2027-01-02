---
title: "Does Async PCIe Transfer Actually Overlap for Free with LLM GPU Compute?"
date: 2027-01-02T14:15:00+08:00
draft: false
tags: ["cuda", "pcie", "kv-cache", "llm-inference", "gpu", "benchmark"]
cover: "/images/cuda-overlap-bench/overlap_matrix.png"
summary: "Clamped steady-state CUDA Compute x PCIe DMA x NVMe io_uring measurements on an RTX 4080 Laptop (GDDR6X, 2 CE, Gen4 x8) and a Tesla V100S 32GB (HBM2, 7 CE, Gen3 x16), auditing five async synchronization traps and layer-wise KV prefetch hideability."
---

In the previous post on [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench), measurements stopped at idle-GPU transfer bandwidth from NVMe into VRAM. Real LLM KV-cache offloading and MoE expert streaming pipelines do not run on idle GPUs: PCIe DMA and Linux storage reads execute concurrently with active prefill GEMMs and memory-bound decode attention kernels. Systems papers and engine designs often assume that placing `cudaMemcpyAsync` on a separate stream hides transfer latency for free, yet Copy Engines and SMs share GPU memory controllers, L2 cache lines, PCIe arbitration queues, and CUDA driver locks.

To measure that contention directly, I built [cuda-overlap-bench](https://github.com/stars-spark/cuda-overlap-bench), a C++20/CUDA microbenchmark and audit suite. It uses **clamped steady-state co-execution**—keeping the background engine at 100% duty cycle across the entire foreground timing window so idle tails cannot inflate apparent overlap—and reports compute retention, transfer retention, Copy-Engine P99 tail latency inflation, and matched-work overlap efficiency:

$$\Omega = \frac{t_c + t_x - t_{\text{joint}}}{\min(t_c, t_x)}$$

Here $\Omega = 1.0$ denotes ideal zero-interference overlap, $\Omega = 0.0$ denotes full serialization, and $\Omega < 0$ exposes destructive contention.

All measurements below compare two GPUs with the **exact same `15.75 GB/s` raw unidirectional PCIe ceiling** (`~13.78 GB/s` TLP payload ceiling) but markedly different internal architectures:
- **NVIDIA GeForce RTX 4080 Laptop GPU**: Ada SM 8.9, 192-bit GDDR6X (`432 GB/s` peak), 48 MiB L2 cache, 2 Copy Engines, active **PCIe Gen4 x8** (hardware max x16), paired with a Samsung SSD 990 PRO NVMe drive.
- **NVIDIA Tesla V100S PCIe 32GB**: Volta SM 7.0, 4096-bit HBM2 (`1,134 GB/s` peak), 6 MiB L2 cache, 7 Copy Engines, full **PCIe Gen3 x16**.

> [!SUMMARY]
> Compute-bound `gemm-fp16` overlaps nearly for free with unidirectional DMA ($\Omega \approx 1.00$), but bandwidth-bound `paged-attn` loses `25.7%` effective throughput under `21.5 GB/s` full-duplex KV traffic while Copy-Engine P99 tail latency inflates `2.77×` (`3.97×` under L2-resident loads). Fine-grained `16 KiB` H2D transfers drop to `60.7%` retention under active decode until coalesced to `≥ 1 MiB` (`96.9%–99.1%`), and five silent CUDA API traps routinely cost more than bus contention itself.

## 1. Compute archetype determines when PCIe contention bites

Running the 4×4 matrix of LLM compute archetypes against four transfer modes at `2 MiB` chunks on the RTX 4080 Laptop immediately separates compute-bound prefill from bandwidth-bound decode.

![4x4 Compute x Transfer overlap matrix and DMA P99 tail inflation on RTX 4080 Laptop](/images/cuda-overlap-bench/overlap_matrix.png)

Compute-bound `gemm-fp16` (cuBLAS Tensor Core prefill projection) overlaps cleanly with unidirectional `h2d-pinned`, `d2h-pinned`, and `3.8–4.0 GB/s` Samsung 990 PRO `io_uring -> H2D` ($\Omega \approx 1.00$).

Memory-bound `paged-attn` (non-contiguous GQA KV-block gather sustaining `419.2 GB/s` solo, 97% of theoretical GDDR6X bandwidth) tells a different story. Under full-duplex `bidir-pinned` (`21.5 GB/s` simultaneous H2D + D2H, modeling steady-state LRU eviction plus reload), `paged-attn` compute throughput falls to `311.5 GB/s` (`74.3%` retention, `-25.7%` decode slowdown), $\Omega$ drops to `0.898`, and Copy-Engine P99 tail latency inflates by `2.77×`. On `l2-thrash` (a 36 MiB working set inside the 48 MiB L2 cache), concurrent full-duplex DMA pushes P99 transfer tail latency to `3.97×` (`2.03×` even on unidirectional H2D).

## 2. Fine-grained TP chunks collapse under active decode attention

Under tensor-parallel sharding and layer-wise offloading, individual KV transfer sizes shrink to `16 KiB–64 KiB`. Sweeping chunk granularity from `16 KiB` to `32 MiB` under active `gemm-fp16` versus `paged-attn` exposes a sharp interaction between Copy-Engine launch overhead and memory-controller pressure.

![H2D bandwidth scaling and retention from 16 KiB to 32 MiB under GEMM vs Paged-Attn](/images/cuda-overlap-bench/chunk_scaling.png)

Under `gemm-fp16`, H2D retention stays above `97.7%` from `64 KiB` upward. Under active `paged-attn`, `16 KiB` H2D collapses to `2.22 GB/s` (`60.7%` retention, `1.79×` P99 inflation) and `64 KiB` drops to `6.71 GB/s` (`77.9%` retention). Coalescing host transfers to at least `1 MiB` recovers `96.9%–99.1%` retention (`~12.0 GB/s`), echoing the storage-side metadata collapse measured in `kv-offload-bench`.

## 3. Auditing five production CUDA async overlap traps

In real serving codebases, silent API pitfalls frequently cause larger slowdowns than hardware bus contention itself. `cuda-overlap-bench --audit-traps` benchmarks five common anti-patterns against clean baselines on the same GPU.

![Audit of 5 CUDA async overlap failure modes on RTX 4080](/images/cuda-overlap-bench/async_traps.png)

| Trap Scenario | Clean Baseline | Trap Anti-Pattern | Clean $\Omega$ | Trap $\Omega$ | Penalty |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `16 KiB` TP-sliced H2D | `12.05 GB/s` | `1.12 GB/s` | `0.948` | `0.974` | `10.77×` |
| Legacy Stream `0` barrier | `30.30 ms` | `54.11 ms` | `0.948` | `0.105` | `1.79×` |
| Pageable host buffer fallback | `11.99 GB/s` | `9.80 GB/s` | `0.986` | `0.917` | `1.22×` |
| Mid-flight `cudaMalloc`/`cudaFree` | `18.06 ms` | `18.60 ms` | `0.703` | `0.637` | `1.03×` |
| Stream priority under bidir DMA | `0.84 ms` | `0.74 ms` | `0.915` | `0.904` | `0.88×` |

The quietest bug in production engines is the legacy default stream (`stream 0`) barrier: if a compute stream is created without `cudaStreamNonBlocking` and any transfer or helper kernel touches stream `0`, CUDA inserts implicit global barriers that collapse RTX 4080 overlap efficiency from `0.948` down to `0.105` (`1.79×` wall-time slowdown).

## 4. Consumer GDDR6X (2 CE) vs datacenter HBM2 (7 CE)

Running the exact same suite on a Tesla V100S 32GB (SM 7.0, 7 Copy Engines, 4096-bit HBM2, PCIe Gen3 x16) reveals two non-obvious architectural shifts despite sharing the identical `15.75 GB/s` raw PCIe link ceiling.

![Cross-architecture comparison: RTX 4080 Laptop vs Tesla V100S 32GB](/images/cuda-overlap-bench/gpu_arch_comparison.png)

| Metric | RTX 4080 Laptop (GDDR6X, 2 CE, Gen4 x8) | Tesla V100S 32GB (HBM2, 7 CE, Gen3 x16) |
| :--- | :---: | :---: |
| Solo `paged-attn` VRAM BW | `419.2 GB/s` | `1,051.2 GB/s` |
| Compute retention under `bidir-pinned` | `74.3%` | `91.9%` |
| Bidir DMA P99 inflation (`paged-attn` / `l2-thrash`) | `2.77×` / `3.97×` | `1.11×` / `1.01×` |
| Legacy Stream `0` barrier ($\Omega$ Clean → Trap) | `0.948 → 0.105` (`1.79×`) | `0.995 → -0.054` (`1.41×`) |
| Mid-flight `cudaMalloc`/`cudaFree` ($\Omega$ Clean → Trap) | `0.703 → 0.637` (`1.03×`) | `0.993 → 0.383` (`1.51×`) |
| `16 KiB` TP-sliced H2D penalty | `10.77×` (`1.12 GB/s`) | `4.62×` (`2.74 GB/s`) |
| Decode 8K prefetch verdict (`llama3-70b`) | `FULLY_HIDDEN` (`1.64×`) | `LOOKAHEAD_NEEDED` (`0.71×`) |
| Decode 8K prefetch verdict (`deepseek-v3-mla`) | `FULLY_HIDDEN` (`3.96×`) | `FULLY_HIDDEN` (`1.72×`) |

First, 7 dedicated Copy Engines and 4096-bit HBM2 strongly isolate full-duplex DMA contention: V100S holds `91.9%` decode bandwidth with `1.01×–1.11×` P99 tail inflation. However, because V100S executes each `paged-attn` step `2.5×` faster (`0.28 ms` vs `0.70 ms`), host-side `cudaMalloc`/`cudaFree` synchronization bubbles hurt the faster datacenter GPU far more severely (`1.51×` slowdown, $\Omega$ dropping from `0.993` to `0.383`). Fine-grained `16 KiB` transfers still incur a `4.62×` penalty even with 7 Copy Engines.

Second, **faster HBM2 GPUs make layer-wise decode prefetching harder to hide over PCIe**.

## 5. Layer-wise KV prefetch hideability across GQA, MLA, and MoE

Feeding live measured GPU and PCIe throughput into `cuda-overlap-bench --prefetch-plan` at `Seq = 8192, TP = 1` highlights the divide between prefill and decode.

![Layer-wise KV prefetch hideability frontier across seven LLM architectures on RTX 4080](/images/cuda-overlap-bench/prefetch_frontier.png)

During prefill, all seven tested models have generous compute slack (`21.9×–275.1×` on RTX 4080, `13.0×–164.1×` on V100S) and easily hide 1-layer KV transfers. During decode, compute time shrinks to sub-millisecond to few-millisecond windows:
- On RTX 4080, `llama3-70b` (`1.64×`) and `qwen2.5-72b` (`1.68×`) remain `FULLY_HIDDEN`, while contention pushes `qwen3-32b` just below parity (`0.96×`, 2-layer lookahead) and `qwen3-30b-a3b` (3.3B active MoE) becomes `PCIE_BOUND` (`0.28×`, 4-layer lookahead).
- On V100S, `2.5×` faster HBM2 decode cuts per-layer compute time while PCIe stays fixed around `~13 GB/s`: `llama3-70b` (`0.71×`) and `qwen2.5-72b` (`0.73×`) flip from `FULLY_HIDDEN` to `LOOKAHEAD_NEEDED`, and `llama3-8b` / `qwen3-8b` become `PCIE_BOUND` (5–6 layers lookahead). Only `deepseek-v3-mla` (`9 MiB/layer` compressed latent KV) remains `FULLY_HIDDEN` in 1-layer decode lookahead across both GPUs (`3.96×` on RTX 4080, `1.72×` on V100S).

## Reproducing on your own hardware

All source code, raw RTX 4080 and V100S JSON results, and plotting scripts live in [cuda-overlap-bench](https://github.com/stars-spark/cuda-overlap-bench). You can also feed measured NVMe bandwidth from [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench) via `--kvob-json` directly into `--prefetch-plan`:

```bash
./build/cuda-overlap-bench --probe
./build/cuda-overlap-bench --matrix --chunk-kb 2048 --include-nvme 1 --dir /path/to/nvme_tmp
./build/cuda-overlap-bench --audit-traps
./build/cuda-overlap-bench --prefetch-plan --auto-measure --model all --seq-len 8192 --phase decode
```
