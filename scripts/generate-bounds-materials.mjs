// 由编译后的场景构造器生成 materials/bounds/ 下的自包含 JSON 合成材料。
// 用法：npm run materials:bounds（会先编译）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOUNDS_MODES, buildBoundsSetup, buildBoundsStrip } from '../dist/tests/bounds-scenarios.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const directory = join(root, 'materials', 'bounds');
mkdirSync(directory, { recursive: true });
for (const mode of BOUNDS_MODES) {
  writeFileSync(join(directory, `${mode}.setup.json`), JSON.stringify(buildBoundsSetup(mode), null, 2) + '\n');
  writeFileSync(join(directory, `${mode}.strip.json`), JSON.stringify(buildBoundsStrip(mode), null, 2) + '\n');
}
console.log('已生成同一条亮划痕的三份合成材料：' + BOUNDS_MODES.map(m => `materials/bounds/${m}.{setup,strip}.json`).join('、'));
