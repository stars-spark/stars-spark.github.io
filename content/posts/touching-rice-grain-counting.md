---
title: "Counting Touching Rice Grains: Scale Self-Calibration Watershed vs. SAM 3 Distillation"
date: 2026-09-23T21:00:00+08:00
draft: false
tags: ["computer-vision", "watershed", "sam3", "distillation", "image-processing"]
cover: "/images/rice-counting/cluster_segmentation.png"
summary: "Comparing scale self-calibrated marker watershed (ASW-SPC), five classical baselines, zero-shot SAM 3, and a 270K-parameter distilled density U-Net across three rice grain datasets in accuracy, touching robustness, and compute cost."
---

Counting rice grains via thresholding and connected-component labeling works reliably when grains are isolated, but merges touching grains into single components and systematically under-counts as density rises. At an `80%` touching rate on controlled synthetic scenes, connected-component counting under-counts by an average of `38.88` grains per image.

This post summarizes the experiments from [asw-spc-rice-counting](https://github.com/stars-spark/asw-spc-rice-counting), comparing two distinct pipelines across three datasets. The first is ASW-SPC, a zero-parameter geometric pipeline that estimates single-grain scale directly from each input image and combines adaptive h-maxima marker watershed with shape-prior correction. The second uses zero-shot Meta SAM 3 to generate point-level pseudo-labels and distills a 270K-parameter (`1 MB`) density-map U-Net. Both are evaluated against five classical baselines and zero-shot SAM 3 in accuracy, robustness, and runtime footprint.

> [!SUMMARY]
> Zero-parameter ASW-SPC achieves `2.75 / 0.25 / 0.50` grain MAE across D1/D2/D3 and cuts `80%` touching error by `44×` over connected components (`0.88` vs. `38.88` grains). Zero-shot SAM 3 is highly prompt-sensitive (failing to `72.15` MAE on naive prompts), while the distilled `266K`-parameter (`1.04 MB`) density U-Net reaches `0.68` MAE on the shared test split at `2–25 ms` per GPU image (`8–100×` faster than SAM 3).

## Geometric Pipeline (ASW-SPC) in Five Stages

Classical segmentation baselines typically fail across datasets because they rely on fixed pixel thresholds. When camera distance, image resolution, or reference objects change, fixed constants break down. ASW-SPC expresses every decision rule in units of per-image self-calibrated grain scale across five stages.

Stage 1 selects foreground segmentation automatically. Real photographs often contain three intensity levels (light table, dark cloth, white grains), so fixed two-class grayscale Otsu invariably merges part of the background into the foreground regardless of polarity. ASW-SPC evaluates candidate combinations of color channel, class count, and polarity using the following score:

$$\mathrm{score} = N_{\text{single}} \cdot A_0 \cdot \gamma$$

Here $N_{\text{single}}$ is the count of single-grain-sized components, $A_0$ is the estimated single-grain area, and $\gamma$ is the foreground-to-adjacent-background contrast. The first two terms favor candidates that isolate many uniform grains, while $\gamma$ suppresses low-contrast noise speckles. Passing candidates also undergo aspect-ratio and scale sanity checks to reject wooden frame strips in low-resolution scenes.

Stage 2 calibrates single-grain scale per image. The pipeline fits a kernel density estimate (KDE) to the log-area distribution of foreground components, takes the highest mode as initial area $A_0$, and averages components in $[0.65 A_0, 1.45 A_0]$ for stability. Isolated grains form the dominant mode while merged clusters fall near integer multiples of $A_0$; using the highest mode instead of the smallest avoids locking onto sub-grain debris. From the single-grain band, the pipeline measures minor axis $b_0$, solidity $\rho_0$, and inscribed-circle width $w_0$.

```python
def estimate_a0(areas):
    log_s = np.log(areas)
    kde = gaussian_kde(log_s)
    grid = np.linspace(log_s.min(), log_s.max(), 512)
    a0 = np.exp(grid[np.argmax(kde(grid))])
    band = areas[(areas >= 0.65 * a0) & (areas <= 1.45 * a0)]
    return band.mean() if len(band) > 0 else a0
```

Stage 3 gates touching clusters. Because a single large grain can exceed $A_0$ without being a cluster, ASW-SPC requires a component to be both large and concave: $A > 1.2 A_0$ and $\rho < \rho_0 - 0.06$, where solidity $\rho$ is the area-to-convex-hull ratio. An earlier heuristic replaced solidity with a width-excess criterion below `4.5 px` minor axis out of concern for pixel aliasing, but box-level inspection showed that rule missed two-thirds of two-grain clusters on D1 and misclassified convex wooden frame strips on D3. Applying solidity across all scales resolved both errors.

Stage 4 runs adaptive h-maxima marker watershed. Treating the negated Euclidean distance transform $-D$ as topography turns each grain into a basin separated by a ridge at the contact seam. Rather than filtering peaks by fixed spatial distance, h-maxima retains peaks rising at least $h = \max(\beta b_0 / 2, 1.0)$ ($\beta = 0.1$) above surrounding saddles. On floating-point distance maps, flat-top peaks frequently shatter into multiple adjacent fragments that split single grains in half; dilating peaks by $r = \mathrm{round}(0.6 \cdot b_0 / 2)$ merges intra-grain fragments into a single marker before watershed runs.

```python
def split_cluster(mask, cal, beta=0.1):
    dist = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    h = max(beta * cal.b0 / 2, 1.0)
    peaks = h_maxima(dist, h)
    r = round(0.6 * cal.b0 / 2)
    seeds = label(cv2.dilate(peaks, disk(r))) * peaks
    if seeds.max() <= 1:
        return (mask > 0).astype(int)
    return watershed(-dist, seeds, mask=mask > 0)
```

![Touching cluster splitting via distance transform, merged h-maxima seeds, and shape-prior correction](/images/rice-counting/cluster_segmentation.png)

Stage 5 performs foreign-object rejection, split verification, and erased-grain recovery. Prior to touching classification, components pass four filters: speck removal ($< 0.45 A_0$), width and convexity rejection for thick or large convex foreign objects (coins and wooden frames), a bright-background ring test (rejecting reflective edge strips and coin-relief fragments whose surrounding ring contains over `20%` bright background pixels), and a dark-region filter (`< 50%` of median grain luminance) that removes dark wooden-frame shadows introduced by low-saturation thresholding.

After watershed, over-segmented fragments smaller than $0.4 A_0$ merge into their longest-border neighbor. Any piece remaining above $1.5 A_0$ with solidity below $\rho_0 - 0.03$ is treated as an unsplit sub-cluster of $n = \mathrm{round}(A / A_0)$ grains and re-split using the top $n$ distance peaks. Finally, the counter revisits the pre-opening threshold mask to recover isolated thin grains erased by the $3\times3$ morphological opening step.

## Datasets and Classical Baseline Comparison

Evaluation spans three datasets: D1 consists of 51 smartphone photographs (71–124 mostly separated grains per image, each containing a reference coin); D2 consists of 40 synthetic touching scenes constructed from real single-grain cutouts at five controlled touching rates (`0%` to `80%`, 8 images per tier, 44–98 grains each); D3 contains 719 deduplicated $224\times224$ low-resolution images (4–21 grains each, mean ~15).

To isolate touching separation, all five classical baselines run on the identical binary mask: B1 connected-component count, B2 total foreground area divided by $A_0$, B3 global distance-transform watershed ($D > 0.5\max D$), B4 erosion-marker watershed, and B5 concave-point detection with ellipse fitting.

![Counting error vs. touching rate on D2 and overall MAE comparison across three datasets](/images/rice-counting/touching_curve_and_methods.png)

| Method | D1 Real MAE | D2 Touching MAE | D3 Low-Res MAE |
| :--- | :---: | :---: | :---: |
| B1 Connected Components | `6.31` | `22.95` | `3.31` |
| B2 Total Area / $A_0$ | `22.76` | `2.30` | `18.39` |
| B3 Global Distance Watershed | `74.90` | `8.20` | `8.27` |
| B4 Erosion-Marker Watershed | `5.45` | `22.93` | `4.29` |
| B5 Concave Points + Ellipse (best per dataset) | `5.76` | `2.08` | `3.32` |
| ASW-SPC (Geometric, Ours) | `2.75` | `0.25` | `0.50` |
| SAM 3 Zero-Shot (`grain`, `thr=0.35`) | `3.61` | `72.15` | `0.18` |
| SAM 3 Zero-Shot (`white seed`, `thr=0.40`) | `3.29` | `0.65` | `0.07` |

Each classical baseline fails for a distinct structural reason. B4's single $3\times3$ erosion fails to disconnect touching clusters on D2, collapsing to B1. B3 suffers `74.90` MAE on D1 because the large reference coin inflates global $\max D$ and wipes out markers for most rice grains. B5's contour circle radius cannot simultaneously handle 4-pixel-wide grains in D1/D3 and larger clusters in D2.

As touching rate climbs from `0%` to `80%` on D2, B1 MAE rises from `0.25` to `38.88` grains. ASW-SPC records `0.00`, `0.12`, `0.12`, `0.12`, and `0.88` grains across the five tiers, reducing error by `44×` at `80%` touching.

## Ablation, Degradation Stress Tests, and SAM 3 Comparison

Ablation confirms the contribution of each component. Replacing per-image self-calibration with a dataset-mean $A_0$ raises D1 MAE from `2.75` to `6.31`. Disabling seed-fragment merging raises D2 MAE from `0.25` to `3.17`; compensating by raising $\beta$ to `0.45` still leaves `1.77` MAE due to under-splitting. Removing shape-prior correction raises D1 and D2 MAE to `4.45` and `1.12`. Removing foreign-object rejection raises D3 MAE from `0.50` to `2.00`, while disabling erased-grain recovery increases D1 to `4.22` and D3 to `0.74`.

Under synthetic degradations on D2, ASW-SPC remains stable under Gaussian noise up to 45 gray levels and contrast compression down to `8%`, and degrades smoothly to a median error of `2` grains at `1/6` resolution (~4 px grain width). Blur is the primary failure mode: at `0.20–0.35 b_0`, median error remains within `2` grains, but 2 images fragment on the saturation channel and trigger wrong binarization selection (counting over 1,000 false fragments); at `0.70 b_0`, 13 of 40 images suffer this failure.

![Per-grain instance coloring comparing ASW-SPC and SAM 3 on a heavy-touching D2 scene](/images/rice-counting/d2_comparison.png)

Against zero-shot SAM 3 (`840M` parameters, `3.28 GB` weights), prompt sensitivity is severe. Three of five tested prompts (`rice grain`, `grain`, `white rice grain`) fail completely on synthetic D2 (`MAE ~72.1`, near-zero detections) without signaling failure. Tuned with `white seed` (`thr=0.40`), SAM 3 reaches `3.29 / 0.65 / 0.07` MAE, outperforming ASW-SPC only on low-resolution D3.

## Distilling a 270K-Parameter Density U-Net from SAM 3

Although ASW-SPC achieves lower error on D1 and D2, whole-image binarization selection still fails on 8 low-resolution D3 images where wooden frames are selected as foreground and subsequently rejected, yielding a count of zero. To eliminate explicit binarization while avoiding SAM 3's compute cost, the repository distills a compact density-map network from SAM 3 pseudo-labels.

The teacher (`white seed`, `thr=0.40`) supplies mask centroids as point annotations on D1 and D3 (D2 uses exact synthetic centers; human labels are reserved strictly for testing). Matched against human annotations, teacher points achieve `0.993` precision and `1.000` recall on D3, and `0.957` precision and `0.967` recall on D1. The student is a 3-layer U-Net (`266,497` parameters, `1.04 MB` checkpoint, ~1/3000th the size of SAM 3) trained to regress scale-adaptive Gaussian density maps whose spatial integral equals the grain count. Split 7:1:2 by source image, training 6,000 steps on an RTX 4080 takes roughly 6 minutes.

![Shared 162-image test split MAE and per-image latency vs. weight footprint](/images/rice-counting/distillation_and_cost.png)

| Method | Shared Test MAE (162 imgs) | D1 (10 imgs) | D2 (8 imgs) | D3 (144 imgs) | Params | Weights | Latency (D1 / D2 / D3) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| B1 Connected Components | `4.46` | `6.20` | `24.38` | `3.23` | `0` | `0` | -- |
| ASW-SPC (CPU) | `0.48` | `2.00` | `0.25` | `0.38` | `0` | `0` | `0.36 s` / `1.44 s` / `0.041 s` |
| ASW-SPC (GPU) | `0.48` | `2.00` | `0.25` | `0.38` | `0` | `0` | `0.21 s` / `1.25 s` / `0.079 s` |
| Distilled U-Net (GPU) | `0.68` | `3.91` | `1.29` | `0.42` | `0.27 M` | `1 MB` | `14 ms` / `25 ms` / `2 ms` |
| SAM 3 Teacher (GPU) | `0.25` | `2.40` | `1.00` | `0.06` | `840 M` | `3,281 MB` | `210 ms` / `210 ms` / `210 ms` |
| SAM 3 Teacher (CPU) | `0.25` | `2.40` | `1.00` | `0.06` | `840 M` | `3,281 MB` | `17.7 s` / `17.3 s` / `18.3 s` |

Across the shared 162-image test split, the distilled U-Net attains `0.68` MAE overall, well below connected components (`4.46`) but behind ASW-SPC (`0.48`), particularly on the smaller D1 and D2 subsets. Its practical advantages lie in speed and failure mode: inference takes `2–25 ms` on GPU (8× to 100× faster than SAM 3 GPU) with fixed behavior independent of prompt wording, and bypassing binarization prevents catastrophic zero-count failures on wooden-frame D3 images (predicting `16.5` on a 16-grain frame where ASW-SPC outputs `0`).

## Profiling Notes and Known Limitations

Three implementation observations stood out during profiling. First, OpenBLAS defaulted to 20 threads on tiny per-component matrices during calibration, creating severe contention; pinning BLAS to a single thread accelerated single-image execution by `1.6×–1.8×` before applying image-level multiprocessing. Second, CPU profiling revealed that per-component convex-hull computation dominated runtime; sorting candidates by cheaper scores before hull evaluation cut latency with identical per-image outputs. Third, on small $224\times224$ D3 images, the CuPy/cuCIM GPU version (`79 ms`) ran slower than CPU (`41 ms`) because kernel launch and host synchronization overhead exceeded compute time.

ASW-SPC retains three clear limitations. First, foreground scoring favors large counts of uniform high-contrast objects, so scenes containing ruler tick marks can misdirect foreground selection, and mixed rice varieties violate the single-scale assumption. Second, moderate-to-heavy blur fragments the saturation channel and can trigger binarization failures. Third, heuristic rejection thresholds were tuned on D1 with D3 held out; swapping the tuning split to D3 raises D1 MAE by roughly `10%`, indicating residual distribution sensitivity.

Full source code, LaTeX report, evaluation scripts, and student weights are published in [asw-spc-rice-counting](https://github.com/stars-spark/asw-spc-rice-counting).
