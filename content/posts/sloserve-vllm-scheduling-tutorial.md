---
title: "在 vLLM 前手写外部准入与调度，从队列重排到长度截断"
date: 2027-01-01T13:18:00+08:00
draft: false
tags: ["llm-serving", "vllm", "scheduling", "systems"]
summary: "记录我在真实 vLLM 引擎前搭建外部调度与准入层 SLOServe 的全过程，包含饱和点对比、老化阈值陷阱、长度预测审计，以及 M/G/1 二阶矩定律下的输出截断实测。"
---

混合部署在线交互请求和离线批处理任务时，单卡 LLM 服务很容易在接近饱和时崩掉。交互请求讲究响应时间，批处理请求往往生成很长。把两类请求直接扔进同一个推理引擎，短请求很快就会被排在前面的长请求堵死。

为了把这件事测清楚，我写了 [SLOServe](https://github.com/stars-spark/SLOServe)。它是一个挂在真实 vLLM 服务器前面的外部准入、排队和路由层，只决定请求要不要放行、按什么顺序发给后端，不碰 vLLM 内部的 token 调度器。守住这个边界有两个好处，一是可以直接套在任何兼容 OpenAI 接口的推理引擎前面，二是所有测出来的延迟和达标率变化都来自外部调度本身，不会和引擎内部批处理逻辑混在一起。

这篇文章按我实际做实验的顺序，梳理怎样从零搭起这样一套可复现的评测框架、外部排队究竟能做到哪一步，以及为什么最后反而是「截断长输出」带来了最大的交互延迟改善。

## 一套能跑在真实 vLLM 前面的最小架构

做调度研究最怕只在纯模拟器里画曲线，因为连续批处理的真实耗时受 KV cache 占用、prefill 抢占和请求到达抖动影响很大。SLOServe 的架构拆得很直白，核心分成四块。

- **请求封装与策略接口**，放在 `src/sloserve/router/policies/` 下。所有策略共用同一套选人接口，通过配置文件在 `fcfs`、`static_priority` 和 `slo_aware` 之间切换。
- **准入与截断边界**，放在 `src/sloserve/router/clipping.py` 和 `admission.py`。请求进队列前先过长度预测器，决定要不要把发往后端的 `max_tokens` 压低。
- **可复现负载与压测框架**，放在 `src/sloserve/workload/` 和 `experiments/`。支持固定速率、泊松突发到达和真实轨迹回放，重尾输出长度按对数正态混合分布采样，均由随机种子锁定。
- **联合指标归档**，放在 `src/sloserve/analysis/`。每次扫描都会把吞吐、TTFT、TPOT、P50/P95/P99 延迟、排队时间、分类 SLO 达标率、拒绝率、Jain 公平性和显存占用一起落盘，防止某个策略靠悄悄丢弃难请求来刷高单一项指标。

本文的主体实测均跑在单张 RTX 4080 Laptop 12 GB 显卡上，模型选用 `Qwen/Qwen3-0.6B`，后端固定为 vLLM 0.27.1 和 PyTorch 2.13.0+cu130，操作系统是原生 Ubuntu。项目里另外还有双卡 V100S 跑 `Qwen/Qwen2.5-7B-Instruct` 和 Azure 真实轨迹的扩展实验，仓库的 `docs/REPORT.md` 里有完整记录。

如果你想在自己机器上复现，环境安装和启动后端只需要几条命令。

```bash
git clone https://github.com/stars-spark/SLOServe.git
cd SLOServe
uv sync
uv run pytest

# 启动固定配置的 vLLM 后端
scripts/serve.sh configs/base.yaml

# 对在线端点运行饱和点多策略扫描
uv run sloserve sweep --config configs/sweeps/expG-robust.yaml
```

每次扫描的原始请求级 JSONL、配置哈希和汇总 CSV 都会写进 `results/raw/`，画图脚本直接从原始数据生成图表，不手工抄数。

## 先写一个带老化机制的 SLO 调度器

在 `fcfs` 和死板的 `static_priority` 之间，最自然的想法是给队列里每个请求算一个归一化优先级分数。`src/sloserve/router/policies/slo_aware.py` 里的核心打分逻辑把三项合到一起，分别是预估服务时长、离截止时间的剩余裕度 slack，以及已经等待的时间，分别除以该请求自己的时间预算做归一化。

```python
service_time = (
    self.input_token_seconds * request.input_tokens
    + self.output_token_seconds * self._estimated_output_tokens(request)
)
slack = request.deadline_time_s - now_s - service_time
waiting = now_s - request.arrival_time_s

score = (
    self.cost_weight * (service_time / budget)
    + self.slack_weight * (slack / budget)
    - self.waiting_weight * (waiting / budget)
)
```

光有打分还不够。高负载下如果一直有新的交互请求进来，批处理请求可能长期排不到队头。为了给最坏等待时间兜底，我在打分之外加了一道硬老化阈值 `aging_threshold_s`。只要某个请求的等待时长超过阈值，就会被抬进最高的老化层级，按最老优先放行。

在每秒 3.0 个请求的饱和点上跑 6 个独立随机种子，三种策略的差异很清楚。图 1 给出了各策略在饱和点上多次运行的均值和波动范围。

![饱和点多策略稳健性对比](/images/sloserve/saturation-robustness.png)

`static_priority` 的交互 SLO 达标率最高也最稳，达到 `0.98 ± 0.01`，但代价是尾延迟最差，而且负载再高一点就会把批处理请求饿死。`fcfs` 表现最差，波动也最大，交互达标率只有 `0.57 ± 0.31`。`slo_aware` 在这一组里是折中得最好的方案，交互达标率 `0.92 ± 0.07`，同时拿到了最好的尾延迟、吞吐和公平性，批处理也没有被饿死。它没有在交互达标率这一条轴上超过静态优先级，赢的是整组指标的平衡。

## 踩过的三个坑比结论本身更有意思

把框架搭通之后，我花了三周尝试继续榨干纯队列调度的上限，结果连续踩了三个很典型的系统坑。这些负结果都保留在了仓库里，回头看反而最能说明问题。

### 老化阈值设低了，SLO 调度会悄悄退化成 FCFS

硬老化本来是为了防止批处理饿死，但如果 `aging_threshold_s` 设得比饱和时的平均排队时间还短，队列里几乎所有请求都会撞上阈值，被一起抬进不区分优先级的最老优先层。看上去跑的是 `slo_aware`，实际上已经悄悄退化成 `fcfs`。

图 2 展示了不同老化阈值下交互达标率和批处理等待时间的拉扯。

![老化阈值权衡曲线](/images/sloserve/aging-tradeoff.png)

我先试过把单层老化扩成 K 级渐进老化，实测没有带来任何交互 SLO 收益，反而是 `K=1` 时最好。接着我又做了动态自适应阈值，让阈值跟着实时队列拥堵程度浮动，结果交互达标率掉到 `0.39`，远不如固定阈值的 `0.83` 至 `0.91`。

这个失败实验带出了一个很实用的副产品。最初我以为饱和点上 `± 0.25` 的方差是引擎本身不可消除的噪声，排查后才发现只是默认 3 秒的阈值设得太低。把固定阈值抬到 10 秒至 30 秒，交互达标率从 `0.83` 涨到 `0.91`，多次运行的标准差也从 `0.25` 收敛到 `0.08` 至 `0.10`。真正控制优先级区分度的是阈值本身，而不是把老化层级搞复杂。

### `max_tokens` 不是真实输出长度

做长度感知调度时，第一版实验我按重尾分布采样了一个目标长度，直接作为 `max_tokens` 发给 vLLM，然后拿这个数去算预估服务时间。后来审计真实输出日志才发现，模型经常提前吐出 EOS 结束生成，`max_tokens` 只是一个上限。在 6 组不截断的实测种子里，采样目标和实际生成长度的相关系数只有 `r ≈ 0.33`。

这意味着第一版测出来的其实是基于上限代理的调度，而不是已知真实长度的理想调度。修正的方法是在压测客户端里加一个默认关闭的精确长度模式，同时传相等的 `min_tokens` 和 `max_tokens`，把实验语义的边界钉死。之后的截断实验均跑在这个明确边界下。

## 为什么截断长输出比所有重排策略都有效

重排队列的本质是在固定总工作量里挪动先后顺序。一旦重尾负载里混进一批动辄上千 token 的长请求，后端 GPU 长时间被占满，不管外面怎么精巧地打分，队列还是会越堆越长。

根据经典 M/G/1 排队模型，平均排队等待时间满足下面这条公式。

$$
E[W] = \frac{\lambda E[S^2]}{2(1 - \rho)}
$$

决定排队等待的不是服务时间的一阶均值 $E[S]$，而是二阶矩 $E[S^2]$。在重尾分布里，极少数特别长的请求会不成比例地把 $E[S^2]$ 拉爆。顺着这个思路，与其在队列里反复调整顺序，不如在准入边界直接把尾部削掉。

`src/sloserve/router/clipping.py` 里的实现非常干净，只有几十行。请求进来时先过训练好的轻量预测器 `LengthPredictor`，只有当预测输出超过设定的上限 `clip_max_tokens` 时，才把发往后端的 `backend_max_output_tokens` 压到上限，同时保留原始目标长度方便事后统计截断损失。

```python
def apply(self, request: RequestEnvelope) -> RequestEnvelope:
    if not self._config.clip_enabled:
        return request
    clip_max_tokens = self._config.clip_max_tokens
    if (
        self._estimated_output_tokens(request) <= clip_max_tokens
        or request.max_output_tokens <= clip_max_tokens
    ):
        return request
    return replace(request, backend_max_output_tokens=clip_max_tokens)
```

在重尾负载上把截断上限设在 512 tokens，实测变化非常明显，见图 3。

![输出截断延迟与吞吐权衡](/images/sloserve/clipping-tradeoff.png)

平均排队等待时间从 `2.78 s` 降到 `0.26 s`，缩短了 10.6 倍。交互请求的 SLO 达标率从 `0.26` 跃升到 `0.73`，幅度超过了前面三周所有纯调度策略的改动。核对底层分布也和 M/G/1 理论对得上，平均服务时间下降了 1.75 倍，而服务时间的二阶矩 $E[S^2]$ 下降了 2.94 倍。

把这套结果放到一张表里看会更直观。

| 指标 | 无截断基线 | 512 tokens 截断 | 变化 |
| --- | --- | --- | --- |
| 平均排队等待 | 2.78 s | 0.26 s | 下降 10.6 倍 |
| 交互 SLO 达标率 | 0.26 | 0.73 | 提升 0.47 |
| 平均服务时间 $E[S]$ | 基准 | 缩减 | 下降 1.75 倍 |
| 服务时间二阶矩 $E[S^2]$ | 基准 | 缩减 | 下降 2.94 倍 |
| 有效 token 吞吐 | 基准 | 下降 | 损失 36% |

这项收益不是免费的。实测中有 43% 的请求被提前截断，平均少生成约 1019 个 token，总 token 吞吐掉了 36%。它本质上是用输出完整度换取系统的低延迟和可用性，而不是凭空变出来的调度红利。把它放进过载保护体系里，作为高负载时的降级手段，比强行指望一个全天候不丢信息的调度算法要现实得多。

## 小结与后续可以接着玩的方向

做完这轮实验，我对 LLM 推理外部调度的体会很实在。轻度到中度饱和时，带合理老化阈值的 `slo_aware` 确实能在交互达标率和批处理防饿死之间找到平衡，但一定要先校准老化阈值，别让它退化成 FCFS。真到了重尾过载区，队列重排的空间很窄，削减服务时间二阶矩的准入截断才是最直接的杠杆，前提是业务能接受清晰的降级代价。

仓库里后面还补了多副本路由，支持 `round_robin`、`least_load`、`prefix_aware` 和 `slo_hybrid`，另外把热路径的打分、老化和三级过载保护用 C++20 重写了一遍放在 `cpp/` 目录下。如果你打算拿它做二次实验，把 `configs/sweeps/` 里的配置改一改就能直接跑出新的对比曲线。完整代码、原始数据和实验报告都在 [stars-spark/SLOServe](https://github.com/stars-spark/SLOServe)。
