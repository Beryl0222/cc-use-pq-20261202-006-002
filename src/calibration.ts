import type { Camera, CameraScan } from './contract.js';
import { InputError } from './contract.js';
import { Reason } from './field.js';
import { EvidenceKind, intervalInverted } from './interval.js';

export interface CorrectedRow {
  start: number;
  values: Float64Array;
  variance: Float64Array;
  reason: Uint16Array;
  low: Float64Array;
  high: Float64Array;
  kind: Uint8Array;
}

export interface CalibrationStats {
  input: number;
  usable: number;
  disabled: number;
  hidden: number;
  clippedLow: number;
  clippedHigh: number;
}

export interface CalibratedScan {
  camera: Camera;
  rows: CorrectedRow[];
  stats: CalibrationStats;
}

function intensityAt(rawCount: number, dark: number, denominator: number): number {
  return (rawCount - dark) / denominator;
}

export function calibrate(camera: Camera, scan: CameraScan): CalibratedScan {
  if (camera.id !== scan.camera) {
    throw new RangeError('相机标识与标定不一致');
  }
  const width = camera.columns.length;
  const stats: CalibrationStats = {
    input: width * scan.rows.length,
    usable: 0,
    disabled: 0,
    hidden: 0,
    clippedLow: 0,
    clippedHigh: 0,
  };
  const scale = camera.columns.map(column => (column.flat - column.dark) * scan.exposure);
  const physical = camera.physical;
  const rows = scan.rows.map(row => {
    const corrected: CorrectedRow = {
      start: row.tick + camera.yOffset,
      values: new Float64Array(width),
      variance: new Float64Array(width),
      reason: new Uint16Array(width),
      low: new Float64Array(width),
      high: new Float64Array(width),
      kind: new Uint8Array(width),
    };
    const hidden = new Set(row.hidden);
    for (let i = 0; i < width; i++) {
      const raw = row.counts[i];
      const column = camera.columns[i];
      if (!column.enabled) {
        stats.disabled++;
        corrected.reason[i] |= Reason.Disabled;
      }
      if (hidden.has(i)) {
        stats.hidden++;
        corrected.reason[i] |= Reason.Hidden;
      }
      if (raw <= camera.floor) {
        stats.clippedLow++;
        corrected.reason[i] |= Reason.TooDark;
      }
      if (raw >= camera.ceiling) {
        stats.clippedHigh++;
        corrected.reason[i] |= Reason.Saturated;
      }
      const cause = corrected.reason[i];
      // 遮挡或停用是无证据：即使计数同时触到读出上下限，也绝不构造区间。
      if (cause & (Reason.Disabled | Reason.Hidden)) continue;
      const denominator = scale[i];
      const clippedLow = (cause & Reason.TooDark) !== 0;
      const clippedHigh = (cause & Reason.Saturated) !== 0;
      if (physical && (clippedLow !== clippedHigh)) {
        // 新标定：单端截尾翻译为保守区间；两端同时触线（正常输入不可能）仍无证据。
        const limitCount = clippedHigh ? camera.ceiling : camera.floor;
        const limitIntensity = intensityAt(limitCount, column.dark, denominator);
        const low = clippedHigh ? limitIntensity : physical.min;
        const high = clippedHigh ? physical.max : limitIntensity;
        if (intervalInverted(low, high)) {
          throw new InputError(
            'camera.' + camera.id + '.physical',
            '物理强度界与读出截尾映射矛盾，区间为空，请核对新标定',
          );
        }
        corrected.low[i] = low;
        corrected.high[i] = high;
        corrected.values[i] = (low + high) / 2;
        corrected.variance[i] =
          (column.variance + Math.max(limitCount - column.dark, 0)) / (denominator * denominator);
        corrected.kind[i] = EvidenceKind.Bounds;
        stats.usable++;
        continue;
      }
      if (cause) {
        // 老标定用法（或未声明物理界的相机）：截尾计数保留原因位但不参与计算。
        continue;
      }
      const difference = raw - column.dark;
      corrected.values[i] = difference / denominator;
      corrected.low[i] = corrected.values[i];
      corrected.high[i] = corrected.values[i];
      corrected.variance[i] = (column.variance + Math.max(difference, 0)) / (denominator * denominator);
      corrected.kind[i] = EvidenceKind.Point;
      stats.usable++;
    }
    return corrected;
  });
  return { camera, rows, stats };
}
