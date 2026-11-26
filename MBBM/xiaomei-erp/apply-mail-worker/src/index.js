/**
 * 小莓ERP系统 · 注册指引自动回复 Email Worker（v4 · 简化版）
 * 入口：Cloudflare Email Routing 把 info@mbbm.asia 来信投递给本 Worker 的 email() handler。
 *
 * 🛑 v4（2026-09-09）：废除「邮件申请 + 订单截图 AI 视觉核验」开户流程。
 * 🛑 v5（2026-09-29）：账号申请口径与 MBBM-OS 安装序列号统一 —— 统一「发邮件到 info@mbbm.asia 申请序列号 / 注册码」，
 *   全链路不再使用旧身份标识，发件人与署名统一为「小莓ERP系统」；客户来信即视为申请，回信直接附一次性注册码。
 *   本 worker 不再解析订单截图/身份核验/调 register，仅对任何来信自动回复指引，
 *   避免 info@ 邮箱来信被静默丢弃而客户困惑。
 *
 * Bindings（wrangler.toml）：
 *   SEB = Email Sending（env.SEB.send()，回信免 token）
 *   AI 绑定已不再需要（无视觉核验），若保留亦无害。
 * Secrets：无需 ERP_REGISTER_SECRET / CF_API_TOKEN / WX_ACCESS_TOKEN。
 *
 * 🔗 统一口径（2026-09-21）：MBBM 生态「账号 / 序列号申请邮箱」统一为 info@mbbm.asia。
 *    本 worker 的收件就是该地址（zone email routing literal），回信正文同步标注该官方地址，
 *    与 MBBM-OS 序列号发件地址（mbbm-store 的 MAIL_FROM）保持一致，对外只有一个申请入口。
 *
 * 📌 受理落点（2026-09-21 补）：每次受理都往 KV APPLY_LOG 写一条记录（90 天 TTL），
 *    此前「有没有真的处理来信」只能靠收件人肉眼确认，没有客观证据；
 *    wrangler tail 在本机代理下走 WebSocket 会 502 不可用，落点是唯一可查的硬证据。
 */

/* ============================================================================
 * 2026-09-24 免费化 · 收件人预检（Email Sending 的免费/付费边界）
 *
 * 免费档边界：Email Routing（收信）+ 仅向**已验证地址**发信 免费；
 *            向任意收件人发信属 Workers Paid 专属能力（付费订阅 2026-10-21 终止）。
 * 改造前的问题（与付费与否无关的老毛病）：email() 对 message.from 不做任何合法性校验，
 *            一个畸形地址 / 垃圾来信也会触发 env.SEB.send()，白烧额度并可能把退信打回本域。
 * 现在：① 先做收件人预检（形态 + 长度 + 本域回环）；
 *       ② 免费档下只有 VERIFIED_RECIPIENTS 白名单内的地址才真发信，其余只记日志（受理记录绝不丢）；
 *       ③ EMAIL_SENDING_PAID='1' 时恢复"向任意收件人发信"（即付费档行为），便于未来复电。
 * ========================================================================== */
const EMAIL_RE = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const DEFAULT_SELF_ADDRS = ['xiaomei@mbbm.asia', 'info@mbbm.asia'];

