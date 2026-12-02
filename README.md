# 薄膜双光路线扫工作台

工艺人员用同一段薄膜的直射与斜射相机读数定位划痕，并核对每个报警的测量来源。程序在 CPU 上离线运行。验收使用本地合成读数。

## 运行

使用 Node.js 22.16 以上的 22 系列和锁定依赖。

- `npm run build` 编译程序。
- `npm test` 检查输入边界、数值和完整工作流程。
- `npm run acceptance` 通过独立服务进程重放合成线扫，核对亮划痕、暗划痕和眩光，并经 HTTP 重放亮划痕三态区间材料。
- `npm run check:bounds` 用 `materials/bounds/` 下同一条亮划痕的三份合成材料复核子窗证据与最终真值判定；`npm run materials:bounds` 从场景构造器重新生成这些 JSON。
- `PORT=8080 FILM_DB=./film.sqlite npm start` 启动仅监听回环地址的工作台。`FILM_DB` 缺省时使用内存库。
- `npm run inspect -- --help` 查看离线命令。跨命令保留记录时传同一个 `--db` 路径。

## 数据与坐标

标定的顶层字段为 `id,width,stride,maximumRows,cameras,background,fusion,filters`。每台相机声明光路、横向起点和列间距、纵向固定编码偏移、可信度及原始计数上下限。每列记录暗场、平场、读噪方差和启用状态。每份检测材料包含 `id,setup,firstTick,rows,scans,truth`，一台相机的输入为 `camera,exposure,rows`。每行有编码计数 `tick`、原始计数数组 `counts` 和可选遮挡列 `hidden`。有明确人工标注时，可提供命名响应类型、真值矩形和最小交并比。

新标定可在相机上声明可选的 `physical: {min,max}`（标定强度坐标下计数器可验算的物理强度下界与上界；也接受 `physicalBounds: [min,max]` 或扁平的 `physicalMin/physicalMax`，`min` 缺省为 0）。**不声明该字段时完全沿用老标定用法**：读出上下限处的计数仍只保留原因位、不参与计算，历史材料的数值与区域结论保持可复核。声明后，单端截尾翻译为保守闭区间：高截尾（`raw >= ceiling`）为 `[上限计数映射强度, physical.max]`，低截尾（`raw <= floor`）为 `[physical.min, 下限计数映射强度]`；量程内计数仍是退化区间（精确值）。物理界与截尾映射矛盾（区间为空）时标定被拒绝。遮挡或停用是无证据，即使该计数同时触到读出上下限也不构造区间。

横向第 x 格为 [x,x+1)，纵向第 y 格为 [firstTick+y×stride,firstTick+(y+1)×stride)。区域、子窗和标注的右端和下端均不包含。原始一行使用与输出步长相同的固定曝光足迹，按相机纵向偏移定位。相机和响应配置按标识排序，原始行按计数排序，重复计数拒绝。相机贡献位按标定的相机顺序分配。

## 计算

1. 标定强度为 (原始计数−暗场)/((平场−暗场)×曝光)。读出上下限处的计数、遮挡及停用各保留独立原因位。老标定（无 `physical`）下截尾与无效计数不参与计算；新标定下截尾样本按上一节翻译成保守区间并参与计算，遮挡/停用仍完全排除。
2. 按横向与纵向相交比例把原始足迹投影到统一网格。每格按可用交叠质量平均，覆盖权重是累加后截为 1 的质量。重叠曝光不会被解释为精确的几何并集。区间贡献以同一套交叠权重分别累加端点得到保守上下界；同一截尾足迹只计入一次，不会既当点又当额外覆盖。混合精确与区间贡献时，格子标记为 `bounds`，全部为精确时为 `point`，无证据为 `none`。
3. 同一光路按相机可信度、覆盖率与逆方差融合，单相机权重有限制；区间端点按同样的权重加权。两光路均达到覆盖门限时，用两路区间求强度差的全部可能组合 `D ∈ [direct.low−oblique.high, direct.high−oblique.low]`，按容限区分三种判定：`agree`（所有组合都在容限内，等权平均两路区间）、`conflict`（所有组合都严格超出容限，该格标无法判定并置双路冲突位）、`ambiguous`（两种解释都可能，共识保留保守区间并置新增的双路两可位 512，留待复核）。只有一路时直接采用该路结果，子窗以 `dual:"single"` 标出，并同样区分精确值、仅有边界与全无证据。
4. 逐行排除当前格，从相邻**有精确依据**（`point`）的有效格做两端裁剪的背景估计；仅提供上下界的邻格不充当背景依据。精确邻居不足时为背景未知（原因位 128），中心格即使下界很高也只留作待判定，不进入已证实区域。背景估计的行内波动加入残差方差；区间残差端点为区间端点减去背景水平。
5. 卷积沿两轴对有效支持质量、信号（含区间端点矩）和方差矩计算，核权重非负且归一化。按亮暗极性把标准化响应折成报警方向的保守端点 `scoreLow` 与乐观端点 `scoreHigh`：`scoreLow >= strong` 为必然越过强阈值（`certain-strong`），`>= weak` 为必然越过弱阈值（`certain-weak`），仅 `scoreHigh >= weak` 为仅可能越线（`possible`），否则为在线下（`below`）；背景不足或支持不够为 `unknown`。中心不可用或支持质量低的点不进入连通区域。方差传播近似地视源样本、重叠投影后的网格和背景估计为独立，标准化响应是比较量。
6. 已证实区域在保守响应（`scoreLow`）上做弱阈值四连通，且须含保守强阈值种子；`possible` 格既不进入生长也不能当连接桥。仅由 `possible` 格组成的连通组件另列为 `pendingRegions` 供复核人员按原响应类型（Bright/Dark）确认必然越线还是仅可能。报告保存行跨度，真值匹配按已证实区域的跨度计算交并比并做最大数量一对一对应；区间模式下未匹配标注按格内证据细分：多数格双路必冲突为 `conflicted`，多数格可能越线或背景依据不足为 `pending`（不得记成普通漏检），可观察过半但无越线证据为 `missed`，少于半数格可观察为 `unobservable`。老标定运行仍只产生 `matched/missed/unobservable` 三种状态。未匹配的已证实区域供人员复核，单独列示。

