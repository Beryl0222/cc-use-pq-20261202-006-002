import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { inspect, tile } from '../src/inspect.js';
import { calibrate } from '../src/calibration.js';
import { registerScan } from '../src/projection.js';
import { point, Reason } from '../src/field.js';
import { readSetup } from '../src/setup.js';
import { readStrip } from '../src/strip.js';
import { regionEvidence } from '../src/evidence.js';
import { comparePaths, DualCode, EvidenceKind } from '../src/interval.js';
import { camera, configuration, sample } from './fixtures.js';
import {
  BOUNDS_MODES, MODE_PARAMETERS, SCRATCH_WINDOW, buildBoundsScenario,
} from './bounds-scenarios.js';
import type { Setup, Strip } from '../src/contract.js';

const materialsDir = new URL('../../materials/bounds/', import.meta.url);
const ReasonBackground = Reason.Background;

function cell(result: ReturnType<typeof inspect>, stage: string, window: unknown) {
  return tile(result, stage, window).rows.flat();
}

test('interval comparison separates the three dual-path situations at tolerance boundaries', () => {
  const tol = 0.08;
  assert.equal(comparePaths(0.03, 0.07, tol), DualCode.Agree);
  assert.equal(comparePaths(-0.08, 0.08, tol), DualCode.Agree);
  assert.equal(comparePaths(0.25, 0.45, tol), DualCode.Conflict);
  assert.equal(comparePaths(0.081, 0.2, tol), DualCode.Conflict);
  assert.equal(comparePaths(0.025, 0.7, tol), DualCode.Ambiguous);
  // 区间恰好贴住容限边界时，边界组合仍算相容，其余可能超出 -> 两可。
  assert.equal(comparePaths(0.08, 0.2, tol), DualCode.Ambiguous);
  assert.equal(comparePaths(-0.2, -0.08, tol), DualCode.Ambiguous);
});

test('new calibration turns single-end truncation into a conservative interval; blocks stay evidence-free', () => {
  const sensor = camera('B', 'direct', 3);
  sensor.floor = 120;
  sensor.ceiling = 1500;
  sensor.physical = { min: 0, max: 1.2 };
  const data = calibrate(sensor, {
    camera: 'B', exposure: 1,
    rows: [{
      tick: 0,
      counts: [6000, 5, 6000],
      hidden: [2],
    }],
  });
  const row = data.rows[0];
  // 高截尾：下界 = 上限计数映射 (1500-100)/2000 = 0.7，上界取标定物理界 1.2。
  assert.equal(row.kind[0], 2);
  assert.ok(Math.abs(row.low[0] - 0.7) < 1e-12);
  assert.equal(row.high[0], 1.2);
  assert.equal(row.reason[0], 8);
  assert.ok(row.values[0] > row.low[0] && row.values[0] < row.high[0]);
  // 低截尾：上界 = 下限计数映射 (120-100)/2000 = 0.01，下界取物理 min 0。
  assert.equal(row.kind[1], 2);
  assert.equal(row.low[1], 0);
  assert.ok(Math.abs(row.high[1] - 0.01) < 1e-12);
  assert.equal(row.reason[1], 4);
  // 遮挡列即使计数打满也没有区间。
  assert.equal(row.kind[2], 0);
  assert.equal(row.low[2], 0);
  assert.ok(row.reason[2] & 2);
  assert.ok(row.reason[2] & 8);
  assert.equal(data.stats.clippedHigh, 2);
  assert.equal(data.stats.hidden, 1);

  // 停用 + 截尾同样无证据。
  const disabled = camera('D2', 'direct', 1);
  disabled.ceiling = 1500;
  disabled.physical = { min: 0, max: 1.2 };
  disabled.columns[0].enabled = false;
  const d2 = calibrate(disabled, { camera: 'D2', exposure: 1, rows: [{ tick: 0, counts: [6000], hidden: [] }] });
  assert.equal(d2.rows[0].kind[0], 0);
  assert.ok(d2.rows[0].reason[0] & 1);
  assert.ok(d2.rows[0].reason[0] & 8);

  // 物理界与截尾映射矛盾（区间为空）时拒绝该标定。
  const bad = camera('Bad', 'direct', 1);
  bad.ceiling = 1500;
  bad.physical = { min: 0, max: 0.5 };
  assert.throws(
    () => calibrate(bad, { camera: 'Bad', exposure: 1, rows: [{ tick: 0, counts: [6000], hidden: [] }] }),
    /物理强度界/,
  );

  // 老标定（无 physical）：截尾仍按旧用法剔除，kind 为无证据。
  const legacy = camera('Old', 'direct', 1);
  legacy.ceiling = 1500;
  const old = calibrate(legacy, { camera: 'Old', exposure: 1, rows: [{ tick: 0, counts: [6000], hidden: [] }] });
  assert.equal(old.rows[0].kind[0], 0);
  assert.equal(old.rows[0].values[0], 0);
  assert.equal(old.stats.usable, 0);
  assert.equal(old.stats.clippedHigh, 1);
});

