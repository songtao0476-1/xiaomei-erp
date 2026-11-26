-- ============================================================================
-- v3.46 商品字段统一（用户需求：商品编码 / 商品名称 口径统一，商品编码+SKU+条形码 合并，
--        规格+机型+型号 合并）
-- ----------------------------------------------------------------------------
-- 统一后的口径（物理列名保持不变，零停机、零调用方改动）：
--   sku / material_code  ← 恒等的「商品编码」（sku 供存量 SQL 与安卓端复用，
--                          material_code 供打印/标签/导入导出复用 → 两者永远同值）
--   barcode              ← 「扫码别名」串（可多值，空格分隔）。商品编码本身由
--                          findProductByCode 的 sku/material_code 分支命中，不重复写入
--   spec                 ← 「规格 / 机型 / 型号」唯一权威列（三者在此合一）
--   model                ← 兼容镜像列（恒等于 spec，供存量打印/机型回退逻辑复用）
--
-- 三条铁律：
--   ① 非破坏性：只补齐空值；任何被合并掉的原值都会先并入「扫码别名」再统一，绝不静默丢数据。
--   ② 幂等：所有条件都能在重跑时判定为假（model 镜像后 spec=model，别名 NOT LIKE 自锁）。
--   ③ 与 schema.sql 并存：本文件对已有库跑 ALTER/UPDATE；schema.sql 只服务全新建库。
-- ============================================================================

-- ---------- ① 商品编码：material_code 为权威，空则依次取 sku、barcode ----------
UPDATE products SET material_code = TRIM(sku)
 WHERE TRIM(COALESCE(material_code, '')) = '' AND TRIM(COALESCE(sku, '')) <> '';

-- 与 JS 侧 normProductCode 同口径：多值条码取「首个 token」作商品编码，
-- 整串仍留在 barcode 列，故后续 token 依旧能被扫码命中（不会丢可追溯性）。
UPDATE products SET material_code = CASE
    WHEN instr(TRIM(barcode), ' ') > 0
      THEN substr(TRIM(barcode), 1, instr(TRIM(barcode), ' ') - 1)
    ELSE TRIM(barcode) END
 WHERE TRIM(COALESCE(material_code, '')) = '' AND TRIM(COALESCE(barcode, '')) <> '';

-- ---------- ② 被合并掉的旧 sku 值先并入「扫码别名」，保证扫码仍能命中 ----------
UPDATE products
   SET barcode = TRIM(COALESCE(barcode, '')) ||
                 CASE WHEN TRIM(COALESCE(barcode, '')) = '' THEN '' ELSE ' ' END ||
                 TRIM(sku)
 WHERE TRIM(COALESCE(material_code, '')) <> ''
   AND TRIM(COALESCE(sku, '')) <> ''
   AND TRIM(sku) <> TRIM(material_code)
   AND (' ' || TRIM(COALESCE(barcode, '')) || ' ') NOT LIKE ('% ' || TRIM(sku) || ' %');

-- ---------- ③ sku 对齐 material_code（商品编码三列同源）----------
UPDATE products SET sku = material_code
 WHERE TRIM(COALESCE(material_code, '')) <> ''
   AND TRIM(COALESCE(sku, '')) <> TRIM(material_code);

-- ---------- ④ 规格 / 机型 / 型号 合并到 spec ----------
-- spec 空 → 取 model
UPDATE products SET spec = TRIM(model)
 WHERE TRIM(COALESCE(spec, '')) = '' AND TRIM(COALESCE(model, '')) <> '';

-- 两者都有且不同 → 合并保留（不丢任何一侧）
UPDATE products SET spec = TRIM(spec) || ' / ' || TRIM(model)
 WHERE TRIM(COALESCE(spec, '')) <> ''
   AND TRIM(COALESCE(model, '')) <> ''
   AND TRIM(spec) <> TRIM(model);

-- ---------- ⑤ model 镜像 spec（兼容列恒等，供存量打印/回退逻辑复用）----------
UPDATE products SET model = spec
 WHERE TRIM(COALESCE(spec, '')) <> '' AND TRIM(COALESCE(model, '')) <> TRIM(spec);
