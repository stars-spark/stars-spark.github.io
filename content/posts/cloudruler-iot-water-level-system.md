---
title: "CloudRuler: An Edge-Cloud Visual Water-Level Telemetry and Closed-Loop Control System"
date: 2026-08-22T20:00:00+08:00
draft: false
tags: ["iot", "edge-ai", "maixcam2", "computer-vision", "embedded", "control"]
cover: "/images/cloudruler/hardware-prototype.jpg"
summary: "Engineering breakdown of CloudRuler v1.4, a National First Prize IoT system combining MaixCAM2 INT8 segmentation, Fibocom L610 4G co-processing, a three-tier water-level solver, and a five-layer safety-interlocked dual-pump closed-loop controller."
---

Unattended water-level monitoring across small rivers and irrigation channels faces tight power, cost, and maintenance constraints. Commercial video water-level stations typically cost `18,000–40,000 RMB` per site and draw `30–35 W` even at hourly sampling intervals, while contact-based float and pressure sensors suffer from silt and floating debris.

To address these constraints, I led our team as Team Leader to build CloudRuler v1.4, an edge-cloud visual water-level telemetry and closed-loop control system that earned First Prize at both the East China Regional and National Finals of the 2026 National Undergraduate IoT Design Contest.

> [!SUMMARY]
> Hardware BOM stays within `2,000–3,000 RMB` (~1/10th of commercial video stations) at an estimated `0.33 W` duty-cycled average power (2-minute interval); MaixCAM2 INT8 YOLO11s-seg runs at `27 FPS`, achieving `0.50 cm` MAE (`0.80 cm` max) across four real reservoir gauges alongside a five-layer safety-interlocked dual-pump closed loop and 3,300+ immutable evidence frames.

