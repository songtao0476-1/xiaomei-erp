// 把独立冒烟脚本 crm_smoke.mjs 纳入 `node --test test/node/*.test.mjs` 的全量回归收集。
//
// 为什么不直接改名成 crm_smoke.test.mjs：
//   1. crm_smoke.mjs 是「可单独运行、打印 ✅/❌ 与结果行、失败 exit 1」的冒烟脚本，
//      tools/dev_local.sh test、历史报告、发布前手工核对都以 `node --experimental-sqlite
//      test/node/crm_smoke.mjs` 这个路径和用法引用它，改名会一次性打断这些引用；
//   2. 改用包装（本文件 spawn 原脚本）能同时拿到两种用法：既能单跑看逐条明细，
//      也能在全量回归里被收集，且原脚本的断言清单不需要复制第二份（避免双份漂移）。
//
// 判定口径：以子进程退出码为准，并额外校验结果行里「失败数 = 0、通过数 ≥ 48」，
// 防止脚本被裁剪或提前 return 后仍以 0 退出而假绿。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const MIN_ASSERTS = 48;

test('CRM 冒烟：crm_smoke.mjs 全量断言（P1/P2/P3 全部用例）', () => {
  const r = spawnSync(
    process.execPath,
    ['--experimental-sqlite', 'test/node/crm_smoke.mjs'],
    { cwd: REPO, encoding: 'utf8', timeout: 300000 },
  );
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, `crm_smoke 退出码非 0：\n${out.slice(-2000)}`);
  const m = out.match(/结果：(\d+) 通过 \/ (\d+) 失败/);
  assert.ok(m, `未解析到结果行，输出尾部：\n${out.slice(-1200)}`);
  assert.equal(Number(m[2]), 0, `crm_smoke 存在失败用例：\n${out.slice(-2000)}`);
  assert.ok(
    Number(m[1]) >= MIN_ASSERTS,
    `通过断言数 ${m[1]} 少于下限 ${MIN_ASSERTS}，疑似用例被裁剪`,
  );
});
