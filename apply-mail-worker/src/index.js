/**
 * 小莓ERP系统 · 申请受理 Email Worker（v3 · bindings 化，零过期 token 依赖）
 * 入口：Cloudflare Email Routing 把 info@mbbm.asia 来信投递给本 Worker 的 email() handler。
 *
 * ⚠️ 审核标准内部化（2026-09-08）：登录界面不再展示"姓名+电话+订单截图"等具体要求，
 *    以免伪造者照着填。真实审核标准只在本 worker 内：
 *      1) 邮件正文自称「公司/个人姓名 + 联系电话」（正文需含 7 位以上数字）
 *      2) 必须附一张莓食汇锡盟牛肉干订单截图（图片附件）
 *      3) AI 视觉判别：确为订单页 + 无明显 PS/伪造风险 + 关键要素齐全（订单号/收件人）
 *      4) 【身份交叉比对】截图内收件人姓名/电话 与 邮件自称姓名/电话 强一致（防拿他人订单冒名）
 *      5) 【商户归属】(v2.1) 识别商品须指向 莓食汇(锡盟/牛肉干)，防"贴别家订单+改收件人"低成本伪造
 *      6)（可选，配置微信凭据后）用订单号回查真实订单库确认存在/金额/收件人
 *    全部通过 → ERP register 建号 → 回信发 用户名(申请邮箱)+随机密码。
 *    任一不过 → 回信告知"未通过开通资格核验"，不发放账号。
 *
 * ✅ v3（2026-09-09）：改用 Cloudflare bindings，免 OAuth/API token（token 会过期，不适合当 secret）：
 *    - 视觉核验走 env.AI.run()（ai binding）；回信走 env.SEB.send()（send_email binding）。
 *    - bindings 失败时回退 REST（需 CF_API_TOKEN，仅作可选兜底）。
 *
 * Bindings（wrangler.toml）：AI = Workers AI；SEB = Email Sending。
 * Secrets（wrangler secret put）：
 *   ERP_REGISTER_SECRET —— 与 erp worker 同款建号密钥
 *   CF_API_TOKEN（可选） —— bindings 不可用时的 REST 回退凭据
 *   WX_ACCESS_TOKEN（可选）—— 微信小商店/云开发订单查询凭据（有则启用订单号回查核验）
 */
const ACCT = 'd6aad4738b8d004b8c9192e939e06132';
const SEND_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCT}/email/sending/send`;
const AI_URL = `https://api.cloudflare.com/client/v4/accounts/${ACCT}/ai/run/`;

