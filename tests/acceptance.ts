import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { material, configuration } from './fixtures.js';
import { BOUNDS_MODES, MODE_PARAMETERS, buildBoundsScenario } from './bounds-scenarios.js';

const app = spawn(process.execPath, ['dist/src/server.js'], {
  env: { ...process.env, PORT: '0', FILM_DB: ':memory:' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const closed = once(app, 'close');
const lines = createInterface({ input: app.stdout! });
const timeout = setTimeout(() => app.kill('SIGKILL'), 30_000);
try {
  const startup = await Promise.race([
    once(lines, 'line').then(([line]) => line as string),
    closed.then(() => { throw new Error('服务器提前退出'); }),
  ]);
  const url = startup.match(/http:\/\/127\.0\.0\.1:\d+$/)?.[0];
  assert.ok(url, startup);
  const postJson = (path: string, input: unknown) => fetch(url + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  for (const [route, input] of [['setups', configuration()], ['runs', material()]] as const) {
    const response = await postJson('/' + route, input);
    assert.equal(response.status, 201);
    await response.json();
  }
  const report = await fetch(url + '/runs/Strip/replay');
  assert.equal(report.status, 200);
  const replay = await report.json() as {
    report: { responses: { measurement: { matched: number; unobservable: number } }[] };
  };
  assert.equal(replay.report.responses[0].measurement.matched, 1);
  assert.equal(replay.report.responses[0].measurement.unobservable, 1);
  assert.equal(replay.report.responses[1].measurement.matched, 1);
  console.log('已重放一段双光路合成线扫，确认亮划痕、暗划痕及眩光无法判定区。');

  // 同一条亮划痕的三份区间合成材料，经独立服务进程登记、检测、重放并核对子窗。
  for (const mode of BOUNDS_MODES) {
    const scenario = buildBoundsScenario(mode);
    const params = MODE_PARAMETERS[mode];
    const setupResponse = await postJson('/setups', scenario.setup);
    assert.equal(setupResponse.status, 201, mode + ' setup');
    const runResponse = await postJson('/runs', scenario.strip);
    if (runResponse.status !== 201) {
      assert.fail(mode + ' run status ' + runResponse.status + ': ' + await runResponse.text());
    }
    const run = await runResponse.json() as {
      report: {
        responses: {
          name: string;
          regions: { id: string }[];
          pendingRegions: { id: string }[];
          measurement: { marks: { status: string }[] };
        }[];
      };
    };
    const bright = run.report.responses.find(item => item.name === 'Bright')!;
    assert.equal(bright.measurement.marks[0].status, params.expectedMarkStatus, mode);

    const tileUrl = (stage: string) =>
      `${url}/runs/${scenario.strip.id}/tile?stage=${encodeURIComponent(stage)}&left=7&top=2&width=1&height=3`;
    const consensusTile = await (await fetch(tileUrl('consensus'))).json() as {
      rows: { dual: string; kind: string; reason: number }[][];
    };
    assert.deepEqual(
      consensusTile.rows.flat().map(cell => cell.dual),
      [params.expectedDual, params.expectedDual, params.expectedDual],
      mode + ' dual',
    );
    const responseTile = await (await fetch(tileUrl('response:Bright'))).json() as {
      rows: { verdict: string }[][];
    };
    assert.deepEqual(
      responseTile.rows.flat().map(cell => cell.verdict),
      params.expectedVerdicts,
      mode + ' verdict',
    );

    // tile 路由内部会重放并比对报告指纹；有区域时再取证据接口核对逐相机来源。
    if (mode !== 'conflict') {
      const regionId = mode === 'possible'
        ? bright.pendingRegions[0]?.id
        : bright.regions[0]?.id;
      assert.ok(regionId, mode + ' region id');
      const evidenceResponse: Response = await fetch(
        `${url}/runs/${scenario.strip.id}/evidence?filter=Bright&region=${encodeURIComponent(regionId)}`,
      );
      assert.equal(evidenceResponse.status, 200, mode + ' evidence');
      const evidence = await evidenceResponse.json() as {
        tier: string;
        provenance: { cells: { cameras: { id: string; kind: string }[] }[] }[];
      };
      assert.equal(evidence.tier, mode === 'possible' ? 'pending' : 'confirmed', mode + ' tier');
      const direct = evidence.provenance[0].cells[0].cameras.find(camera => camera.id === 'Direct')!;
      const oblique = evidence.provenance[0].cells[0].cameras.find(camera => camera.id === 'Oblique')!;
      assert.equal(direct.kind, 'bounds', mode + ' direct kind');
      assert.equal(oblique.kind, 'point', mode + ' oblique kind');
    }
    console.log(`已重放亮划痕三态材料 ${mode}：子窗 ${params.expectedDual}/${params.expectedVerdicts.join('+')}，真值判定 ${params.expectedMarkStatus}。`);
  }
} finally {
  lines.close();
  app.kill('SIGTERM');
  await closed;
  clearTimeout(timeout);
}
