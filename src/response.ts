import type { Filter } from './contract.js';
import { createField, Reason, writeSample } from './field.js';
import type { Field } from './field.js';
import { classifyResponse, ResponseVerdict } from './interval.js';

interface Moments {
  mass: Float64Array;
  first: Float64Array;
  firstLow: Float64Array;
  firstHigh: Float64Array;
  noise: Float64Array;
  available: Uint8Array;
  cameras: Uint16Array;
  reason: Uint16Array;
}

function rowMoments(source: Field, tap: number[]): Moments {
  const length = source.width * source.rows;
  const result: Moments = {
    mass: new Float64Array(length),
    first: new Float64Array(length),
    firstLow: new Float64Array(length),
    firstHigh: new Float64Array(length),
    noise: new Float64Array(length),
    available: new Uint8Array(length),
    cameras: new Uint16Array(length),
    reason: new Uint16Array(length),
  };
  const radius = (tap.length - 1) / 2;
  for (let row = 0; row < source.rows; row++) {
    const start = row * source.width;
    for (let x = 0; x < source.width; x++) {
      const target = start + x;
      for (let k = 0; k < tap.length; k++) {
        const column = x + k - radius;
        if (column < 0 || column >= source.width || tap[k] === 0) continue;
        const index = start + column;
        result.reason[target] |= source.reason[index];
        if (!source.available[index]) continue;
        const factor = tap[k] * source.coverage[index];
        result.mass[target] += factor;
        result.first[target] += factor * source.values[index];
        result.firstLow[target] += factor * source.low[index];
        result.firstHigh[target] += factor * source.high[index];
        result.noise[target] += factor ** 2 * source.variance[index];
        result.available[target] = 1;
        result.cameras[target] |= source.cameras[index];
      }
    }
  }
  return result;
}

export interface Response {
  field: Field;
  standardized: Float64Array;
  /** 报警方向（极性折入后）的保守/乐观标准化响应端点；旧式合成响应可缺省。 */
  scoreLow?: Float64Array;
  scoreHigh?: Float64Array;
  /** 每格复核结论，取值见 ResponseVerdict；旧式合成响应可缺省。 */
  verdicts?: Uint8Array;
  filter: Filter;
}

export function response(source: Field, filter: Filter): Response {
  const intermediate = rowMoments(source, filter.horizontal);
  const field = createField(source.width, source.rows);
  const standardized = new Float64Array(field.values.length);
  const scoreLow = new Float64Array(field.values.length);
  const scoreHigh = new Float64Array(field.values.length);
  const verdicts = new Uint8Array(field.values.length);
  const radius = (filter.vertical.length - 1) / 2;
  for (let y = 0; y < source.rows; y++) {
    for (let x = 0; x < source.width; x++) {
      let mass = 0;
      let first = 0;
      let firstLow = 0;
      let firstHigh = 0;
      let noise = 0;
      let cameras = 0;
      let reason = 0;
      const target = y * source.width + x;
      for (const [k, tap] of filter.vertical.entries()) {
        const row = y + k - radius;
        if (row < 0 || row >= source.rows || tap === 0) continue;
        const index = row * source.width + x;
        reason |= intermediate.reason[index];
        if (!intermediate.available[index]) continue;
        mass += tap * intermediate.mass[index];
        first += tap * intermediate.first[index];
        firstLow += tap * intermediate.firstLow[index];
        firstHigh += tap * intermediate.firstHigh[index];
        noise += tap * tap * intermediate.noise[index];
        cameras |= intermediate.cameras[index];
      }
      if (mass + 1e-12 < filter.minimumSupport || !mass || !noise || !source.available[target]) {
        field.reason[target] = reason | source.reason[target] | Reason.Filter;
        field.coverage[target] = mass;
        verdicts[target] = ResponseVerdict.Unknown;
        continue;
      }
      const average = first / mass;
      const averageLow = firstLow / mass;
      const averageHigh = firstHigh / mass;
      const variance = noise / mass ** 2;
      const sign = filter.direction === 'dark' ? -1 : 1;
      const z = sign * average / Math.sqrt(variance);
      standardized[target] = z;
      // 把极性折进区间端点：dark 极性下残差区间方向反转。
      const zA = sign * averageLow / Math.sqrt(variance);
      const zB = sign * averageHigh / Math.sqrt(variance);
      scoreLow[target] = Math.min(zA, zB);
      scoreHigh[target] = Math.max(zA, zB);
      verdicts[target] = classifyResponse(scoreLow[target], scoreHigh[target], filter.weak, filter.strong);
      writeSample(field, target, average, variance, mass, cameras, reason);
      // 响应场的强度坐标端点保留卷积后的残差区间，供子窗复核。
      field.low[target] = averageLow;
      field.high[target] = averageHigh;
      if (averageLow !== averageHigh) field.kind[target] = 2;
    }
  }
  return { field, standardized, scoreLow, scoreHigh, verdicts, filter };
}
