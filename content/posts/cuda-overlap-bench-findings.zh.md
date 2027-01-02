---
title: "GPU 计算与 PCIe 异步传输真的能免费重叠吗"
date: 2027-01-02T14:15:00+08:00
draft: false
tags: ["cuda", "pcie", "kv-cache", "llm-inference", "gpu", "benchmark"]
cover: "/images/cuda-overlap-bench/overlap_matrix.png"
summary: "使用 cuda-overlap-bench 在消费级 RTX 4080 Laptop 与数据中心 Tesla V100S 32GB 上实测 LLM 推理算子与 PCIe DMA、NVMe io_uring 的并发干扰，量化五类 CUDA 异步同步陷阱以及跨架构逐层预取掩盖边界。"
---

前一篇记录了 [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench) 在 NVMe 落盘与锁页进显存路径上的实测结果。那组测试止步于 GPU 空闲时的纯传输带宽。而在真实的大模型 KV 缓存卸载与 MoE 专家流式加载引擎里，PCIe DMA 和磁盘预取必须和正在运行的 Prefill GEMM 或 Decode Attention 并发执行。许多系统设计默认 `cudaMemcpyAsync` 放进独立流之后就能免费藏在计算背后，但拷贝引擎与计算核心在显存控制器、共享 L2 缓存、PCIe 链路仲裁以及 CUDA 驱动锁上存在直接争用。