| Field | Details |
| :--- | :--- |
| Competition | 2026 (13th) National Undergraduate IoT Design Contest (全国大学生物联网设计竞赛) |
| Organizer | China Computer Education Association of Higher Education (全国高等学校计算机教育研究会), organized by the National Contest Committee (initiated by the MOE Teaching Guidance Committee for Computer Science; secretariat hosted at Shanghai Jiao Tong University) |
| Competition Level | National Tier-A Collegiate Discipline Competition (listed in the China Association of Higher Education National Collegiate Competition Directory) |
| Role & Award | Team Leader; Fibocom (广和通) Enterprise Platform Track (L610 Cat.1 module), First Prize (East China Regional) & First Prize (National Finals) |
| Official Website | [National Undergraduate IoT Design Contest Portal](https://iot.sjtu.edu.cn/) |
| Track & Platform Links | [Official Contest Notices & Enterprise Tracks](https://iot.sjtu.edu.cn/) · [Partner Platform (Fibocom)](https://www.fibocom.com/) |

![Waterproof field enclosure with 12V battery and Fibocom L610 module alongside the tripod-mounted outdoor MaixCAM2 station](/images/cloudruler/hardware-prototype.jpg)

## Edge-Cloud Architecture and L610 Station Co-Processing

Field hydrology monitoring depends as much on unattended survival under weak cellular links and battery budgets as on vision accuracy. The architecture keeps heavy computation, audit trails, and closed-loop scheduling in the cloud while leaving low-power duty cycling, ROI cropping, and offline fail-safes on the edge node.

![CloudRuler v1.4 edge-cloud visual telemetry and safety closed-loop architecture](/images/cloudruler/system_architecture.png)

Rather than treating the Fibocom L610 4G Cat.1 module as a passive serial pipe, the system uses it as a station-level communication and management co-processor supporting cellular uploads, weak-network local buffering and resume, SMS threshold and rapid-change alerts, and remote switching between low-frequency and high-frequency sampling.

Data and control planes communicate over a lightweight asynchronous HTTP loop. The MaixCAM2 edge node crops the visible gauge region and uploads a compact JPEG with confidence and timing headers to `POST /measure`. The cloud FastAPI backend solves water level, appends history, steps the dual-pump safety state machine, and evaluates alarm rules. Every `0.7 s`, the edge node polls `GET /commands` for desired pump states and L610 actions while reporting live GPIO feedback via query parameters. A matching 640×640 panoramic frame uploads to `POST /edge/evidence/{measurement_id}` to produce immutable raw-and-annotated evidence images.

## Edge INT8 Segmentation and Three-Tier Cloud Water-Level Solver

The edge node runs on a MaixCAM2 equipped with an AX630C NPU. During model selection, Mask R-CNN exceeded `180 GFLOPs` and was unsuitable for low-power deployment, whereas YOLO11s-seg (`10.1 M` parameters, `35.5 GFLOPs`) reduced parameters by `15%` relative to YOLOv8s-seg while improving mask accuracy. Quantized to INT8 (`12.2 MB`), YOLO11s-seg sustains `27 FPS` on the AX630C NPU within a `3–5 W` active power envelope to localize and crop the visible staff gauge.

On the cloud side, `flume_level.py` resolves water level through a three-tier solver designed to tolerate camera distance, print aspect ratio, gauge tilt, and partial occlusion.

Tier 1 performs 35 cm standard template prefix matching. Because the submerged portion of the gauge lies outside the visible detection mask, the observed gauge crop matches a top prefix of the 7×5 cm standard template. Both the observation and each candidate prefix (swept in `0.25 cm` increments) are normalized to an `80×280` canvas and scored with `0.35 × NCC(gray) + 0.65 × NCC(Sobel_y)`. Normalizing to a fixed canvas removes dependence on camera distance and print width.

Tier 2 uses scale-invariant E-mark period self-calibration. Standard gauges alternate left and right E-marks every `5 cm`, giving the left-minus-right column brightness profile a `10 cm` cycle with `5 cm` phase inversion. Locking onto the pixel period $P_{\text{px}}$ via autocorrelation yields visible length directly as $10 \times N_{\text{rows}} / P_{\text{px}}$. Measuring vertically along the gauge naturally cancels tilt and perspective scaling, allowing one codebase to handle both wide A4-printed gauges and standard narrow gauges. After 4K outdoor footage revealed a 2× harmonic lock (`47 px` overpowering true `23 px`, jumping readings from `14 cm` to `57 cm`), we added a half-period positive correlation and quarter-cycle phase-inversion check to reject harmonic mis-locks.

Tier 3 falls back to a width-ratio integral when high water leaves fewer than 1.5 E-mark cycles visible, integrating $dl = W \cdot dy / (w(y)\cos^2\theta)$ along rows using the centroid-fitted tilt angle $\theta$ and subtracting visible length from the `35 cm` top anchor.

![Outdoor reservoir gauge evidence, closed-loop flume evidence, and live MaixCAM2 edge detection display](/images/cloudruler/field-and-flume-evidence.jpg)

## Five-Layer Safety State Machine for Vision-Driven Pump Control

On the dual-chamber acrylic flume testbed, the upstream gauge chamber is separated from a hidden reservoir chamber by a bottom baffle with a top overflow weir, and opposing `in` and `out` submersible pumps provide bidirectional level control. Because vision is the sole sensor in the loop, any camera occlusion, solver failure, or link outage must halt actuation immediately. `level_controller.py` enforces five safety layers.

Layer 1 enforces hardware mutual exclusion. When transitioning across `IDLE`, `FILLING`, and `DRAINING`, `_goto()` always turns off the active pump before enabling the opposing pump, preventing circulation waste, overheating, and stacked startup current surges.

Layer 2 implements a wall-clock feedback watchdog. Because `update()` stops being called when measurement streams drop, timeout enforcement runs inside a periodic 1-second `tick()` loop (`feedback_timeout_s = 12.0 s`). Invalid (`None`) readings never refresh the watchdog. Anchoring the timer to `max(last_fb_ts, last_switch)` prevents manual jog commands issued under 2-minute low-frequency polling from being immediately terminated by stale timestamps.

Layer 3 applies asymmetric hard limits with priority above deadband and dwell timers. Readings at or below `min_cm` block draining to prevent dry-running the upstream pump. Readings at or above `max_cm` block filling, which simultaneously prevents upstream overflow and acts as the sole safeguard against dry-running the un-instrumented downstream reservoir pump.

Layer 4 enforces a `90.0 s` maximum continuous run cap alongside anti-chatter filtering (`1.0 cm` deadband, 2-sample confirmation, `8.0 s` min-on and `5.0 s` min-off dwell). Transient link outages call `suspend()` to stop pumps while preserving the AUTO setpoint for automatic resumption once fresh feedback arrives, whereas manual overrides and E-stops call `manual()` to exit automatic tracking completely.

Layer 5 adds an edge-side local watchdog and full auditability. Because cloud stop commands cannot traverse a severed 4G link, the MaixCAM2 firmware runs an independent offline auto-stop watchdog. Every remote setpoint, pump command, and E-stop from the Web H5 and WeChat Mini-Program clients passes key validation and appends to `command_audit.json`, paired with over 3,300 archived raw and annotated evidence frames collected during trials.

## Field Accuracy and Power-Cost Benchmarks

To validate outdoor generalization, the solver was evaluated against manual readings across four real reservoir gauges, and the prototype's duty-cycled power and BOM were benchmarked against two commercial video water-level stations.

![Field accuracy across four reservoir gauges and prototype power/cost comparison against commercial stations](/images/cloudruler/field_accuracy_and_benchmark.png)

| Reservoir Site | Detection Confidence | Solved Level | Manual Reading | Signed Error |
| :--- | :---: | :---: | :---: | :---: |
| Reservoir A | `0.86` | `18.1 cm` | `18.6 cm` | `-0.5 cm` |
| Reservoir B | `0.69` | `34.5 cm` | `34.0 cm` | `+0.5 cm` |
| Reservoir C | `0.69` | `2.8 cm` | `3.0 cm` | `-0.2 cm` |
| Reservoir D | `0.89` | `3.4 cm` | `4.2 cm` | `-0.8 cm` |

Across stone embankments, low-water reflections, and high-water conditions, mean absolute error is `0.50 cm` and maximum error is `0.80 cm`, keeping every tested station within `±1.0 cm`.

| Metric | Commercial Station A | Commercial Station B | CloudRuler Prototype (L610) |
| :--- | :---: | :---: | :---: |
| Architecture | Edge-only | Edge-only | Edge-cloud cooperative |
| Average Power | `30 W` (hourly) | `35 W` (hourly) | `0.33 W` (2-min duty cycle) |
| Unit Hardware Cost | `20k–40k RMB` | `18k–35k RMB` | `2k–3k RMB` |

Moving from competition prototype to multi-month field service requires long-duration stress testing under heavy rain, fog, and nighttime illumination, empirical solar-battery discharge characterization across extended overcast periods, and multi-station trend forecasting. As an end-to-end build spanning waterproof hardware integration, edge INT8 segmentation, geometric gauge inversion, and safety-interlocked closed-loop actuation, CloudRuler demonstrates a practical low-cost blueprint for visual hydrology telemetry.
