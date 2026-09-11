# 自动化执行记忆：D1 额度重置后两段验证（销售退货 E2E）

## 2026-09-05 08:05 (UTC 午夜后首跑)
- 结论：**D1 配额已恢复，全部接口 200，零 1101/500**。
- A 登录：HTTP 200，JSON 含 token（每次登录 token 均变化，需现取现用，勿缓存）。
- B E2E 全链路通过：
  - 商品 11（奥利奥饼干）期初库存 1999 → 销售出库 2 → 退货入库 1 → 期末 1998，数值完全吻合。
  - 销售单 SA-20260905-002 (id=18, total=200)，确认 OK。
  - returnable 返回明细含 src_item_id=19（确认后剩余可退 1，说明额度正确扣减）。
  - 退货单 RT-20260905-002 (id=2, total=100, status=confirmed, reason=质量)。
- 关键接口结构：/api/products → rows[].total_qty；/api/returns → rows[]；POST confirm 返回 {ok:true}。
- 注意：E2E 会在库里持续新增销售/退货单（本次 id 18、2），测试账号 mbbm/1234，工作区「松涛商贸中心」。
