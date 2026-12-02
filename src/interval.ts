// 保守区间与三路判定的纯运算核心。
//
// 新标定可以为计数器声明物理强度界（Camera.physical）。声明后，读出上下限处的
// 截尾计数不再被直接丢弃，而是翻译成一个保证包含真实强度的闭区间：
//   高截尾（raw >= ceiling）：[标定上限计数对应的强度, physical.max]
//   低截尾（raw <= floor）  ：[physical.min, 下限计数对应的强度]
// 普通计数仍是退化区间 [v, v]，即精确值。遮挡、停用不产生区间。

export const enum EvidenceKind {
  None = 0,
  Point = 1,
  Bounds = 2,
}

export const enum DualCode {
  None = 0,
  Agree = 1,
  Conflict = 2,
  Ambiguous = 3,
  Single = 4,
}

export const enum ResponseVerdict {
  Unknown = 0,
  Below = 1,
  Possible = 2,
  CertainWeak = 3,
  CertainStrong = 4,
}

export type DualVerdictName = 'none' | 'single' | 'agree' | 'conflict' | 'ambiguous';
export type VerdictName = 'unknown' | 'below' | 'possible' | 'certain-weak' | 'certain-strong';
export type EvidenceKindName = 'none' | 'point' | 'bounds';

export function dualName(code: number): DualVerdictName {
  switch (code) {
    case DualCode.Agree: return 'agree';
    case DualCode.Conflict: return 'conflict';
    case DualCode.Ambiguous: return 'ambiguous';
    case DualCode.Single: return 'single';
    default: return 'none';
  }
}

export function verdictName(code: number): VerdictName {
  switch (code) {
    case ResponseVerdict.Below: return 'below';
    case ResponseVerdict.Possible: return 'possible';
    case ResponseVerdict.CertainWeak: return 'certain-weak';
    case ResponseVerdict.CertainStrong: return 'certain-strong';
    default: return 'unknown';
  }
}

export function kindName(kind: number): EvidenceKindName {
  if (kind === EvidenceKind.Point) return 'point';
  if (kind === EvidenceKind.Bounds) return 'bounds';
  return 'none';
}

/**
 * 两光路强度差 D = direct - oblique 的可能区间。
 * 给定两路各自的保守区间 [dLo,dHi]、[oLo,oHi]：
 *   D ∈ [dLo - oHi, dHi - oLo]。
 * 按容限 tolerance 区分三种情况：
 *   Agree     所有允许组合都在 [-tolerance, tolerance] 内；
 *   Conflict  所有允许组合都严格超出容限；
 *   Ambiguous 两种解释都可能发生（区间跨过容限边界）。
 */
export function comparePaths(deltaLow: number, deltaHigh: number, tolerance: number): DualCode {
  if (deltaLow >= -tolerance && deltaHigh <= tolerance) return DualCode.Agree;
  if (deltaLow > tolerance || deltaHigh < -tolerance) return DualCode.Conflict;
  return DualCode.Ambiguous;
}

/**
 * 把极性已经折成“报警方向为正”的标准化响应区间映射为复核结论。
 * scoreLow/scoreHigh 是响应在报警方向上的保守/乐观端点：
 *   scoreLow >= strong        必然越过强阈值；
 *   scoreLow >= weak          必然越过弱阈值；
 *   scoreHigh >= weak         仅可能越线；
 *   否则                       证据支持在线下。
 */
export function classifyResponse(scoreLow: number, scoreHigh: number, weak: number, strong: number): ResponseVerdict {
  if (scoreLow >= strong) return ResponseVerdict.CertainStrong;
  if (scoreLow >= weak) return ResponseVerdict.CertainWeak;
  if (scoreHigh >= weak) return ResponseVerdict.Possible;
  return ResponseVerdict.Below;
}

/** 区间端点是否构成非空保守区间（允许极小浮点误差）。 */
export function intervalInverted(low: number, high: number): boolean {
  return low > high + 1e-12;
}
