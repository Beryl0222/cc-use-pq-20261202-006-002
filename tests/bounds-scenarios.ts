// 同一条亮划痕（相同物理网格、相同真值矩形）的三种合成材料：
//   conflict   直射打满区间与斜射精确值在所有组合下都超出容限（两路必冲突）；
//   possible   直射打满给出很宽的保守区间，容限边界被跨过（仍有可能相容）；
//   confirmed  两路证据一致，且保守响应足以越过强阈值（充分证据越线）。
// 三份材料都使用声明了 physical 物理强度界的新标定；直射在划痕三行上计数打满，
// 斜射始终是量程内的精确读数。

import type { Setup, Strip, TruthMark } from '../src/contract.js';
import type { MarkStatus } from '../src/metrics.js';
import type { DualVerdictName, VerdictName } from '../src/interval.js';
import type { Region } from '../src/regions.js';

export type ScenarioMode = 'conflict' | 'possible' | 'confirmed';

export const BOUNDS_MODES: readonly ScenarioMode[] = ['conflict', 'possible', 'confirmed'];

export const SCENARIO_WIDTH = 16;
export const SCENARIO_ROWS = 10;
export const FIRST_TICK = 100;
export const STRIDE = 10;
/** 同一条亮划痕：横向第 7 格 [7,8)，纵向第 2..4 格 [120,150)。 */
export const SCRATCH_X: [number, number] = [7, 8];
export const SCRATCH_Y: [number, number] = [2, 5];
export const SCRATCH_ROWS = [2, 3, 4] as const;

const DARK = 100;
const FLAT = 2100;
const EXPOSURE = 1;
const DENOMINATOR = (FLAT - DARK) * EXPOSURE; // 2000

interface ModeParameters {
  setupId: string;
  stripId: string;
  /** 直射相机读出上限（计数 >= 此值即打满截尾）。 */
  directCeiling: number;
  /** 新标定为直射计数器声明的物理强度上界。 */
  directPhysicalMax: number;
  /** 斜射在划痕上的量程内精确计数。 */
  obliqueScratchCount: number;
  /** 双路强度差容限（setup.fusion.disagreement）。 */
  tolerance: number;
  expectedDual: DualVerdictName;
  expectedVerdicts: VerdictName[];
  expectedMarkStatus: MarkStatus;
  expectedConfirmedBounds: Region['bounds'] | null;
  expectedPendingCount: number;
  /** 划痕格共识原因位的预期组合（含直射饱和位 8）。 */
  expectedConsensusReason: number;
}

export const MODE_PARAMETERS: Record<ScenarioMode, ModeParameters> = {
  conflict: {
    setupId: 'BoundsConflict',
    stripId: 'BoundsStripConflict',
    // 上限计数映射强度 (1900-100)/2000 = 0.90；物理上界 1.10。
    directCeiling: 1900,
    directPhysicalMax: 1.1,
    // 斜射 1400 -> 0.65；差区间 [0.25, 0.45]，全部 > 容限 0.08。
    obliqueScratchCount: 1400,
    tolerance: 0.08,
    expectedDual: 'conflict',
    expectedVerdicts: ['unknown', 'unknown', 'unknown'],
    expectedMarkStatus: 'conflicted',
    expectedConfirmedBounds: null,
    expectedPendingCount: 0,
    expectedConsensusReason: 8 | 64,
  },
  possible: {
    setupId: 'BoundsPossible',
    stripId: 'BoundsStripPossible',
    // 上限计数映射强度 (1150-100)/2000 = 0.525；物理上界 1.20 给出宽区间。
    directCeiling: 1150,
    directPhysicalMax: 1.2,
    // 斜射 1100 -> 0.50；差区间 [0.025, 0.70] 跨过 ±0.08，两种解释都可能。
    obliqueScratchCount: 1100,
    tolerance: 0.08,
    expectedDual: 'ambiguous',
    expectedVerdicts: ['possible', 'possible', 'possible'],
    expectedMarkStatus: 'pending',
    expectedConfirmedBounds: null,
    expectedPendingCount: 1,
    expectedConsensusReason: 8 | 512,
  },
  confirmed: {
    setupId: 'BoundsConfirmed',
    stripId: 'BoundsStripConfirmed',
    // 上限计数映射强度 (1460-100)/2000 = 0.68；物理上界 0.72 闭成紧区间。
    directCeiling: 1460,
    directPhysicalMax: 0.72,
    // 斜射 1400 -> 0.65；差区间 [0.03, 0.07] 全部落在 ±0.08 内。
    obliqueScratchCount: 1400,
    tolerance: 0.08,
    expectedDual: 'agree',
    expectedVerdicts: ['certain-strong', 'certain-strong', 'certain-strong'],
    expectedMarkStatus: 'matched',
    expectedConfirmedBounds: { x: [7, 8], y: [2, 5] },
    expectedPendingCount: 0,
    expectedConsensusReason: 8,
  },
};