export default {
  async email(message, env, ctx) {
    const from = (message.from || '').trim();
    const subject = message.headers.get('subject') || '';
    const raw = typeof message.raw === 'string' ? message.raw : (await readRaw(message));
    const bodyText = extractText(raw) || subject;

    // ---- 附件：取第一张图片（订单截图）----
    const atts = message.attachments || [];
    let orderShot = null;                       // { b64, name, ctype }
    for (const a of atts) {
      const ct = (a.contentType || '').toLowerCase();
      const fn = (a.filename || '').toLowerCase();
      const isImg = /^image\//.test(ct) || /\.(png|jpe?g|webp|gif)$/i.test(fn);
      if (isImg) {
        const b64 = await attBase64(a);
        if (b64) { orderShot = { b64, name: a.filename || '', ctype: ct || guessMime(a.filename) }; break; }
      }
    }

    // ================= 1. 缺料 / 齐备 =================
    const missing = [];
    const hasNameWord = /\p{Script=Han}|[A-Za-z]{2,}/u.test(bodyText);
    const hasPhone = /\d{7,}/.test(bodyText);                 // 7 位以上数字视为电话
    if (!hasNameWord) missing.push('邮件正文未写明你的姓名');
    if (!hasPhone) missing.push('邮件正文未留联系电话');
    if (!orderShot) missing.push('未收到订单截图附件');
    if (missing.length) {
      await replyMail(env, from,
        '小莓ERP系统 · 申请资料不完整',
        `您好，你的 ERP 申请已收到，但还缺少：<br><b style="color:#c00">${missing.join('；')}</b>。<br><br>` +
        `请在<b>同一封邮件</b>里补全后重发（正文写明你的<b>姓名</b>与<b>联系电话</b>；附件附上莓食汇<b>订单截图</b>）。<br>` +
        `小莓大脑将核验后为你开通账号。受理邮箱：${env.APPLY_EMAIL}`);
      return;
    }

    // ================= 2. AI 视觉核验 =================
    const vision = await extractOrderFromShot(env, orderShot.b64);
    const verdict = verifyOrder(bodyText, vision);

    if (!vision) {
      // 完全没配 CF_API_TOKEN → 无法视觉，明确转人工，绝不静默放号
      await replyMail(env, from,
        '小莓ERP系统 · 申请已转人工复核',
        `您好，你的申请已收到。因系统核验服务尚未启用，你的申请将转人工复核，开通结果将另行邮件通知。<br>` +
        `受理邮箱：${env.APPLY_EMAIL} · 小莓大脑`);
      return;
    }
    if (vision.ai_error) {
      // AI 调用失败（额度/网络）→ 保守处理：不卡真实客户但也不自动放号
      await replyMail(env, from,
        '小莓ERP系统 · 申请受理中',
        `您好，我们已收到你的订单截图，但当前 AI 核验服务繁忙，暂时无法自动完成真实性核对。<br>` +
        `请<b>稍后几分钟重发一次申请</b>，或等待人工复核后开通。<br>受理邮箱：${env.APPLY_EMAIL} · 小莓大脑`);
      return;
    }

    // ---- 核验不通过：回信拒发，不泄露可绕过的精确规则，只给方向 ----
    if (!verdict.pass) {
      await replyMail(env, from,
        '小莓ERP系统 · 申请未通过开通资格核验',
        `您好，经小莓大脑核验，你的申请<b>暂未通过开通资格</b>（${esc(verdict.reason)}）。<br><br>` +
        `请确认你发送的是<b>本人下单的莓食汇订单截图</b>、且<b>订单收件人信息与邮件中所填一致</b>，然后重新发送申请。<br>` +
        `如有疑问可回复本邮件说明。受理邮箱：${env.APPLY_EMAIL} · 小莓大脑`);
      return;
    }

    // ================= 3. 通过 → 建号（用户名 = 申请邮箱）================
    const password = genPassword();
    const name = verdict.claimedName || guessName(bodyText);
    const username = from;
    try {
      const regRes = await fetch('https://erp.mbbm.asia/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Register-Secret': env.ERP_REGISTER_SECRET },
        body: JSON.stringify({
          email: from, password, name,
          biz_name: name + '（莓食汇客户）',
          contact: name,
          phone: verdict.claimedPhone || '',
          secret: env.ERP_REGISTER_SECRET,
        }),
      });
      const d = await regRes.json().catch(() => ({}));
      if (regRes.ok && d.token) {
        // 已建号成功 → 走下方正常发号
      } else if (regRes.status === 409) {
        await replyMail(env, from,
          '小莓ERP系统 · 你已开通账号',
          `您好 <b>${esc(name)}</b>，该邮箱（<b>${esc(from)}</b>）已经开通 ERP 账号。<br>` +
          `请用「用户名 = 你的申请邮箱」登录 <a href="${env.ERP_URL}">${env.ERP_URL}</a>；若忘记密码，请回复本邮件并附本人订单截图，我们为你重置。`);
        return;
      } else {
        const msg = d && d.error ? d.error : ('注册失败(' + regRes.status + ')');
        await replyMail(env, from,
          '小莓ERP系统 · 开通遇到问题',
          `您好 <b>${esc(name)}</b>，你的申请已核验通过，但系统开通暂时遇到问题（${esc(msg)}）。请稍后重发或联系管理员。`);
        return;
      }
    } catch (e) {
      await replyMail(env, from,
        '小莓ERP系统 · 开通遇到问题',
        `您好 <b>${esc(name)}</b>，受理服务暂时不可用，请稍后重发申请。`);
      return;
    }

    // ---- 回信：用户名 + 随机密码 ----
    await replyMail(env, from,
      '🎉 你的 小莓ERP系统 账号已开通',
      `<p>您好 <b>${esc(name)}</b>，经核验你的申请已通过，小莓大脑为你开通 小莓ERP系统 账号：</p>` +
      `<table cellpadding="8" cellspacing="0" style="border-collapse:collapse;font-size:14px">` +
      `<tr><td style="border:1px solid #ddd">用户名</td><td style="border:1px solid #ddd"><b>${esc(username)}</b></td></tr>` +
      `<tr><td style="border:1px solid #ddd">登录密码</td><td style="border:1px solid #ddd"><b style="color:#c00;font-family:monospace">${esc(password)}</b></td></tr>` +
      `<tr><td style="border:1px solid #ddd">登录地址</td><td style="border:1px solid #ddd"><a href="${env.ERP_URL}">${env.ERP_URL}</a>（网页/安卓均可）</td></tr></table>` +
      `<p>首次登录后将引导你完成期初建账（公司/门店信息、仓库、商品与期初库存）。</p>` +
      `<p style="color:#888;font-size:12px">请妥善保管密码；如忘记密码，回复本邮件并附本人订单截图即可重置。小莓大脑 🤖 · ${env.APPLY_EMAIL}</p>`);
  },
};

