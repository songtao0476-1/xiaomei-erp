/**
 * 小莓ERP系统 · 注册指引自动回复 Email Worker（v4 · 简化版）
 * 入口：Cloudflare Email Routing 把 info@mbbm.asia 来信投递给本 Worker 的 email() handler。
 *
 * 🛑 v4（2026-09-09）：废除「邮件申请 + 订单截图 AI 视觉核验」开户流程。
 *   新开户方式 = 凭「小莓大脑发放的一次性注册码」在 ERP 登录页自助开通。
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

    const ts = Date.now();
    const subj = String(message.subject || '').slice(0, 120);
    const rcpt = String(message.to || '').slice(0, 120);

    const body = [
      '您好：',
      '',
      '感谢你联系小莓ERP系统。',
      '小莓ERP系统的开户方式已升级为「凭注册码自助开通」，不再需要邮件申请或订单截图核验。',
      '',
      '开户步骤：',
      '  1. 向 <b>小莓大脑</b>（产品方/管理员）索取一个一次性注册码；',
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
      '—— 小莓大脑',
    ].join('<br>');

    let replied = false;
    let replyErr = '';
    try {
      const fromE = env.FROM_EMAIL || 'xiaomei@mbbm.asia';
      const nameE = env.FROM_NAME || '小莓大脑';
      const html = `<div style="font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#222;line-height:1.7">${body}</div>`;
      if (env.SEB && typeof env.SEB.send === 'function') {
        await env.SEB.send({ to: from, from: { email: fromE, name: nameE }, subject: '小莓ERP系统 · 注册指引', html });
        replied = true;
      } else {
        replyErr = 'SEB binding 缺失';
      }
    } catch (e) {
      // 回信失败不重试，避免死循环；邮件已被路由消费
      replyErr = String((e && e.message) || e).slice(0, 160);
    }
    await logApply(env, { ts, iso: new Date(ts).toISOString(), from, to: rcpt, subject: subj, replied, replyErr });
  },
};