test('partial-overlap projection keeps overlap-weighted bounds and counts each footprint once', () => {
  const setup = configuration();
  setup.width = 4;
  setup.stride = 4;
  const sensor = camera('Mini', 'direct', 3);
  sensor.xOffset = -0.5;
  sensor.yOffset = 2;
  sensor.floor = 10;
  sensor.ceiling = 1400;
  sensor.physical = { min: 0, max: 1 };
  const source = calibrate(sensor, {
    camera: 'Mini', exposure: 1,
    rows: [
      { tick: 0, counts: [1100, 6000, 1300], hidden: [] },
      { tick: 4, counts: [1100, 1100, 1100], hidden: [] },
    ],
  });
  const shape = { id: 'S', setup: setup.id, firstTick: 0, rows: 4, scans: [], truth: [] } as Strip;
  const aligned = registerScan(source, setup, shape, 1);
  // 格 (0,0) 由两个横向半覆盖样本与一个纵向半覆盖行组成：
  // 精确 col0=0.5（权重 0.25）与高截尾 col1 区间 [0.65,1]（权重 0.25）。
  const corner = point(aligned.field, 0, 0);
  assert.equal(corner.kind, EvidenceKind.Bounds);
  assert.ok(Math.abs(corner.coverage - 0.5) < 1e-12);
  assert.ok(Math.abs(corner.low! - 0.575) < 1e-12, String(corner.low));
  assert.ok(Math.abs(corner.high! - 0.75) < 1e-12, String(corner.high));
  assert.ok(corner.reason & Reason.Saturated);
  // 格 (1,0) 混合截尾 col1 与精确 col2=0.6。
  const mixed = point(aligned.field, 1, 0);
  assert.equal(mixed.kind, EvidenceKind.Bounds);
  assert.ok(Math.abs(mixed.low! - 0.625) < 1e-12);
  assert.ok(Math.abs(mixed.high! - 0.8) < 1e-12);
  // 格 (2,0) 只有 col2 的四分之一交叠，仍是精确点，覆盖质量 0.25。
  const preciseEdge = point(aligned.field, 2, 0);
  assert.equal(preciseEdge.kind, EvidenceKind.Point);
  assert.ok(Math.abs(preciseEdge.value! - 0.6) < 1e-12);
  assert.ok(Math.abs(preciseEdge.coverage - 0.25) < 1e-12);
  // 格 (3,0) 无足迹 -> Gap 且无证据。
  const gap = point(aligned.field, 3, 0);
  assert.equal(gap.kind, EvidenceKind.None);
  assert.equal(gap.value, null);
  assert.ok(gap.reason & Reason.Gap);
});

