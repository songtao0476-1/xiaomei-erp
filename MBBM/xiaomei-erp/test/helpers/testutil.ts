// 小莓进销存 —— 测试公共工具：内存库 fixture + 断言 + 常用数据构造
import { buildStoreDB } from "./schema.ts";
import * as _store from "../../worker/src/store.js";

// store.js 为无类型 JS 模块，测试层统一放宽类型，避免 TS 对参数形状上报边缘错误
export const store = _store as any;

export function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error("[ASSERT-FAIL] " + msg);
}

export function eq(actual: unknown, expected: unknown, msg: string): void {
  if (actual !== expected) {
    throw new Error(
      `[EQ-FAIL] ${msg}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`,
    );
  }
}

// 新 fixture：每次独立内存库（34 表同构），互不影响
export class Fixture {
  db: ReturnType<typeof buildStoreDB>;
  store = store; // 兼容既有测试的 fx.store 写法
  constructor() {
    this.db = buildStoreDB();
  }
}

export function newFixture(): Fixture {
  return new Fixture();
}

// ---- 常用数据构造：返回各实体 id ----
export async function mkUser(fx: Fixture, email: string, pass = "x"): Promise<number> {
  const id = await fx.store.createUser(fx.db, { email, name: email.split("@")[0], biz_name: "", pass_hash: pass });
  return id;
}

export async function mkCategory(fx: Fixture, owner: number, name: string, sort = 0): Promise<number> {
  return await fx.store.createCategory(fx.db, owner, name, sort);
}

export async function mkWarehouse(fx: Fixture, owner: number, name: string, location = ""): Promise<number> {
  return await fx.store.createWarehouse(fx.db, owner, name, location);
}

export async function mkProduct(
  fx: Fixture,
  owner: number,
  data: Record<string, unknown>,
): Promise<number> {
  return await fx.store.createProduct(fx.db, owner, data);
}

export async function mkAutoProduct(
  fx: Fixture,
  owner: number,
  catId: number,
  name = "测试商品A",
  cost = 10,
  price = 20,
  extra: Record<string, unknown> = {},
): Promise<number> {
  return await fx.store.createProduct(fx.db, owner, {
    name,
    category_id: catId,
    sku: `SKU-${name}-${Math.random().toString(36).slice(2, 6)}`,
    unit: "个",
    cost_price: cost,
    sale_price: price,
    safety_stock: 5,
    ...extra,
  });
}

// 维护库存行（直接经 store API 调整，模拟建账）
export async function seedStock(
  fx: Fixture,
  owner: number,
  productId: number,
  warehouseId: number,
  qty: number,
): Promise<void> {
  await fx.store.adjustInventory(fx.db, owner, productId, warehouseId, qty, "test-seed");
}

// 便捷查询原始表（读断言中间态）
export function rawRows(fx: Fixture, sql: string, params: unknown[] = []): Record<string, unknown>[] {
  return fx.db.prepare(sql).bind(...params).all().results;
}

// 便捷计数（返回 number）
export function countRows(fx: Fixture, sql: string, params: unknown[] = []): number {
  const row = rawRows(fx, sql, params)[0];
  return Number((row && (row.c ?? row.count ?? 0)) || 0);
}
