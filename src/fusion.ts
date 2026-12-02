import type { Setup, View, Strip } from './contract.js';
import { createField, Reason, writeIntervalSample, writeSample } from './field.js';
import type { Field, ViewField } from './field.js';
import { EvidenceKind, DualCode, comparePaths } from './interval.js';
import type { Registered } from './projection.js';

export interface Fused {
  views: Record<View, ViewField>;
  consensus: Field;
  conflicting: number;
  ambiguous: number;
  paired: number;
  /** 每格双光路判定：DualCode；单路为 Single，两路皆无为 None。 */
  dual: Uint8Array;
}

function fuseView(registered: Registered[], setup: Setup, strip: Strip, view: View): ViewField {
  const output = createField(setup.width, strip.rows);
  const paired = new Uint8Array(output.values.length);
  for (let i = 0; i < output.values.length; i++) {
    let coverage = 0;
    let weight = 0;
    let weighted = 0;
    let lowWeighted = 0;
    let highWeighted = 0;
    let variance = 0;
    let reasons = 0;
    let cameraMask = 0;
    let contributing = 0;
    let anyBounds = false;
    for (const sensor of registered) {
      const data = sensor.field;
      reasons |= data.reason[i];
      if (!data.available[i]) continue;
      const rawWeight = sensor.trust * data.coverage[i] / data.variance[i];
      const w = Math.min(setup.fusion.maximumWeight, rawWeight);
      weight += w;
      weighted += w * data.values[i];
      lowWeighted += w * data.low[i];
      highWeighted += w * data.high[i];
      variance += w * w * data.variance[i];
      coverage = Math.max(coverage, data.coverage[i]);
      cameraMask |= data.cameras[i];
      contributing++;
      if (data.kind[i] === EvidenceKind.Bounds) anyBounds = true;
    }
    if (coverage + 1e-12 < setup.fusion.minimumCoverage || weight === 0) {
      output.reason[i] = reasons | (weight > 0 ? Reason.Coverage : Reason.Gap);
      output.coverage[i] = coverage;
      continue;
    }
    if (anyBounds) {
      writeIntervalSample(output, i, lowWeighted / weight, highWeighted / weight,
        variance / (weight * weight), coverage, cameraMask, reasons);
    } else {
      writeSample(output, i, weighted / weight, variance / (weight * weight),
        coverage, cameraMask, reasons);
    }
    paired[i] = Number(contributing >= 2);
  }
  return { ...output, view, paired };
}

function take(output: Field, source: Field, i: number, reason: number) {
  if (source.kind[i] === EvidenceKind.Bounds) {
    writeIntervalSample(output, i, source.low[i], source.high[i], source.variance[i],
      source.coverage[i], source.cameras[i], reason);
  } else {
    writeSample(output, i, source.values[i], source.variance[i], source.coverage[i],
      source.cameras[i], reason);
  }
}

export function fuse(registered: Registered[], setup: Setup, strip: Strip): Fused {
  const direct = fuseView(registered.filter(sensor => sensor.view === 'direct'), setup, strip, 'direct');
  const oblique = fuseView(registered.filter(sensor => sensor.view === 'oblique'), setup, strip, 'oblique');
  const consensus = createField(setup.width, strip.rows);
  const dual = new Uint8Array(consensus.values.length);
  let conflicting = 0;
  let ambiguous = 0;
  let paired = 0;
  for (let i = 0; i < consensus.values.length; i++) {
    const first = direct.available[i] === 1;
    const second = oblique.available[i] === 1;
    const reason = direct.reason[i] | oblique.reason[i];
    if (first && second) {
      // 用两路各自的保守区间求强度差的全部可能组合。
      const deltaLow = direct.low[i] - oblique.high[i];
      const deltaHigh = direct.high[i] - oblique.low[i];
      const verdict = comparePaths(deltaLow, deltaHigh, setup.fusion.disagreement);
      dual[i] = verdict;
      if (verdict === DualCode.Conflict) {
        consensus.reason[i] = reason | Reason.Disagreement;
        consensus.coverage[i] = Math.max(direct.coverage[i], oblique.coverage[i]);
        consensus.cameras[i] = direct.cameras[i] | oblique.cameras[i];
        conflicting++;
        continue;
      }
      paired++;
      const consensusLow = 0.5 * (direct.low[i] + oblique.low[i]);
      const consensusHigh = 0.5 * (direct.high[i] + oblique.high[i]);
      const precise = direct.kind[i] === EvidenceKind.Point && oblique.kind[i] === EvidenceKind.Point;
      const cellReason = verdict === DualCode.Ambiguous ? reason | Reason.Ambiguous : reason;
      if (precise) {
        writeSample(consensus, i, 0.5 * (direct.values[i] + oblique.values[i]),
          0.25 * (direct.variance[i] + oblique.variance[i]),
          Math.min(direct.coverage[i], oblique.coverage[i]),
          direct.cameras[i] | oblique.cameras[i], cellReason);
      } else {
        writeIntervalSample(consensus, i, consensusLow, consensusHigh,
          0.25 * (direct.variance[i] + oblique.variance[i]),
          Math.min(direct.coverage[i], oblique.coverage[i]),
          direct.cameras[i] | oblique.cameras[i], cellReason, false);
      }
      if (verdict === DualCode.Ambiguous) ambiguous++;
    } else if (first || second) {
      dual[i] = DualCode.Single;
      take(consensus, first ? direct : oblique, i, reason);
    } else {
      consensus.reason[i] = reason;
      consensus.coverage[i] = Math.max(direct.coverage[i], oblique.coverage[i]);
    }
  }
  return { views: { direct, oblique }, consensus, conflicting, ambiguous, paired, dual };
}