for (const mode of BOUNDS_MODES) {
  test(`same bright scratch [${mode}] keeps subwindow evidence and final truth determination consistent`, () => {
    const scenario = buildBoundsScenario(mode);
    const params = MODE_PARAMETERS[mode];
    const result = inspect(scenario.setup, scenario.strip);
    assert.equal(result.report.intervalMode, true);
    // 三份材料确为同一条亮划痕。
    assert.deepEqual(scenario.strip.truth[0].x, [7, 8]);
    assert.deepEqual(scenario.strip.truth[0].y, [2, 5]);

    const consensus = cell(result, 'consensus', SCRATCH_WINDOW);
    const responseCells = cell(result, 'response:Bright', SCRATCH_WINDOW);
    assert.equal(consensus.length, 3);
    assert.deepEqual(consensus.map(c => c.dual), [params.expectedDual, params.expectedDual, params.expectedDual]);
    assert.deepEqual(responseCells.map(c => c.verdict), params.expectedVerdicts);
    for (const c of consensus) assert.equal(c.reason & params.expectedConsensusReason, params.expectedConsensusReason);

    const bright = result.report.responses.find(item => item.name === 'Bright')!;
    const mark = bright.measurement.marks.find(item => item.mark === 'BrightScratch')!;
    assert.equal(mark.status, params.expectedMarkStatus);

    if (mode === 'conflict') {
      assert.ok(consensus.every(c => c.kind === 'none' && c.value === null && (c.reason & 64)));
      assert.equal(bright.regions.length, 0);
      assert.equal(bright.pendingRegions.length, 0);
      assert.equal(mark.cellCounts?.conflict, 3);
      assert.equal(bright.measurement.conflicted, 1);
      assert.equal(result.report.opticalAgreement.disputed, 3);
      assert.equal(result.report.opticalAgreement.ambiguous, 0);
      // 子窗必冲突 -> 最终 conflicted，而不是 matched 或普通 missed。
      assert.equal(mark.status, 'conflicted');
    }

    if (mode === 'possible') {
      assert.ok(consensus.every(c => c.kind === 'bounds' && c.low !== null && c.high !== null && c.low < c.high));
      assert.ok(responseCells.every(c => c.verdict === 'possible' && (c.scoreLow ?? 0) < 3 && (c.scoreHigh ?? 0) >= 3));
      assert.equal(bright.regions.length, 0);
      assert.equal(bright.pendingRegions.length, 1);
      assert.deepEqual(bright.pendingRegions[0].bounds, { x: [7, 8], y: [2, 5] });
      assert.equal(bright.pendingRegions[0].id, 'Bright-pending-39');
      assert.equal(mark.status, 'pending');
      assert.equal(mark.cellCounts?.possible, 3);
      assert.equal(bright.measurement.pending, 1);
      assert.equal(result.report.opticalAgreement.ambiguous, 3);
      // 待判定区域也能通过 evidence 接口查看逐相机来源。
      const evidence = regionEvidence(result, 'Bright', 'Bright-pending-39');
      assert.equal(evidence.tier, 'pending');
      assert.deepEqual(evidence.overlap.dualCounts, { agree: 0, conflict: 0, ambiguous: 3, single: 0 });
      const direct = evidence.cameras.find(c => c.id === 'Direct')!;
      const oblique = evidence.cameras.find(c => c.id === 'Oblique')!;
      assert.equal(direct.boundsCells, 3);
      assert.equal(oblique.preciseCells, 3);
      assert.equal(evidence.provenance[0].cells[0].cameras.find(c => c.id === 'Direct')!.kind, 'bounds');
      assert.equal(evidence.provenance[0].cells[0].cameras.find(c => c.id === 'Oblique')!.kind, 'point');
    }

    if (mode === 'confirmed') {
      assert.ok(responseCells.every(c => (c.scoreLow ?? 0) >= 5));
      assert.equal(bright.regions.length, 1);
      assert.deepEqual(bright.regions[0].bounds, params.expectedConfirmedBounds);
      assert.equal(bright.regions[0].strongPixels, 3);
      assert.equal(mark.status, 'matched');
      assert.equal(mark.region, bright.regions[0].id);
      assert.ok((mark.overlap ?? 0) >= 0.8);
      assert.equal(bright.measurement.matched, 1);
      // 同一格里直射只给上下界、斜射给精确值，二者都可在子窗/证据中区分。
      const directCell = tile(result, 'camera:Direct', { left: 7, top: 2, width: 1, height: 1 }).rows[0][0];
      const obliqueCell = tile(result, 'camera:Oblique', { left: 7, top: 2, width: 1, height: 1 }).rows[0][0];
      assert.equal(directCell.kind, 'bounds');
      assert.equal(directCell.low, 0.68);
      assert.ok(Math.abs(directCell.high! - 0.72) < 1e-12);
      assert.equal(obliqueCell.kind, 'point');
      assert.equal(obliqueCell.value, 0.65);
      const evidence = regionEvidence(result, 'Bright', bright.regions[0].id);
      const provenance = evidence.provenance.flatMap(span => span.cells);
      assert.ok(provenance.every(c => c.consensus.dual === 'agree'));
      assert.equal(provenance[0].consensus.kind, 'bounds');
    }
  });
}