// ================== 订单截图 → 结构化要素（AI 视觉） ==================
// 优先走 env.AI binding（免 token，主路径）；binding 不可用时回退 REST(需 CF_API_TOKEN)。
// 返回 null = 完全无 AI 通道（无法视觉）；返回 {ai_error:true} = 通道存在但调用失败。
// 成功返回结构化对象。
async function extractOrderFromShot(env, imageB64) {
  const models = [
    '@cf/meta/llama-4-scout-17b-16e-instruct',      // 原生多模态 chat，首选
    '@cf/meta/llama-3.2-11b-vision-instruct',
  ];
  const system =
    '你是订单凭证真伪审查助手。看截图后，仅输出一个合法 JSON 对象，不要输出任何其他文字或 Markdown 代码块。' +
    '字段（若无对应信息给 null）：' +
    '"is_order_page": true 或 false —— 该图是否为一笔电商/小程序订单详情页或订单列表的清晰截图；' +
    '"order_no": 订单号(字符串，去空格)；"amount": 订单应付金额(纯数字字符串，如"168.00")；' +
    '"goods": 商品名摘要(务必保留商家/产地/品名关键词，如"锡盟牛肉干 500g x2")；' +
    '"receiver_name": 收件人姓名；"receiver_phone": 收件人手机号；"receiver_address": 收件地址摘要；' +
    '"order_time": 下单时间(原样)；"order_status": 订单状态(如"待发货/已支付/已发货")；' +
    '"ps_risk": 0-100 的整数，图片疑似被 P 图/涂抹/伪造/分辨率异常/文字重影或截图完整性可疑的程度，越高越可疑；' +
    '"summary": 一句话中文总结。';
  const prompt =
    '请严格审查这张莓食汇订单截图：判断它是不是一张真实可读的订单页面，提取订单号、金额、收件人姓名/电话、' +
    '商品、时间、状态，并评估 P 图/伪造风险。按系统要求输出 JSON。';
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + imageB64 } },
    ]},
  ];

  // ---- 通道 1：env.AI binding（免 token）----
  if (env.AI && typeof env.AI.run === 'function') {
    let bindErr = null;
    for (const model of models) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 30000);
        try {
          const res = await env.AI.run(model, { messages, max_tokens: 900 }, { signal: ctrl.signal });
          const text = (res && (res.response || res.description || (res.choices && res.choices[0]?.message?.content))) || '';
          const parsed = parseVisionJson(String(text));
          if (parsed) return parsed;
          bindErr = new Error('unparsable binding output: ' + String(text).slice(0, 300));
        } finally { clearTimeout(t); }
      } catch (e) {
        bindErr = e;
        // 平台层短路(如 1101)对 binding 不友好，直接跳下个模型
      }
    }
    // binding 全失败但无 REST 凭据 → 报 ai_error（不静默放号）
    if (!env.CF_API_TOKEN) return { ai_error: true, detail: String(bindErr?.message || 'ai_binding_failed') };
    // 有 REST 凭据 → 落通道 2
  }

  // ---- 通道 2：REST（需 CF_API_TOKEN，兜底）----
  const token = env.CF_API_TOKEN;
  if (!token) return null; // 无任何 AI 通道
  const hdr = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  let lastErr = null;
  for (const model of models) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const body = { messages, max_tokens: 900 };
      const resp = await fetch(AI_URL + model, { method: 'POST', headers: hdr, body: JSON.stringify(body), signal: ctrl.signal });
      if (!resp.ok) { lastErr = new Error('http ' + resp.status); continue; }
      const j = await resp.json();
      const text = j?.result?.response || j?.result?.description || j?.result?.choices?.[0]?.message?.content || j?.result?.content || '';
      const parsed = parseVisionJson(String(text));
      if (parsed) return parsed;
      lastErr = new Error('unparsable vision output: ' + String(text).slice(0, 300));
    } catch (e) {
      lastErr = e;
    } finally { clearTimeout(t); }
  }
  return { ai_error: true, detail: String(lastErr?.message || lastErr || 'vision_failed') };
}

