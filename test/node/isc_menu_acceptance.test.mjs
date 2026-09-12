// 进销存子菜单验收器（包装 tools/isc_menu_acceptance.mjs，使其可随全量测试一起跑）
// 验收器：把 web/index.html 全部内联脚本注入 vm 沙箱（DOM stub）+ fetch 直连本地 worker.fetch（mock D1），
//         对进销存 15 个子菜单逐个跑「进入页面 → 渲染 → 接口取数 → 弹窗交互」全链路。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../tools/isc_menu_acceptance.mjs', import.meta.url));
const r = spawnSync(process.execPath, [script], { stdio: 'inherit' });
process.exit(r.status ?? 1);