test('committed JSON materials parse through the public schema and reproduce the same verdicts', () => {
  for (const mode of BOUNDS_MODES) {
    const params = MODE_PARAMETERS[mode];
    const setup = readSetup(JSON.parse(readFileSync(new URL(`${mode}.setup.json`, materialsDir), 'utf8')));
    const strip = readStrip(JSON.parse(readFileSync(new URL(`${mode}.strip.json`, materialsDir), 'utf8')), setup);
    const result = inspect(setup, strip);
    const mark = result.report.responses.find(r => r.name === 'Bright')!.measurement.marks[0];
    assert.equal(mark.status, params.expectedMarkStatus, mode);
  }
});

function singlePathSetup(): Setup {
  return {
    id: 'Solo', width: 4, stride: 10, maximumRows: 4,
    cameras: [{
      id: 'SoloCam', view: 'direct', xOffset: 0, xPitch: 1, yOffset: 0,
      floor: 10, ceiling: 1500, trust: 1,
      columns: Array.from({ length: 4 }, () => ({ dark: 100, flat: 2100, variance: 1, enabled: true })),
      physical: { min: 0, max: 1.2 },
    }],
    background: { radius: 1, minimumPeers: 2, varianceFloor: 1e-6, trimFraction: 0.24 },
    fusion: { disagreement: 0.08, maximumWeight: 1e6, minimumCoverage: 0.5 },
    filters: [{ name: 'Bright', direction: 'bright', horizontal: [1], vertical: [1], minimumSupport: 0.5, weak: 3, strong: 5, minimumPixels: 1 }],
  };
}

function singlePathStrip(countAtScratch: number | null, hidden: number[] = []): Strip {
  return {
    id: 'SoloStrip', setup: 'Solo', firstTick: 100, rows: 2,
    scans: [{
      camera: 'SoloCam', exposure: 1,
      rows: [0, 1].map(y => ({
        tick: 100 + y * 10,
        counts: Array.from({ length: 4 }, (_, x) => (x === 2 && y === 1 && countAtScratch !== null ? countAtScratch : 1100)),
        hidden: y === 1 ? hidden : [],
      })),
    }],
    truth: [{ id: 'SoloMark', filter: 'Bright', x: [2, 3], y: [1, 2], minimumOverlap: 0.5 }],
  };
}

test('a single optical path distinguishes precise value, bounds only, and no evidence', () => {
  const window = { left: 2, top: 1, width: 1, height: 1 };
  // 精确值：量程内计数 1400 -> 0.65。
  const precise = inspect(singlePathSetup(), singlePathStrip(1400));
  const preciseCell = tile(precise, 'consensus', window).rows[0][0];
  assert.equal(preciseCell.kind, 'point');
  assert.equal(preciseCell.value, 0.65);
  assert.equal(preciseCell.dual, 'single');
  assert.equal(precise.report.responses[0].measurement.marks[0].status, 'matched');

  // 仅有边界：打满计数 -> [0.7, 1.2]，保守响应仍充分越线。
  const bounded = inspect(singlePathSetup(), singlePathStrip(65535));
  const boundedCell = tile(bounded, 'consensus', window).rows[0][0];
  assert.equal(boundedCell.kind, 'bounds');
  assert.equal(boundedCell.low, 0.7);
  assert.equal(boundedCell.high, 1.2);
  assert.equal(boundedCell.dual, 'single');
  const boundedResponse = tile(bounded, 'response:Bright', window).rows[0][0];
  assert.ok((boundedResponse.scoreLow ?? 0) >= 5);
  assert.equal(bounded.report.responses[0].measurement.marks[0].status, 'matched');
  assert.equal(bounded.report.responses[0].regions[0].tier, 'confirmed');

  // 全无证据：该格被遮挡，即使原始计数打满也不提供区间。
  const none = inspect(singlePathSetup(), singlePathStrip(65535, [2]));
  const noneCell = tile(none, 'consensus', window).rows[0][0];
  assert.equal(noneCell.kind, 'none');
  assert.equal(noneCell.value, null);
  assert.equal(noneCell.dual, 'none');
  assert.ok(noneCell.reason & 2);
  assert.equal(none.report.responses[0].measurement.marks[0].status, 'unobservable');
});

