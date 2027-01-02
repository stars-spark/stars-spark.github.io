---
title: "About"
url: "/about/"
hidemeta: true
showtoc: false
---

Hi, I'm **stars-spark** ([github.com/stars-spark](https://github.com/stars-spark)), an undergraduate learner working on computer architecture and LLM inference systems.

My current focus is on memory and storage hierarchies for long-context serving: KV-cache offloading to NVMe/SSD, storage-friendly I/O paths, contention between GPU compute and PCIe DMA transfers, and request scheduling. This site serves as an open technical portfolio documenting my independent systems tools, empirical benchmarks, upstream open-source work, and led competition projects. Corrections and technical discussions are always welcome.

### Independent Open-Source Tools

- [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench) (Solo Author): C++20/CUDA KV-cache NVMe-to-VRAM benchmark and audit suite with 6 native kernel backends (`io_uring`, `libaio`, `O_DIRECT`, etc.) and 7 upstream engine adapters, exposing single-drive queue oversubscription knees and small-chunk metadata collapse.
- [cuda-overlap-bench](https://github.com/stars-spark/cuda-overlap-bench) (Solo Author): C++20/CUDA clamped steady-state profiler quantifying contention between LLM compute kernels, PCIe DMA, and NVMe prefetching, alongside automated audits for five CUDA async overlap traps.
- [asw-spc-rice-counting](https://github.com/stars-spark/asw-spc-rice-counting) (Solo Author): Controlled evaluation comparing zero-parameter scale-self-calibrated watershed against five classical baselines, zero-shot SAM 3, and a 270K-parameter distilled density U-Net.
- [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark) (Solo Author): Local `facebook/sam3` batch pre-labeling and human verification workbench feeding source-isolated edge YOLO11/YOLO26 training.

### Upstream Open-Source Contributions

While auditing and profiling open-source inference and transfer stacks, I have submitted performance and correctness fixes across [Mooncake](https://github.com/kvcache-ai/Mooncake), [FlexKV](https://github.com/taco-project/FlexKV), [LMCache](https://github.com/LMCache/LMCache), [ktransformers](https://github.com/kvcache-ai/ktransformers), [NIXL](https://github.com/ai-dynamo/nixl), [SGLang](https://github.com/sgl-project/sglang), [llama.cpp](https://github.com/ggml-org/llama.cpp), and [LLMServingSim](https://github.com/casys-kaist/llmservingsim).

### Competitions (Team Leader)

- 2026 (13th) National Undergraduate IoT Design Contest (National Tier-A): **Team Leader**, First Prize (National Finals) & First Prize (East China Regional) for the CloudRuler v1.4 edge-cloud visual water-level control system.
- 2026 Mathematical Contest in Modeling (MCM, International): **Team Leader**, Problem C Meritorious Winner (top `~8.5%` among 13,185 Problem C teams).

### Start Here

If you are skimming this portfolio, here are the most representative write-ups by topic:

- Systems & GPU/NVMe measurements: [Does Async PCIe Transfer Actually Overlap for Free with LLM GPU Compute?](/posts/cuda-overlap-bench-findings/) and [Measuring LLM KV Cache Offloading from NVMe to GPU VRAM](/posts/kv-offload-bench-nvme-findings/)
- Edge vision & algorithm evaluation: [Counting Touching Rice Grains: Scale Self-Calibration Watershed vs. SAM 3 Distillation](/posts/touching-rice-grain-counting/) and [Batch Pre-Labeling with SAM3 for Edge YOLO Training](/posts/sam3-batch-autolabel-yolo-pipeline/)
- End-to-end systems & modeling competitions: [CloudRuler Edge-Cloud Visual Water-Level Control System](/posts/cloudruler-iot-water-level-system/) and [2026 MCM Problem C Bayesian Latent-Vote Inversion](/posts/mcm-2026-problem-c-dwts-modeling/)

### Contact

- GitHub: [github.com/stars-spark](https://github.com/stars-spark)
- X: [@JackLee450530](https://x.com/JackLee450530)
- Email: [3560701871lijiale@gmail.com](mailto:3560701871lijiale@gmail.com)
