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
 */
export default {
  async email(message, env, ctx) {
    const from = (message.from || '').trim();
    if (!from) return;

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
      `官方申请邮箱：${env.APPLY_EMAIL || 'info@mbbm.asia'}（小莓ERP注册码 / MBBM-OS 安装序列号均由此受理）`,
      '',
      '—— 小莓大脑',
    ].join('<br>');

    try {
      const fromE = env.FROM_EMAIL || 'xiaomei@mbbm.asia';
      const nameE = env.FROM_NAME || '小莓大脑';
      const html = `<div style="font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#222;line-height:1.7">${body}</div>`;
      if (env.SEB && typeof env.SEB.send === 'function') {
        await env.SEB.send({ to: from, from: { email: fromE, name: nameE }, subject: '小莓ERP系统 · 注册指引', html });
      }
    } catch (e) {
      // 回信失败不重试，避免死循环；邮件已被路由消费
    }
  },
};
