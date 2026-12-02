// 复核同一条亮划痕的三份合成材料：子窗（tile）证据与最终真值判定必须一致。
// 用法：npm run check:bounds（会先编译并重新生成材料）。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readSetup } from '../dist/src/setup.js';
import { readStrip } from '../dist/src/strip.js';
import { inspect, tile } from '../dist/src/inspect.js';
import { BOUNDS_MODES, MODE_PARAMETERS, SCRATCH_WINDOW } from '../dist/tests/bounds-scenarios.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const directory = join(root, 'materials', 'bounds');

function readJson(name) {
  return JSON.parse(readFileSync(join(directory, name), 'utf8'));
}

const failures = [];
function check(label, fn) {
  try {
    fn();
    console.log('  ✓ ' + label);
  } catch (error) {
    failures.push(label + '：' + (error.message ?? error));
    console.log('  ✗ ' + label + '\n    ' + (error.message ?? error));
  }
}

function cellRows(result, stage) {
  return tile(result, stage, SCRATCH_WINDOW).rows.map(row => row[0]);
}

console.log('亮划痕三态合成材料子窗/真值一致性复核');
for (const mode of BOUNDS_MODES) {
  const params = MODE_PARAMETERS[mode];
  console.log(`\n[${mode}] ${params.setupId}（预期双路 ${params.expectedDual}，真值判定 ${params.expectedMarkStatus}）`);
  const setup = readSetup(readJson(`${mode}.setup.json`));
  const strip = readStrip(readJson(`${mode}.strip.json`), setup);
  const result = inspect(setup, strip);
  const consensus = cellRows(result, 'consensus');
  const response = cellRows(result, 'response:Bright');
  const bright = result.report.responses.find(item => item.name === 'Bright');
  const mark = bright.measurement.marks.find(item => item.mark === 'BrightScratch');

  check('三份材料使用同一真值矩形 [7,8)×[2,5)', () => {
    assert.deepEqual(strip.truth[0].x, [7, 8]);
    assert.deepEqual(strip.truth[0].y, [2, 5]);
  });

  check('子窗双光路判定全部为 ' + params.expectedDual, () => {
    assert.deepEqual(consensus.map(c => c.dual), [params.expectedDual, params.expectedDual, params.expectedDual]);
  });

  check('子窗响应复核结论全部为 ' + params.expectedVerdicts.join('/'), () => {
    assert.deepEqual(response.map(c => c.verdict), params.expectedVerdicts);
  });

  check('子窗原因位符合截尾/冲突组合 ' + params.expectedConsensusReason, () => {
    for (const cell of consensus) assert.equal(cell.reason & params.expectedConsensusReason, params.expectedConsensusReason);
  });

  check('最终真值判定为 ' + params.expectedMarkStatus, () => {
    assert.equal(mark.status, params.expectedMarkStatus);
  });

  if (mode === 'conflict') {
    check('必冲突时共识格不可用且带 Disagreement，不产生已证实区域', () => {
      assert.ok(consensus.every(c => c.value === null && (c.reason & 64)));
      assert.equal(bright.regions.length, 0);
      assert.equal(mark.cellCounts.conflict, 3);
      assert.equal(result.report.opticalAgreement.disputed, 3);
    });
    check('子窗冲突与最终 conflicted 判定一致（不是漏检）', () => {
      assert.ok(consensus.every(c => c.dual === 'conflict'));
      assert.equal(mark.status, 'conflicted');
    });
  }

  if (mode === 'possible') {
    check('可能相容时划痕格仅提供区间，且存在一个待判定区域覆盖同一划痕', () => {
      assert.ok(consensus.every(c => c.kind === 'bounds' && c.low !== null && c.high !== null && c.low < c.high));
      assert.equal(bright.regions.length, 0);
      assert.equal(bright.pendingRegions.length, params.expectedPendingCount);
      assert.deepEqual(bright.pendingRegions[0].bounds, { x: [7, 8], y: [2, 5] });
      assert.equal(mark.status, 'pending');
      assert.equal(mark.cellCounts.possible, 3);
      assert.equal(result.report.opticalAgreement.ambiguous, 3);
    });
    check('子窗 possible 与最终 pending 判定一致（不得记为普通漏检）', () => {
      assert.ok(response.every(c => c.verdict === 'possible' && c.scoreLow < 3 && c.scoreHigh >= 3));
      assert.equal(mark.status, 'pending');
    });
  }

  if (mode === 'confirmed') {
    check('充分证据时保守响应下界全部越过强阈值 5，形成与真值重合的已证实区域', () => {
      assert.ok(response.every(c => c.scoreLow >= 5));
      assert.equal(bright.regions.length, 1);
      assert.deepEqual(bright.regions[0].bounds, params.expectedConfirmedBounds);
      assert.equal(bright.regions[0].strongPixels, 3);
      assert.equal(mark.status, 'matched');
      assert.equal(mark.region, bright.regions[0].id);
      assert.ok(mark.overlap >= strip.truth[0].minimumOverlap);
    });
    check('同一格可区分直射仅上下界与斜射精确值', () => {
      const direct = tile(result, 'camera:Direct', SCRATCH_WINDOW).rows[0][0];
      const oblique = tile(result, 'camera:Oblique', SCRATCH_WINDOW).rows[0][0];
      assert.equal(direct.kind, 'bounds');
      assert.equal(direct.reason & 8, 8);
      assert.equal(oblique.kind, 'point');
      assert.equal(oblique.value, 0.65);
    });
  }

  console.log('  子窗摘要：' + consensus.map((c, y) =>
    `y=${2 + y} ${c.dual}/${c.kind} reason=${c.reason}` +
    (response[y].scoreLow !== null ? ` z=[${response[y].scoreLow.toFixed(2)},${response[y].scoreHigh.toFixed(2)}]→${response[y].verdict}` : '')
  ).join('；'));
}

console.log('');
if (failures.length) {
  console.error(`复核失败 ${failures.length} 项：`);
  for (const item of failures) console.error(' - ' + item);
  process.exit(1);
}
console.log('三份材料的子窗证据与最终真值判定全部一致。');
