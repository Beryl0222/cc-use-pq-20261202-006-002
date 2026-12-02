import type { View } from './contract.js';
import { EvidenceKind } from './interval.js';

export const enum Reason {
  Disabled = 1,
  Hidden = 2,
  TooDark = 4,
  Saturated = 8,
  Gap = 16,
  Coverage = 32,
  Disagreement = 64,
  Background = 128,
  Filter = 256,
  Ambiguous = 512,
}

export interface Shape {
  width: number;
  rows: number;
}

export interface Field extends Shape {
  values: Float64Array;
  variance: Float64Array;
  coverage: Float64Array;
  available: Uint8Array;
  reason: Uint16Array;
  cameras: Uint16Array;
  /** 保守强度区间端点；精确格 low=high=values。 */
  low: Float64Array;
  high: Float64Array;
  /** EvidenceKind：0 无证据、1 精确值、2 仅上下界。 */
  kind: Uint8Array;
}

export interface ViewField extends Field {
  view: View;
  paired: Uint8Array;
}

export function createField(width: number, rows: number): Field {
  const length = width * rows;
  return {
    width,
    rows,
    values: new Float64Array(length),
    variance: new Float64Array(length),
    coverage: new Float64Array(length),
    available: new Uint8Array(length),
    reason: new Uint16Array(length),
    cameras: new Uint16Array(length),
    low: new Float64Array(length),
    high: new Float64Array(length),
    kind: new Uint8Array(length),
  };
}

export function writeSample(
  field: Field, index: number, value: number, variance: number,
  coverage: number, cameras: number, reason = 0,
): void {
  field.values[index] = value;
  field.variance[index] = variance;
  field.coverage[index] = coverage;
  field.cameras[index] = cameras;
  field.reason[index] = reason;
  field.available[index] = 1;
  field.low[index] = value;
  field.high[index] = value;
  field.kind[index] = EvidenceKind.Point;
}

/**
 * 写入一个带保守区间的格子。precise 为真时退化为精确值；
 * 否则 values 保存区间中点作为旧式消费者的代表值，权威证据是 low/high。
 */
export function writeIntervalSample(
  field: Field, index: number, low: number, high: number, variance: number,
  coverage: number, cameras: number, reason = 0, precise = false,
): void {
  field.low[index] = low;
  field.high[index] = high;
  field.values[index] = precise ? low : (low + high) / 2;
  field.variance[index] = variance;
  field.coverage[index] = coverage;
  field.cameras[index] = cameras;
  field.reason[index] = reason;
  field.available[index] = 1;
  field.kind[index] = precise || low === high ? EvidenceKind.Point : EvidenceKind.Bounds;
}

export interface Point {
  x: number;
  y: number;
  value: number | null;
  variance: number | null;
  coverage: number;
  cameraMask: number;
  reason: number;
  kind: EvidenceKind;
  low: number | null;
  high: number | null;
}

export function point(field: Field, x: number, y: number): Point {
  if (!Number.isInteger(x) || x < 0 || x >= field.width ||
      !Number.isInteger(y) || y < 0 || y >= field.rows) {
    throw new RangeError('网格位置超出范围');
  }
  const i = y * field.width + x;
  return {
    x,
    y,
    value: field.available[i] ? field.values[i] : null,
    variance: field.available[i] ? field.variance[i] : null,
    coverage: field.coverage[i],
    cameraMask: field.cameras[i],
    reason: field.reason[i],
    kind: field.available[i] ? field.kind[i] : EvidenceKind.None,
    low: field.available[i] ? field.low[i] : null,
    high: field.available[i] ? field.high[i] : null,
  };
}

export interface FieldSummary {
  total: number;
  available: number;
  fraction: number;
  meanCoverage: number;
  precise: number;
  bounded: number;
  reasonCounts: Record<string, number>;
}

const flags: [string, Reason][] = [
  ['disabled', Reason.Disabled],
  ['hidden', Reason.Hidden],
  ['tooDark', Reason.TooDark],
  ['saturated', Reason.Saturated],
  ['gap', Reason.Gap],
  ['coverage', Reason.Coverage],
  ['disagreement', Reason.Disagreement],
  ['background', Reason.Background],
  ['filter', Reason.Filter],
  ['ambiguous', Reason.Ambiguous],
];

export function summarize(field: Field): FieldSummary {
  const total = field.values.length;
  const reasonCounts = Object.fromEntries(flags.map(([name]) => [name, 0]));
  let available = 0;
  let coverage = 0;
  let precise = 0;
  let bounded = 0;
  for (let i = 0; i < total; i++) {
    available += field.available[i];
    coverage += field.coverage[i];
    if (field.available[i]) {
      if (field.kind[i] === EvidenceKind.Bounds) bounded++;
      else if (field.kind[i] === EvidenceKind.Point) precise++;
    }
    for (const [name, flag] of flags) {
      if (field.reason[i] & flag) reasonCounts[name]++;
    }
  }
  return {
    total,
    available,
    fraction: available / total,
    meanCoverage: coverage / total,
    precise,
    bounded,
    reasonCounts,
  };
}