网格最多 131072 格，单次查询最多 4096 格。子窗以 `null` 表达未知测量，0 始终是可出现的读数。原因位按 1、2、4、8、16、32、64、128、256、512 分别表示停用、遮挡、读数太低、饱和、足迹空缺、覆盖不足、双路必冲突、背景不足、卷积不可用、双路两可（区间跨容限边界）。位可组合。在其他数据足够时，可用的结果也可能携带一个被剔除来源的原因。

`tile` 每个格除原有 `value/variance/coverage/cameraMask/reason` 外，还给出复核所需的来源分类：`kind` 为 `point`（精确值，`low=high=value`）、`bounds`（仅保守上下界 `low/high`，`value` 为区间中点代表值）或 `none`（无证据）；共识阶段另有 `dual`（`agree/conflict/ambiguous/single/none`）；响应阶段另有 `verdict`（`certain-strong/certain-weak/possible/below/unknown`）与 `scoreLow/scoreHigh`。`evidence` 接口对已证实和待判定区域都返回逐相机的精确格数/边界格数、区间端点、双路判定计数，以及区域内每个格子每台相机的 `kind/low/high/reason` 来源矩阵。

## 报告与复查

SQLite 保存规范化标定、原始计数及报告的 SHA-256 指纹。同一标识同一输入可重试，同一标识输入变化返回冲突。复查重放计算并比对报告指纹。重新标定时使用新标识，在同一原始线扫和物理网格上与原标定比较。报告显示每个阶段失去支持的格数、共同有效格中的数值变化、区域重合与真值状态变化。候选标定不会覆盖原记录。区域之间的复查匹配按初始区域顺序择取最大且仍可用的交并比，适合定位变化。真值一对一则使用增广路径。

- `POST /setups` 登记标定，`GET /setups/{id}` 读取。
- `POST /runs` 执行检测，`GET /runs/{id}` 读取封存报告。
- `GET /setups/{id}/runs?after={id}&limit=20` 逐页查找片段。
- `GET /runs/{id}/replay` 验证并重放。
- `GET /runs/{id}/tile?stage=consensus&left=0&top=0&width=2&height=2` 查看指定阶段已观察和无法判定的格。
- `GET /runs/{id}/evidence?filter=Bright&region=Bright-39` 查看区域中每台相机是否有读数、参与共识的位置和光路差。
- `POST /runs/{id}/diagnostics` 接收 `window,biasLimit,minimumPairs,minimumRun,dispersionFloor`。行列偏差以两路都可用的直接差值作中位数，长段报告保留原编码位置；窗口边界内合并同类且相机来源相同的区间。
- `POST /runs/{id}/compare` 接收 `candidate,limits`。限值对象包含 `intensityTolerance,responseTolerance,maximumCoverageLoss,maximumChangedFraction,minimumRegionOverlap`。

## 亮划痕区间三态验收材料

`materials/bounds/` 提供用**同一条亮划痕**（网格 x=7、y=2..4，真值矩形 `[7,8)×[2,5)`）构造的三份自包含 JSON（`conflict/possible/confirmed`，各含 `*.setup.json` 与 `*.strip.json`），场景构造器在 `tests/bounds-scenarios.ts`：

- `conflict`：新标定直射上限计数映射强度 0.90、物理上界 1.10，划痕计数打满；斜射精确 0.65。强度差全部组合落在 `[0.25,0.45]`，相对容限 0.08 全部超出 → 子窗 `dual:"conflict"`、共识格不可用，真值判定 `conflicted`，不产生已证实区域。
- `possible`：直射截尾区间 `[0.525,1.20]` 与斜射 0.50 形成差区间 `[0.025,0.70]`，跨过容限边界 → `dual:"ambiguous"`，响应保守 z≈1.0（<弱阈值 3）、乐观 z≈28.7，格子结论 `possible`，形成待判定区域 `Bright-pending-39`，真值判定 `pending` 而非漏检。
- `confirmed`：直射紧区间 `[0.68,0.72]` 与斜射 0.65 的差区间 `[0.03,0.07]` 全部相容，且保守响应下界 z≈12.1 ≥ 强阈值 5 → `dual:"agree"`、三格 `certain-strong`，已证实区域 `Bright-39` 与真值 IoU=1，判定 `matched`；同一格的证据矩阵显示直射仅提供 `bounds`、斜射提供 `point`。

`npm run check:bounds` 经公开 schema 解析这些 JSON 并逐项核对“子窗证据 ↔ 最终真值判定”一致；`npm test` 中 `tests/bounds.test.ts` 另覆盖标定区间构造、遮挡/停用无证据、部分交叠加权、单光路三态、暗划痕低截尾极性反转、精确背景邻格门槛、老标定结论不变与 HTTP 外的全部规则；`npm run acceptance` 还会经独立服务进程重放这三份材料并核对 tile/evidence。
