import { identifier, InputError } from './contract.js';
import type { Field } from './field.js';
import { Reason } from './field.js';
import type { Inspection } from './inspect.js';
import type { Region, Span } from './regions.js';
import { DualCode, dualName, kindName } from './interval.js';

interface Pending {
  count: number;
  usable: number;
  mask: number;
  numerator: number;
  weight: number;
  saturated: number;
  excluded: number;
  disputed: number;
  contributed: number;
  preciseCells: number;
  boundsCells: number;
  lowSum: number;
  highSum: number;
  boundWeight: number;
}

function empty(): Pending {
  return {
    count: 0, usable: 0, mask: 0, numerator: 0, weight: 0,
    saturated: 0, excluded: 0, disputed: 0, contributed: 0,
    preciseCells: 0, boundsCells: 0, lowSum: 0, highSum: 0, boundWeight: 0,
  };
}

function accumulate(stats: Pending, field: Field, i: number, finalMask: number, cameraBit: number) {
  stats.count++;
  const reason = field.reason[i];
  if (reason & Reason.Saturated) stats.saturated++;
  if (reason & (Reason.Disabled | Reason.Hidden)) stats.excluded++;
  if (reason & Reason.Disagreement) stats.disputed++;
  if (!field.available[i]) return;
  stats.usable++;
  const coverage = field.coverage[i];
  stats.weight += coverage;
  stats.numerator += coverage * field.values[i];
  stats.mask |= field.cameras[i];
  if (finalMask & cameraBit) stats.contributed++;
  if (field.kind[i] === 2) {
    stats.boundsCells++;
    stats.boundWeight += coverage;
    stats.lowSum += coverage * field.low[i];
    stats.highSum += coverage * field.high[i];
  } else if (field.kind[i] === 1) {
    stats.preciseCells++;
  }
}

function summarize(stats: Pending) {
  return {
    pixels: stats.count,
    available: stats.usable,
    cameraMask: stats.mask,
    meanIntensity: stats.weight ? stats.numerator / stats.weight : null,
    meanCoverage: stats.count ? stats.weight / stats.count : null,
    preciseCells: stats.preciseCells,
    boundsCells: stats.boundsCells,
    intervalLow: stats.boundWeight ? stats.lowSum / stats.boundWeight : null,
    intervalHigh: stats.boundWeight ? stats.highSum / stats.boundWeight : null,
    clippedHigh: stats.saturated,
    excluded: stats.excluded,
    disputed: stats.disputed,
    contributed: stats.contributed,
  };
}

function sensorEvidence(sensor: Field | undefined, consensus: Field, spans: Span[], bit: number) {
  const overall = empty();
  const rows = [];
  for (const span of spans) {
    const detail = empty();
    for (let x = span.start; x < span.end; x++) {
      const i = span.row * consensus.width + x;
      if (sensor) {
        const accepted = consensus.available[i] ? consensus.cameras[i] : 0;
        accumulate(overall, sensor, i, accepted, bit);
        accumulate(detail, sensor, i, accepted, bit);
      } else {
        overall.count++;
        detail.count++;
      }
    }
    rows.push({ row: span.row, start: span.start, end: span.end, ...summarize(detail) });
  }
  return { present: Boolean(sensor), ...summarize(overall), spans: rows };
}

function differenceWithin(spans: Span[], direct: Field, oblique: Field, consensus: Field, dual?: Uint8Array) {
  let paired = 0;
  let signed = 0;
  let square = 0;
  let disputed = 0;
  const dualCounts = { agree: 0, conflict: 0, ambiguous: 0, single: 0 };
  let peak: { x: number; y: number; delta: number } | null = null;
  for (const span of spans) {
    for (let x = span.start; x < span.end; x++) {
      const i = span.row * direct.width + x;
      const code = dual?.[i];
      if (code === DualCode.Agree) dualCounts.agree++;
      else if (code === DualCode.Conflict) dualCounts.conflict++;
      else if (code === DualCode.Ambiguous) dualCounts.ambiguous++;
      else if (code === DualCode.Single) dualCounts.single++;
      if (!direct.available[i] || !oblique.available[i]) continue;
      const delta = direct.values[i] - oblique.values[i];
      if (consensus.reason[i] & Reason.Disagreement) disputed++;
      paired++;
      signed += delta;
      square += delta * delta;
      if (peak === null || Math.abs(delta) > Math.abs(peak.delta)) {
        peak = { x, y: span.row, delta };
      }
    }
  }
  return {
    paired, disputed, peak, dualCounts,
    average: paired ? signed / paired : null,
    rms: paired ? Math.sqrt(square / paired) : null,
  };
}

function cellSummary(field: Field | undefined, i: number) {
  if (!field) return { present: false, kind: 'none' as const, value: null, low: null, high: null, reason: 0, coverage: 0 };
  return {
    present: true,
    kind: kindName(field.available[i] ? field.kind[i] : 0),
    value: field.available[i] ? field.values[i] : null,
    low: field.available[i] ? field.low[i] : null,
    high: field.available[i] ? field.high[i] : null,
    reason: field.reason[i],
    coverage: field.coverage[i],
  };
}

function cellProvenance(result: Inspection, region: Region) {
  const consensus = result.stages.get('consensus')!.field;
  const dual = result.stages.get('consensus')?.dual;
  const cameraStages = result.report.cameraBits.map(({ id }) => ({
    id, field: result.stages.get('camera:' + id)?.field,
  }));
  return region.spans.map(span => ({
    row: span.row,
    start: span.start,
    end: span.end,
    cells: Array.from({ length: span.end - span.start }, (_, offset) => {
      const x = span.start + offset;
      const i = span.row * consensus.width + x;
      return {
        x,
        consensus: {
          ...cellSummary(consensus, i),
          dual: dual ? dualName(dual[i]) : null,
        },
        cameras: cameraStages.map(({ id, field }) => ({ id, ...cellSummary(field, i) })),
      };
    }),
  }));
}

export function regionEvidence(result: Inspection, filterValue: unknown, regionValue: unknown) {
  const filter = identifier(filterValue, 'filter');
  if (typeof regionValue !== 'string' || !/^[-A-Za-z0-9_]{3,80}$/.test(regionValue)) {
    throw new InputError('region', '区域标识无效');
  }
  const group = result.report.responses.find(item => item.name === filter);
  const region: Region | undefined = group?.regions.find(item => item.id === regionValue)
    ?? group?.pendingRegions.find(item => item.id === regionValue);
  if (!region) throw new InputError('region', '当前记录没有这个响应区域');
  const consensus = result.stages.get('consensus')!.field;
  const direct = result.stages.get('direct')!.field;
  const oblique = result.stages.get('oblique')!.field;
  const dual = result.stages.get('consensus')?.dual;
  const overlap = differenceWithin(region.spans, direct, oblique, consensus, dual);
  const cameras = result.report.cameraBits.map(({ id, view, bit }) => ({
    id,
    view,
    bit,
    ...sensorEvidence(result.stages.get('camera:' + id)?.field, consensus, region.spans, bit),
  }));
  const { firstTick, stride } = result.report.grid;
  return {
    region,
    tier: region.tier,
    cameras,
    overlap,
    provenance: cellProvenance(result, region),
    firstTick: firstTick + region.bounds.y[0] * stride,
    endTick: firstTick + region.bounds.y[1] * stride,
  };
}