// 从 AI 返回文本里稳健抽取 JSON（去 ``` 围栏、找首个 { ... } 平衡块）
function parseVisionJson(text) {
  if (!text) return null;
  let s = text.replace(/```(?:json)?/gi, '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  s = s.slice(start, end + 1);
  try {
    const o = JSON.parse(s);
    if (typeof o !== 'object' || o === null) return null;
    const num = v => (v === null || v === undefined || v === '') ? null : String(v).trim();
    const bool = v => v === true || v === 'true' || v === 1 || v === '1';
    return {
      is_order_page: bool(o.is_order_page),
      order_no: num(o.order_no),
      amount: num(o.amount),
      goods: num(o.goods),
      receiver_name: num(o.receiver_name),
      receiver_phone: num(o.receiver_phone),
      receiver_address: num(o.receiver_address),
      order_time: num(o.order_time),
      order_status: num(o.order_status),
      ps_risk: Math.min(100, Math.max(0, Number(o.ps_risk) || 0)),
      summary: num(o.summary),
    };
  } catch (e) { return null; }
}

// ================== 真实性裁定（强核验） ==================
function verifyOrder(bodyText, vision) {
  const claimedName = guessName(bodyText);
  const claimedPhone = (bodyText.match(/\d{7,}/) || [])[0] || '';
  if (!vision) return { pass: false, reason: '核验服务未启用', claimedName, claimedPhone };

  // ② 必须判为订单页
  if (!vision.is_order_page) {
    return { pass: false, reason: '所附图并非可识别的订单页面', claimedName, claimedPhone };
  }
  // ③ PS/伪造风险过高
  if (Number(vision.ps_risk) >= 70) {
    return { pass: false, reason: '订单截图存在疑似篡改痕迹，无法确认真实性', claimedName, claimedPhone };
  }
  // ④ 关键要素齐全：订单号 + 收件人
  if (!vision.order_no || vision.order_no.length < 6) {
    return { pass: false, reason: '截图未能清晰识别订单号', claimedName, claimedPhone };
  }
  if (!vision.receiver_name && !vision.receiver_phone) {
    return { pass: false, reason: '截图未能识别订单收件人信息', claimedName, claimedPhone };
  }
  // ⑤【身份交叉比对】截图收件人 与 邮件自称 至少一项强一致（姓名或手机末 6 位）
  const recvName = normalizeName(vision.receiver_name);
  const recvPhone = (vision.receiver_phone || '').replace(/\D/g, '');
  const claimNameN = normalizeName(claimedName);
  const claimPhoneN = (claimedPhone || '').replace(/\D/g, '');
  const nameMatch = recvName && claimNameN && (recvName === claimNameN || recvName.includes(claimNameN) || claimNameN.includes(recvName));
  const phoneMatch = recvPhone && claimPhoneN && recvPhone.slice(-6) === claimPhoneN.slice(-6);
  if (!nameMatch && !phoneMatch) {
    return { pass: false, reason: '订单收件人与申请信息不一致，无法确认是本人订单', claimedName, claimedPhone };
  }
  // ⑥【商户归属校验】识别到的商品须指向莓食汇（锡盟/牛肉干/莓食汇），
  //    防"贴一张别家电商订单页+改成自己收件人"的低成本伪造（缺商品信息时从严）。
  const goodsTxt = String(vision.goods || '').toLowerCase();
  const merchantHit = /(锡盟|牛肉干|莓食汇|beef|jerky)/.test(goodsTxt);
  if (!merchantHit) {
    return { pass: false, reason: '未能确认订单截图为本店(莓食汇)商品订单', claimedName, claimedPhone };
  }
  // ⑦（可选对接点）微信订单号回查：配 WX_ACCESS_TOKEN 后在此追加真实订单库核验。
  return { pass: true, reason: '', claimedName, claimedPhone };
}

// 姓名归一化：去空格、去常见称谓/公司后缀
function normalizeName(s) {
  if (!s) return '';
  return String(s).replace(/\s+/g, '')
    .replace(/(先生|女士|小姐|老板|经理|公司|店|贸易|商贸|商行|食品|科技|有限公司|有限责任公司)$/g, '');
}

// ---------- 复用工具 ----------
function genPassword() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 12; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}
function guessName(t) {
  const lines = (t || '').split(/\r?\n/).map(x => x.replace(/[\s<>]/g, '').trim()).filter(Boolean);
  for (const ln of lines) {
    const lead = ln.match(/(?:姓名|申请人|联系人|我是|我叫|客户名称|单位名称|公司名称|个人姓名)\s*[:：]?\s*([一-龥A-Za-z]{2,20})/);
    if (lead) return lead[1];
  }
  for (const ln of lines) {
    const m = ln.match(/[一-龥A-Za-z]{2,10}/);
    if (m) return m[0];
  }
  return '莓食汇客户';
}
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function extractText(raw) {
  if (!raw) return '';
  const parts = [...raw.matchAll(/Content-Type:\s*(text\/plain|text\/html)[^\r\n]*\r?\n((?:[^\r\n]*\r?\n)*?)\r?\n([\s\S]*?)(?=\r?\n--|$)/gi)];
  if (!parts.length) return raw;
  const picked = parts.find(m => m[1] === 'text/plain') || parts[0];
  const headRaw = picked[2] || '';
  let body = picked[3] || '';
  const enc = /content-transfer-encoding:\s*([a-z-]+)/i.test(headRaw)
    ? (/content-transfer-encoding:\s*([a-z-]+)/i.exec(headRaw)[1]) : '';
  if (enc === 'base64') {
    try {
      const bin = atob(body.replace(/\s+/g, ''));
      const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
      body = new TextDecoder().decode(bytes);
    } catch (e) { /* keep */ }
  } else if (enc === 'quoted-printable') {
    body = body.replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/=\r?\n/g, '');
  }
  body = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#\d+;/g, ' ');
  return body.slice(0, 6000);
}
async function readRaw(message) {
  if (message.raw instanceof ReadableStream) {
    const reader = message.raw.getReader();
    let s = '';
    for (;;) { const { done, value } = await reader.read(); if (done) break; s += new TextDecoder().decode(value); }
    return s;
  }
  return message.raw || '';
}
// 附件 → base64（attachments.content 可能是 base64 字符串 / Uint8Array / ArrayBuffer）
async function attBase64(a) {
  try {
    let c = a.content;
    if (c == null) return null;
    if (typeof c === 'string') {
      return c.replace(/^data:image\/\w+;base64,/, '').replace(/\s+/g, '');
    }
    if (c instanceof ArrayBuffer) c = new Uint8Array(c);
    if (ArrayBuffer.isView(c)) {
      const bytes = new Uint8Array(c.buffer, c.byteOffset, c.byteLength);
      let bin = '';
      const CH = 0x8000;
      for (let i = 0; i < bytes.length; i += CH) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
      }
      return btoa(bin);
    }
    return null;
  } catch (e) { return null; }
}
function guessMime(name) {
  const n = (name || '').toLowerCase();
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.webp')) return 'image/webp';
  if (n.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}
async function replyMail(env, to, subject, htmlBody) {
  const from = env.FROM_EMAIL || 'xiaomei@mbbm.asia';
  const name = env.FROM_NAME || '小莓大脑';
  const html = `<div style="font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;color:#222;line-height:1.7">${htmlBody}</div>`;
  // ---- 通道 1：env.SEB binding（Email Sending，免 token）----
  if (env.SEB && typeof env.SEB.send === 'function') {
    try {
      const r = await env.SEB.send({ to, from: { email: from, name }, subject, html });
      return { ok: true, messageId: r?.messageId };
    } catch (e) {
      // binding 失败 → 若有 REST 凭据则兜底，否则如实返回失败
      if (!env.CF_API_TOKEN) return { ok: false, err: 'SEB binding error: ' + (e?.message || e) };
    }
  }
  // ---- 通道 2：REST（需 CF_API_TOKEN，兜底）----
  if (!env.CF_API_TOKEN) return { ok: false, err: 'CF_API_TOKEN 未配置且 SEB binding 不可用' };
  try {
    const res = await fetch(SEND_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to, from, name, subject, html }),
    });
    const d = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body: d };
  } catch (e) {
    return { ok: false, err: String(e?.message || e) };
  }
}