function columns(width: number) {
  return Array.from({ length: width }, () => ({
    dark: DARK, flat: FLAT, variance: 1, enabled: true,
  }));
}

export function buildBoundsSetup(mode: ScenarioMode): Setup {
  const p = MODE_PARAMETERS[mode];
  return {
    id: p.setupId,
    width: SCENARIO_WIDTH,
    stride: STRIDE,
    maximumRows: 20,
    cameras: [
      {
        id: 'Direct', view: 'direct', xOffset: 0, xPitch: 1, yOffset: 0,
        floor: 10, ceiling: p.directCeiling, trust: 1,
        columns: columns(SCENARIO_WIDTH),
        physical: { min: 0, max: p.directPhysicalMax },
      },
      {
        id: 'Oblique', view: 'oblique', xOffset: 0, xPitch: 1, yOffset: 0,
        floor: 10, ceiling: 5100, trust: 1,
        columns: columns(SCENARIO_WIDTH),
        physical: { min: 0, max: 2 },
      },
    ],
    background: { radius: 5, minimumPeers: 4, varianceFloor: 1e-6, trimFraction: 0.24 },
    fusion: { disagreement: p.tolerance, maximumWeight: 1e6, minimumCoverage: 0.5 },
    filters: [
      {
        name: 'Bright', direction: 'bright', horizontal: [1], vertical: [1],
        minimumSupport: 0.5, weak: 3, strong: 5, minimumPixels: 2,
      },
      {
        name: 'Dark', direction: 'dark', horizontal: [1], vertical: [1],
        minimumSupport: 0.5, weak: 3, strong: 5, minimumPixels: 2,
      },
    ],
  };
}

export function buildBoundsTruth(): TruthMark[] {
  return [
    { id: 'BrightScratch', filter: 'Bright', x: [...SCRATCH_X] as [number, number], y: [...SCRATCH_Y] as [number, number], minimumOverlap: 0.8 },
  ];
}

export function buildBoundsStrip(mode: ScenarioMode): Strip {
  const p = MODE_PARAMETERS[mode];
  const rows = Array.from({ length: SCENARIO_ROWS }, (_, y) => ({
    tick: FIRST_TICK + y * STRIDE,
    counts: Array.from({ length: SCENARIO_WIDTH }, (_, x) => {
      if (x === SCRATCH_X[0] && SCRATCH_ROWS.includes(y as 2 | 3 | 4)) {
        return 65535; // 直射计数器打满，真实光强只知道超过上限计数对应的下界
      }
      return 1100;
    }),
    hidden: [] as number[],
  }));
  const obliqueRows = Array.from({ length: SCENARIO_ROWS }, (_, y) => ({
    tick: FIRST_TICK + y * STRIDE,
    counts: Array.from({ length: SCENARIO_WIDTH }, (_, x) => {
      if (x === SCRATCH_X[0] && SCRATCH_ROWS.includes(y as 2 | 3 | 4)) {
        return p.obliqueScratchCount;
      }
      return 1100;
    }),
    hidden: [] as number[],
  }));
  return {
    id: p.stripId,
    setup: p.setupId,
    firstTick: FIRST_TICK,
    rows: SCENARIO_ROWS,
    scans: [
      { camera: 'Direct', exposure: EXPOSURE, rows },
      { camera: 'Oblique', exposure: EXPOSURE, rows: obliqueRows },
    ],
    truth: buildBoundsTruth(),
  };
}

export interface BoundsScenario {
  mode: ScenarioMode;
  setup: Setup;
  strip: Strip;
  params: ModeParameters;
}

export function buildBoundsScenario(mode: ScenarioMode): BoundsScenario {
  return { mode, setup: buildBoundsSetup(mode), strip: buildBoundsStrip(mode), params: MODE_PARAMETERS[mode] };
}

/** 划痕子窗（x=7，y=2..4）的窗口描述。 */
export const SCRATCH_WINDOW = { left: SCRATCH_X[0], top: SCRATCH_Y[0], width: 1, height: SCRATCH_Y[1] - SCRATCH_Y[0] } as const;

export { DENOMINATOR };