function darkBoundsSetup(): Setup {
  return {
    id: 'DarkBounds', width: 16, stride: 10, maximumRows: 20,
    cameras: ['Direct', 'Oblique'].map(id => ({
      id, view: id === 'Direct' ? 'direct' as const : 'oblique' as const,
      xOffset: 0, xPitch: 1, yOffset: 0,
      floor: 760, ceiling: 5100, trust: 1,
      columns: Array.from({ length: 16 }, () => ({ dark: 100, flat: 2100, variance: 1, enabled: true })),
      physical: { min: 0.28, max: 2 },
    })),
    background: { radius: 5, minimumPeers: 4, varianceFloor: 1e-6, trimFraction: 0.24 },
    fusion: { disagreement: 0.08, maximumWeight: 1e6, minimumCoverage: 0.5 },
    filters: [
      { name: 'Bright', direction: 'bright', horizontal: [1], vertical: [1], minimumSupport: 0.5, weak: 3, strong: 5, minimumPixels: 2 },
      { name: 'Dark', direction: 'dark', horizontal: [1], vertical: [1], minimumSupport: 0.5, weak: 3, strong: 5, minimumPixels: 2 },
    ],
  };
}

test('dark alarms consume low-end truncation intervals with reversed polarity', () => {
  const setup = darkBoundsSetup();
  const strip: Strip = {
    id: 'DarkBoundsStrip', setup: 'DarkBounds', firstTick: 100, rows: 10,
    scans: ['Direct', 'Oblique'].map(camera => ({
      camera, exposure: 1,
      rows: Array.from({ length: 10 }, (_, y) => ({
        tick: 100 + y * 10,
        counts: Array.from({ length: 16 }, (_, x) => (x === 11 && (y === 6 || y === 7) ? 0 : 1100)),
        hidden: [],
      })),
    })),
    truth: [{ id: 'DarkScratch', filter: 'Dark', x: [11, 12], y: [6, 8], minimumOverlap: 0.8 }],
  };
  const result = inspect(setup, strip);
  const window = { left: 11, top: 6, width: 1, height: 2 };
  const consensus = cell(result, 'consensus', window);
  const darkResponse = cell(result, 'response:Dark', window);
  assert.deepEqual(consensus.map(c => c.dual), ['agree', 'agree']);
  assert.ok(consensus.every(c => c.kind === 'bounds' && (c.reason & 4) === 4));
  // 暗极性下保守端点仍应远强于 strong=5。
  assert.ok(darkResponse.every(c => c.verdict === 'certain-strong' && (c.scoreLow ?? 0) >= 5));
  const dark = result.report.responses.find(r => r.name === 'Dark')!;
  assert.equal(dark.regions.length, 1);
  assert.deepEqual(dark.regions[0].bounds, { x: [11, 12], y: [6, 8] });
  assert.equal(dark.regions[0].strongPixels, 2);
  assert.equal(dark.measurement.marks[0].status, 'matched');
  assert.equal(dark.measurement.marks[0].region, 'Dark-107');
});

function backgroundPendingSetup(): Setup {
  const setup = singlePathSetup();
  setup.id = 'BgPending';
  setup.width = 7;
  setup.maximumRows = 4;
  setup.background = { radius: 3, minimumPeers: 4, varianceFloor: 1e-6, trimFraction: 0.24 };
  setup.filters = [{ name: 'Bright', direction: 'bright', horizontal: [1], vertical: [1], minimumSupport: 0.5, weak: 3, strong: 5, minimumPixels: 1 }];
  setup.cameras[0].id = 'Cam';
  setup.cameras[0].ceiling = 1900;
  setup.cameras[0].physical = { min: 0, max: 1.2 };
  setup.cameras[0].columns = Array.from({ length: 7 }, () => ({ dark: 100, flat: 2100, variance: 1, enabled: true }));
  return setup;
}

