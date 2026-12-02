import type { Setup } from './contract.js';
import { createField, Reason, writeIntervalSample, writeSample } from './field.js';
import type { Field } from './field.js';
import { EvidenceKind } from './interval.js';

interface Peer {
  value: number;
  variance: number;
  coverage: number;
}

export interface Fit {
  level: number;
  noise: number;
  count: number;
  coverage: number;
}

export function fitBackground(peers: Peer[], settings: Setup['background']): Fit | undefined {
  if (peers.length < settings.minimumPeers) return;
  peers.sort((a, b) => a.value - b.value);
  const limit = Math.min(
    Math.floor(peers.length * settings.trimFraction),
    Math.floor((peers.length - settings.minimumPeers) / 2),
  );
  let numerator = 0;
  let weight = 0;
  let noiseNumerator = 0;
  for (let j = limit; j < peers.length - limit; j++) {
    const peer = peers[j];
    numerator += peer.value * peer.coverage;
    noiseNumerator += peer.variance * peer.coverage ** 2;
    weight += peer.coverage;
  }
  if (weight === 0) return;
  const average = numerator / weight;
  let spread = 0;
  for (let j = limit; j < peers.length - limit; j++) {
    const peer = peers[j];
    spread += peer.coverage * (peer.value - average) ** 2;
  }
  const count = peers.length - 2 * limit;
  return {
    level: average,
    noise: Math.max(settings.varianceFloor, spread / weight + noiseNumerator / weight ** 2),
    count,
    coverage: weight / count,
  };
}

export function residual(source: Field, settings: Setup['background']) {
  const value = createField(source.width, source.rows);
  const base = createField(source.width, source.rows);
  const peerCounts = new Uint8Array(source.values.length);
  // 中心格有证据但缺少“精确依据”的邻格时置位：即使下界很高也只能待判定。
  const backgroundPending = new Uint8Array(source.values.length);
  for (let y = 0; y < source.rows; y++) {
    const start = y * source.width;
    for (let x = 0; x < source.width; x++) {
      const index = start + x;
      const peers: Peer[] = [];
      const low = Math.max(0, x - settings.radius);
      const high = Math.min(source.width - 1, x + settings.radius);
      for (let j = low; j <= high; j++) {
        const peer = start + j;
        if (j === x || !source.available[peer]) continue;
        // 背景只能由精确值邻格估计；仅提供上下界的邻格不进入裁剪背景。
        if (source.kind[peer] !== EvidenceKind.Point) continue;
        peers.push({
          value: source.values[peer],
          variance: source.variance[peer],
          coverage: source.coverage[peer],
        });
      }
      const fit = fitBackground(peers, settings);
      if (fit) {
        peerCounts[index] = fit.count;
        writeSample(base, index, fit.level, fit.noise, fit.coverage, 0);
      } else {
        base.reason[index] = Reason.Background;
        if (source.available[index]) backgroundPending[index] = 1;
      }
      if (!fit || !source.available[index]) {
        value.reason[index] = source.reason[index] | (fit ? 0 : Reason.Background);
        value.coverage[index] = source.coverage[index];
        continue;
      }
      const variance = source.variance[index] + fit.noise;
      const coverage = Math.min(source.coverage[index], fit.coverage);
      if (source.kind[index] === EvidenceKind.Bounds) {
        // 背景水平是精确邻格的点估计；保守区间端点整体减去该水平。
        writeIntervalSample(value, index,
          source.low[index] - fit.level, source.high[index] - fit.level,
          variance, coverage, source.cameras[index], source.reason[index]);
      } else {
        writeSample(value, index, source.values[index] - fit.level,
          variance, coverage, source.cameras[index], source.reason[index]);
      }
    }
  }
  return { base, value, peerCounts, backgroundPending };
}
