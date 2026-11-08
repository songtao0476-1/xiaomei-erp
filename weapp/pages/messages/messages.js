// v3.81 小程序消息中心（对齐 Web 端 /api/messages 系列）
const api = require('../../utils/request.js');
const { ensureLogin, toast } = require('../../utils/util.js');

function fmtTime(ts) {
  const n = Number(ts);
  if (!n) return '';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

const TYPE = { approval: '审批', system: '系统', stock: '库存', finance: '财务', sale: '销售' };

Page({
  data: { list: [], unread: 0, onlyUnread: false, loading: false, detail: null },

  onShow() { if (ensureLogin()) this.load(); },

  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  async load() {
    this.setData({ loading: true });
    try {
      const suffix = this.data.onlyUnread ? '&unread_only=1' : '';
      const [r, u] = await Promise.all([
        api.get('/api/messages?page=1&pageSize=30' + suffix),
        api.get('/api/messages/unread').catch(() => null),
      ]);
      const list = ((r && r.rows) || []).map((x) => ({
        id: x.id,
        title: x.title || '（无标题）',
        body: x.body || '',
        typeLabel: TYPE[x.type] || x.type || '消息',
        time: fmtTime(x.created_at),
        is_read: Number(x.is_read) || 0,
      }));
      this.setData({ list, unread: (u && u.n) || 0 });
    } catch (e) {
      toast(e.message || '消息加载失败');
      this.setData({ list: [] });
    } finally {
      this.setData({ loading: false });
    }
  },

  onToggle() { this.setData({ onlyUnread: !this.data.onlyUnread }, () => this.load()); },

  async onOpen(e) {
    const row = this.data.list[Number(e.currentTarget.dataset.i)];
    if (!row) return;
    this.setData({ detail: row });
    if (row.is_read) return;
    try {
      await api.post('/api/messages/read', { id: row.id });
      this.load();
    } catch (err) { /* 标记已读失败不阻断查看 */ }
  },

  async onReadAll() {
    try {
      await api.post('/api/messages/read-all', {});
      toast('已全部标记为已读');
      this.load();
    } catch (e) { toast(e.message || '操作失败'); }
  },

  closeDetail() { this.setData({ detail: null }); },

  noop() {},
});