为了把这层干扰量清楚，我写了 C++20 与 CUDA 微基准工具 [cuda-overlap-bench](https://github.com/stars-spark/cuda-overlap-bench)。它用双向稳态钳位法在后台持续打满另一侧硬件，避免尾部空跑把重叠率抬高，同时给出计算保持率、传输保持率、DMA P99 尾延迟膨胀倍数以及等工作量重叠效率 $\Omega$。当孤立计算耗时为 $t_c$、孤立传输耗时为 $t_x$、并发联合墙钟时间为 $t_{\text{joint}}$ 时，重叠效率定义为

$$\Omega = \frac{t_c + t_x - t_{\text{joint}}}{\min(t_c, t_x)}$$

数值等于 `1.0` 代表零干扰理想重叠，降到 `0.0` 代表完全串行，小于零则说明争用已经让并发慢于顺次执行。

本文对照两套物理 PCIe 理论上限一致的硬件平台，单向原始带宽均为 `15.75 GB/s`、TLP 有效负载上限均约 `13.78 GB/s`。一台是消费级 NVIDIA GeForce RTX 4080 Laptop GPU，采用 Ada SM 8.9 架构、192-bit GDDR6X 显存、48 MiB L2 缓存、2 个独立 Copy Engine，主板物理协商在 PCIe Gen4 x8，搭配单块 Samsung SSD 990 PRO NVMe。另一台是数据中心 NVIDIA Tesla V100S PCIe 32GB，采用 Volta SM 7.0 架构、4096-bit HBM2 显存、6 MiB L2 缓存、7 个独立 Copy Engine，跑满 PCIe Gen3 x16。

> [!SUMMARY]
> `gemm-fp16` 与单向 PCIe DMA 可近零干扰重叠（$\Omega \approx 1.00$），但显存带宽受限的 `paged-attn` 在全双工 `21.5 GB/s` KV 收发下有效带宽下降 `25.7%`、DMA P99 尾延迟膨胀 `2.77×`（L2 驻留负载达 `3.97×`）；`16 KiB` 细碎切片并发 H2D 保持率跌至 `60.7%`，合并至 `≥ 1 MiB` 才恢复 `96.9%–99.1%`。五类常见异步陷阱（可分页内存、默认流、热路径 `cudaMalloc` 等）造成的退化往往超过总线硬件争用本身。

## 计算类型决定干扰是否显形

在 RTX 4080 Laptop 上以 `2 MiB` 块大小跑完四类 LLM 典型计算负载与四种并发传输模式的 4×4 矩阵，可以看到不同算子对 DMA 的反应差异很大。

![RTX 4080 Laptop 四类计算负载与四种并发传输的重叠效率及 DMA P99 尾延迟膨胀](/images/cuda-overlap-bench/overlap_matrix.png)

计算密集型的 `gemm-fp16` 对应 Prefill 阶段稠密投影，它与单向 `h2d-pinned`、`d2h-pinned` 以及 `3.8` 至 `4.0 GB/s` 的三星 990 PRO `nvme-h2d` 并发时，重叠效率均在 `1.0` 附近，基本没有显性争用。

换到显存带宽密集型的 `paged-attn` 之后情况变了。这个内核在非连续物理块表上模拟 GQA 解码访存，孤立实测达到 `419.2 GB/s`，接近该卡 `432 GB/s` 的理论峰值。一旦后台开启全双工 `bidir-pinned` 以 `21.5 GB/s` 同时收发 KV 块，模拟稳态缓存满载时一边驱逐一边回填的工况，`paged-attn` 的有效计算带宽掉到 `311.5 GB/s`，保持率降至 `74.3%`，相当于解码注意力直接变慢 `25.7%`，此时 $\Omega$ 跌至 `0.898`，DMA P99 尾延迟膨胀到孤立运行时的 `2.77` 倍。

把工作集精确锚定在 `36 MiB` 以驻留 `48 MiB` L2 缓存的 `l2-thrash` 更能暴露缓存与调度队列压力。它在全双工 `bidir-pinned` 并发下把 Copy Engine 的 P99 尾延迟顶到了孤立时的 `3.97` 倍，单向 `h2d-pinned` 下也有 `2.03` 倍膨胀。这意味着逐层 KV 预取在设计尾延迟预算时，不能直接拿空闲 PCIe 延迟当上限。

## 细粒度切片在解码访存下的带宽坍塌

在上一篇 NVMe 评测里，张量并行和逐层卸载会把单个 KV 块压到 `16 KiB` 至 `64 KiB`。把同样一段从 `16 KiB` 到 `32 MiB` 的块大小扫描搬到 PCIe H2D 路径上，分别叠加 `gemm-fp16` 和 `paged-attn` 两种并发背景，能看出另一重瓶颈。

![不同传输块大小下 GEMM 与 Paged-Attn 并发时的 H2D 带宽与保持率变化](/images/cuda-overlap-bench/chunk_scaling.png)

在 `gemm-fp16` 背后，从 `64 KiB` 起 H2D 保持率就能稳在 `97.7%` 以上。但在 `paged-attn` 活跃访存时，显存控制器与 Copy Engine 队列同时吃紧，`16 KiB` 的并发 H2D 速率跌至 `2.22 GB/s`，仅剩孤立态的 `60.7%`，P99 延迟拉长到 `1.79` 倍；`64 KiB` 下也只有 `6.71 GB/s`，保持率 `77.9%`。把小块合并到 `1 MiB` 及以上后，保持率才回到 `96.9%` 至 `99.1%`，持续速率接近 `12.0 GB/s`。

这和存储侧得到的结论指向同一个工程动作。无论瓶颈在 ext4 元数据还是在 CUDA Copy Engine 发射开销，面向 TP 切分或逐层卸载的推理引擎都应当在主机端把细碎块聚合到至少 `1 MiB` 再下发异步传输。

## 五类生产级 CUDA 异步重叠陷阱实测

现实框架里把异步重叠打坏的，往往是几处不起眼的 API 用法。`cuda-overlap-bench --audit-traps` 自动把五种常见反模式与干净基线逐一对照。

![RTX 4080 上五类 CUDA 异步重叠陷阱的衰减倍数与重叠效率对比](/images/cuda-overlap-bench/async_traps.png)

| 陷阱场景 | 干净基线 | 反模式实测 | 基线 $\Omega$ | 陷阱 $\Omega$ | 衰减倍数 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `16 KiB` TP 细粒度切片 | `12.05 GB/s` | `1.12 GB/s` | `0.948` | `0.974` | `10.77×` |
| Legacy Stream `0` 全局屏障 | `30.30 ms` | `54.11 ms` | `0.948` | `0.105` | `1.79×` |
| Pageable 未锁页主机缓冲 | `11.99 GB/s` | `9.80 GB/s` | `0.986` | `0.917` | `1.22×` |
| 推理中途 `cudaMalloc`/`cudaFree` | `18.06 ms` | `18.60 ms` | `0.703` | `0.637` | `1.03×` |
| 双向 DMA 下计算流优先级 | `0.84 ms` | `0.74 ms` | `0.915` | `0.904` | `0.88×` |

其中最容易在无意间踩中的是默认流 `0` 屏障。只要计算流创建时忘了加 `cudaStreamNonBlocking` 标志，哪怕传输流里只有一次操作误落到默认流 `0`，驱动就会在每次下发时插入隐式全局同步，把 RTX 4080 的 $\Omega$ 从 `0.948` 直接打到 `0.105`，联合耗时增加 `1.79` 倍。而在更快的卡上，推理中途反复调用同步 `cudaMalloc` 与 `cudaFree` 的代价会进一步放大。

## 消费级 GDDR6X 与数据中心 HBM2 的跨架构对照

同样的测试套件搬到数据中心 Tesla V100S PCIe 32GB 上跑完一轮，对照结果很有意思。两张卡的 PCIe 物理上限同为 `15.75 GB/s`，但片内微架构差异显著。

![RTX 4080 Laptop 与 Tesla V100S 32GB 跨架构并发干扰、陷阱及解码预取对比](/images/cuda-overlap-bench/gpu_arch_comparison.png)

| 对比维度 | RTX 4080 Laptop（GDDR6X, 2 CE, Gen4 x8） | Tesla V100S 32GB（HBM2, 7 CE, Gen3 x16） |
| :--- | :---: | :---: |
| `paged-attn` 孤立实测显存带宽 | `419.2 GB/s` | `1,051.2 GB/s` |
| 全双工 `bidir-pinned` 下计算保持率 | `74.3%` | `91.9%` |
| `paged-attn` / `l2-thrash` 双工 P99 膨胀 | `2.77×` / `3.97×` | `1.11×` / `1.01×` |
| Legacy Stream `0` 屏障 $\Omega$ 变化 | `0.948 -> 0.105` (`1.79×`) | `0.995 -> -0.054` (`1.41×`) |
| 中途 `cudaMalloc`/`cudaFree` $\Omega$ 变化 | `0.703 -> 0.637` (`1.03×`) | `0.993 -> 0.383` (`1.51×`) |
| `16 KiB` 细粒度 H2D 带宽衰减 | `10.77×` | `4.62×` |
| Decode 8K 预取判定（`llama3-70b`） | `FULLY_HIDDEN` (`1.64×`) | `LOOKAHEAD_NEEDED` (`0.71×`) |
| Decode 8K 预取判定（`deepseek-v3-mla`） | `FULLY_HIDDEN` (`3.96×`) | `FULLY_HIDDEN` (`1.72×`) |

跨架构对比直接浮现出两个容易反直觉的结论。

第一，数据中心 GPU 的 7 个独立 Copy Engine 配合 4096-bit HBM2 通道，确实大幅缓和了全双工 DMA 争用。V100S 在 `bidir-pinned` 下的计算保持率维持在 `91.9%`，P99 尾延迟膨胀压低到了 `1.01` 至 `1.11` 倍。但因为 V100S 的单轮 `paged-attn` 只要 `0.28 ms`，大约是 RTX 4080 的 `2.5` 倍速，主机端同步 `cudaMalloc`/`cudaFree` 触发的驱动锁气泡反而造成更重的相对拖累，联合耗时拉长 `1.51` 倍，$\Omega$ 从 `0.993` 掉到 `0.383`。同时 `16 KiB` 细粒度切片在 V100S 上依然有 `4.62` 倍带宽损失，说明小块聚合在数据中心卡上同样不可省。

第二，显存带宽越快的卡，Decode 阶段反而越难用计算盖住 PCIe 预取。

## 逐层 KV 预取的掩盖边界

把实测算力、显存带宽和并发 PCIe 保持率喂给 `cuda-overlap-bench --prefetch-plan`，在上下文长度 `8192`、单卡 `TP=1` 条件下检查七个主流 GQA、MLA 与 MoE 模型的单层计算时间窗与 KV 传输耗时。

![RTX 4080 实测下的七类模型逐层 KV 预取掩盖边界](/images/cuda-overlap-bench/prefetch_frontier.png)

Prefill 阶段所有模型都有充裕的计算掩盖余量，松弛比落在 `21.9` 至 `275.1` 倍之间，单层异步预取可以轻松藏住传输。进入 Decode 阶段后，计算窗迅速缩到亚毫秒到几毫秒量级，模型结构与显存带宽开始主导成败。

在 RTX 4080 上，`llama3-70b` 与 `qwen2.5-72b` 单层解码耗时约 `4.6` 至 `4.8 ms`，大于 `2.82 ms` 的并发 H2D 耗时，仍能维持 `1.64` 至 `1.68` 倍的掩盖余量；`qwen3-32b` 在计入真实重叠衰减后，松弛比从理想态的 `1.00` 跌到 `0.96`，翻转为需要提前两层预取；`qwen3-30b-a3b` 由于激活参数只有 `3.3B`，单层解码仅需 `0.40 ms`，直接落入 `PCIE_BOUND`，需要提前四层预取。

切到显存带宽高出 `2.5` 倍的 V100S 后，单层解码耗时同步缩短，而 PCIe 带宽仍停在 `~13 GB/s`。此时连 `llama3-70b` 和 `qwen2.5-72b` 也跌破 `1.0` 阈值，松弛比降到 `0.71` 与 `0.73`；`llama3-8b` 与 `qwen3-8b` 跌入 `PCIE_BOUND`，分别需要提前五到六层预取。七个模型里只剩采用潜在向量压缩的 `deepseek-v3-mla` 能在两张卡上都保持单层掩盖，每层仅需搬运 `9 MiB` KV 数据，在 V100S 上仍有 `1.72` 倍余量。

## 复现与工具链衔接

两套硬件的原始 JSON 数据、绘图脚本和 C++20/CUDA 源码都放在 [cuda-overlap-bench](https://github.com/stars-spark/cuda-overlap-bench) 中。如果在你的机器上已经用 [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench) 测过真实 NVMe 磁盘带宽，可以直接通过 `--kvob-json` 把结果导入 `--prefetch-plan`，连同本机实时测得的 GPU 算力与 PCIe 并发保持率一起算出从磁盘到显存的逐层预取深度。

```bash
./build/cuda-overlap-bench --probe
./build/cuda-overlap-bench --matrix --chunk-kb 2048 --include-nvme 1 --dir /path/to/nvme_tmp
./build/cuda-overlap-bench --audit-traps
./build/cuda-overlap-bench --prefetch-plan --auto-measure --model all --seq-len 8192 --phase decode
```