function backgroundPendingStrip(preciseNeighbors: boolean): Strip {
  return {
    id: 'BgPendingStrip', setup: 'BgPending', firstTick: 100, rows: 1,
    scans: [{
      camera: 'Cam', exposure: 1,
      rows: [{
        tick: 100,
        counts: Array.from({ length: 7 }, (_, x) => {
          if (x === 3) return 6000; // 中心高下界区间 [0.9,1.2]
          return preciseNeighbors ? 1100 : 6000; // 邻格要么精确背景，要么同样只有边界
        }),
        hidden: [],
      }],
    }],
    truth: [{ id: 'CenterMark', filter: 'Bright', x: [3, 4], y: [0, 1], minimumOverlap: 0.5 }],
  };
}

test('background needs precise neighbor basis; a high lower bound alone stays pending', () => {
  // 所有邻格都只是区间贡献 -> 没有精确背景依据。
  const pending = inspect(backgroundPendingSetup(), backgroundPendingStrip(false));
  const window = { left: 3, top: 0, width: 1, height: 1 };
  const consensusCell = tile(pending, 'consensus', window).rows[0][0];
  assert.equal(consensusCell.kind, 'bounds');
  assert.ok(Math.abs(consensusCell.low! - 0.9) < 1e-12); // 很高的下界仍保留
  const responseCell = tile(pending, 'response:Bright', window).rows[0][0];
  assert.equal(responseCell.verdict, 'unknown');
  assert.ok(responseCell.reason & ReasonBackground);
  const bright = pending.report.responses[0];
  assert.equal(bright.regions.length, 0);
  assert.equal(bright.pendingRegions.length, 0);
  const mark = bright.measurement.marks[0];
  assert.equal(mark.status, 'pending');
  assert.equal(mark.cellCounts?.backgroundPending, 1);

  // 对照：同样的中心高下界，但邻格提供 6 个精确背景 -> 保守响应充分越线并证实。
  const confirmed = inspect(backgroundPendingSetup(), backgroundPendingStrip(true));
  const confirmedResponse = tile(confirmed, 'response:Bright', window).rows[0][0];
  assert.equal(confirmedResponse.verdict, 'certain-strong');
  assert.ok((confirmedResponse.scoreLow ?? 0) >= 5);
  const bright2 = confirmed.report.responses[0];
  assert.equal(bright2.regions.length, 1);
  assert.equal(bright2.measurement.marks[0].status, 'matched');
});

test('legacy calibration and no-truncation materials keep the old determination path', () => {
  const legacy = readSetup(configuration());
  assert.equal(legacy.cameras[0].physical, undefined);
  const { setup, strip } = sample();
  const result = inspect(setup, strip);
  assert.equal(result.report.intervalMode, false);
  const [bright, dark] = result.report.responses;
  assert.deepEqual(bright.measurement.marks.map(m => m.status), ['matched', 'unobservable']);
  assert.deepEqual(dark.measurement.marks.map(m => m.status), ['matched']);
  assert.equal(bright.measurement.pending, 0);
  assert.equal(bright.measurement.conflicted, 0);
  // 老材料的精确子窗仍然给出数值与 point 种类。
  const directScratch = tile(result, 'camera:Direct', { left: 7, top: 2, width: 1, height: 1 }).rows[0][0];
  assert.equal(directScratch.kind, 'point');
  assert.equal(directScratch.value, 0.7);
  // 报告可稳定序列化（重放指纹的基础）。
  assert.equal(typeof JSON.stringify(result.report), 'string');
});

test('setup parser accepts the canonical physical bounds and rejects inverted declarations', () => {
  const raw = configuration();
  (raw.cameras[0] as unknown as Record<string, unknown>).physical = { min: 0, max: 1.5 };
  const parsed = readSetup(raw);
  assert.deepEqual(parsed.cameras[0].physical, { min: 0, max: 1.5 });
  assert.throws(() => readSetup({
    ...raw,
    cameras: [
      { ...raw.cameras[0], physical: { min: 2, max: 1 } },
      ...raw.cameras.slice(1),
    ],
  }), /上界必须大于下界/);
  // 扁平别名 physicalMax/physicalMin 也可被新标定使用。
  const alias = readSetup({
    ...raw,
    cameras: [
      { ...raw.cameras[0], physicalMax: 1.2, physicalMin: 0 },
      raw.cameras[1],
    ],
  });
  assert.deepEqual(alias.cameras[0].physical, { min: 0, max: 1.2 });
});