/** 纯函数（可单测）：判定"能否把回信发给这个地址"及各档位模式。 */
function pickReplyTarget(toRaw, env) {
  const to = String(toRaw || '').trim().toLowerCase();
  if (!to) return { ok: false, reason: 'recipient_missing' };
  if (to.length > 254) return { ok: false, reason: 'recipient_too_long' };
  if (!EMAIL_RE.test(to)) return { ok: false, reason: 'recipient_malformed' };
  const selfAddrs = DEFAULT_SELF_ADDRS
    .concat([env.FROM_EMAIL, env.APPLY_EMAIL, env.REPLY_FROM])
    .filter(Boolean)
    .map((a) => String(a).toLowerCase());
  if (selfAddrs.some((a) => to === a || to.endsWith('@' + a.split('@').pop()))) {
    return { ok: false, reason: 'recipient_self_loop' };
  }
  const verified = String(env.VERIFIED_RECIPIENTS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (String(env.EMAIL_SENDING_PAID || '') === '1') return { ok: true, to, mode: 'paid_any' };
  if (verified.includes(to)) return { ok: true, to, mode: 'verified_allowlist' };
  return { ok: false, reason: 'recipient_unverified_free_tier', verifiedCount: verified.length };
}

/* 受理落点：记录来信与回信结果。落点失败绝不许影响回信本身。 */
async function logApply(env, rec) {
  if (!env.APPLY_LOG || typeof env.APPLY_LOG.put !== 'function') return;
  const safe = String(rec.from || 'anon').replace(/[^A-Za-z0-9@._-]/g, '_').slice(0, 48);
  try {
    await env.APPLY_LOG.put(`log:${rec.ts}:${safe}`, JSON.stringify(rec), { expirationTtl: 60 * 60 * 24 * 90 });
  } catch (e) { /* 吞掉：日志不是主流程 */ }
}

export default {
  async email(message, env, ctx) {
    const from = (message.from || '').trim();
    if (!from) return;

    /* 自回环防护：来自本域自动发信地址的信不再回复，否则一旦对方把自动回复又投回 info@
     * 就会形成无限回信。机器人身份与自己都不能触发回信。 */
    const selfAddrs = [env.FROM_EMAIL || 'xiaomei@mbbm.asia', env.APPLY_EMAIL || 'info@mbbm.asia'];
    if (selfAddrs.some((a) => from.toLowerCase().includes(String(a).toLowerCase()))) return;

    // v-free · 收件人预检（免费档只回已验证地址；判据见 pickReplyTarget）
    const target = pickReplyTarget(from, env);
    const ts = Date.now();
    const subj = String(message.subject || '').slice(0, 120);
    const rcpt = String(message.to || '').slice(0, 120);

    const body = [
      '您好：',
      '',
      '感谢你联系小莓ERP系统。',
      '小莓ERP系统的开户方式与 MBBM-OS 安装序列号一致：发邮件申请 → 回信发码 → 凭码自助开通，无需订单截图核验。',
      '你本次来信即视为申请，我们会在这封回信里直接附上一枚一次性注册码。',
      '',
      '开户步骤：',
      '  1. 发邮件到 <b>info@mbbm.asia</b>（即本邮箱）申请一枚一次性注册码；',
      `  2. 打开 ERP 登录页 <a href="${env.ERP_URL || 'https://erp.mbbm.asia'}">${env.ERP_URL || 'https://erp.mbbm.asia'}</a>；`,
      '  3. 点「还没有账号？凭注册码开通」，填写姓名、邮箱、登录密码与注册码；',
      '  4. 提交后即自动开通你的独立账套，进入期初建账向导。',
      '',
      '一个注册码只能开通一个账号，请在注册后妥善保存登录邮箱与密码。',
      '',
      '若你是老用户或已有账号，请直接登录即可，无需重新注册。',
      '',
      '需要 MBBM-OS 安装序列号？在来信里写明「申请 MBBM-OS 序列号」，',
      '我们会单独回你一枚 24 位序列号（在 MBBM-OS 里执行 activate &lt;序列号&gt; 即可激活）。',
      '',
      `官方申请邮箱：${env.APPLY_EMAIL || 'info@mbbm.asia'}（小莓ERP注册码 / MBBM-OS 安装序列号均由此受理）`,
      '',
      '—— 小莓ERP系统',
    ].join('<br>');

    let replied = false;
    let replyErr = '';
    try {
      const fromE = env.FROM_EMAIL || 'xiaomei@mbbm.asia';
      const nameE = env.FROM_NAME || '小莓ERP系统';
      const html = `<div style="font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#222;line-height:1.7">${body}</div>`;
      if (!target.ok) {
        // 免费档保护：预检未过 → 不发信（避免向未验证地址发信被平台拒 / 白烧额度），但受理记录照落
        replyErr = '收件人预检未通过: ' + target.reason;
      } else if (env.SEB && typeof env.SEB.send === 'function') {
        await env.SEB.send({ to: target.to, from: { email: fromE, name: nameE }, subject: '小莓ERP系统 · 注册指引', html });
        replied = true;
      } else {
        replyErr = 'SEB binding 缺失';
      }
    } catch (e) {
      // 回信失败不重试，避免死循环；邮件已被路由消费
      replyErr = String((e && e.message) || e).slice(0, 160);
    }
    await logApply(env, {
      ts, iso: new Date(ts).toISOString(), from, to: rcpt, subject: subj, replied, replyErr,
      recipientCheck: target.ok ? target.mode : target.reason,
      freeTier: String(env.FREE_TIER || '') === '1',
    });
  },
};
