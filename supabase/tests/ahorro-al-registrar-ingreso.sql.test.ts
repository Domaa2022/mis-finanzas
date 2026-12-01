// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "@/lib/dates";
import { asUser, createTestDb, createUser, n, one, type Db } from "./harness";

const ANA = "11111111-1111-1111-1111-111111111111";
const CORRIENTE = "aaaaaaaa-0000-0000-0000-000000000001";
const OTRA = "aaaaaaaa-0000-0000-0000-000000000002";
const AHORRO = "aaaaaaaa-0000-0000-0000-000000000003";

let db: Db;
let today: string;
let sueldo: string;

beforeAll(async () => {
  db = await createTestDb();
  await createUser(db, ANA);
  today = (await one<{ d: string }>(db, "select user_today($1)::text d", [ANA])).d;
  sueldo = (await one<{ id: string }>(db, "select id from categories where user_id = $1 and kind = 'income' limit 1", [ANA])).id;
}, 60_000);

beforeEach(async () => {
  await db.exec("delete from savings_schedules; delete from transactions; delete from notifications; delete from accounts;");
  await db.query(
    `insert into accounts (id, user_id, name, type, currency, color, initial_balance_cents) values
      ($1, $4, 'Corriente', 'checking', 'HNL', '#1D4ED8', 0),
      ($2, $4, 'Otra', 'checking', 'HNL', '#334155', 0),
      ($3, $4, 'Ahorro', 'savings', 'HNL', '#0F766E', 0)`,
    [CORRIENTE, OTRA, AHORRO, ANA],
  );
});

/** Programación cuyo aporte tocaba hoy y está esperando el ingreso. */
async function dueToday(wait = true): Promise<string> {
  const r = await one<{ id: string }>(
    db,
    `insert into savings_schedules (user_id, to_account_id, account_id, mode, amount_cents, frequency, days, ends)
     values ($1, $2, $3, 'fixed', 30000, 'monthly', '{-1}', 'never') returning id`,
    [ANA, AHORRO, CORRIENTE],
  );
  await db.query("update savings_schedules set next_run_on = $2, last_run_on = $3, wait_for_income = $4 where id = $1", [
    r.id,
    today,
    addDays(today, -20),
    wait,
  ]);
  return r.id;
}

/** Registra un ingreso con la sesión de Ana, como lo hace la app. */
const registerIncome = (account = CORRIENTE, date = today) =>
  asUser(db, ANA, (tx) =>
    tx.query("insert into transactions (account_id, kind, amount_cents, occurred_on, category_id) values ($1, 'income', 1500000, $2, $3)", [
      account,
      date,
      sueldo,
    ]),
  );
const saved = () => one<{ b: string }>(db, "select balance_cents b from account_balances where account_id = $1", [AHORRO]).then((r) => n(r.b));

describe("al registrar un ingreso", () => {
  it("aparta en ese momento el ahorro que esperaba el ingreso", async () => {
    const id = await dueToday();
    await registerIncome();
    expect(await saved()).toBe(30000);
    const s = await one<{ next: string }>(db, "select next_run_on::text next from savings_schedules where id = $1", [id]);
    expect(s.next > today).toBe(true);
  });

  it("solo procesa las programaciones de la cuenta donde entró el ingreso", async () => {
    await dueToday();
    await registerIncome(OTRA);
    expect(await saved()).toBe(0);
  });

  it("no toca programaciones cuyo aporte aún no llega", async () => {
    const id = await dueToday();
    await db.query("update savings_schedules set next_run_on = $2 where id = $1", [id, addDays(today, 5)]);
    await registerIncome();
    expect(await saved()).toBe(0);
  });

  it("no toca programaciones que no esperan el ingreso (las corre el job)", async () => {
    await dueToday(false);
    await registerIncome();
    expect(await saved()).toBe(0);
  });

  it("si no se puede apartar, el ingreso se guarda igual", async () => {
    const id = await dueToday();
    await db.query("update accounts set archived_at = now() where id = $1", [AHORRO]);
    await registerIncome();
    const r = await one<{ c: number }>(db, "select count(*)::int c from transactions where kind = 'income'");
    expect(r.c).toBe(1);
    // Cuenta de ahorro archivada: la programación se pausa.
    const s = await one<{ active: boolean }>(db, "select active from savings_schedules where id = $1", [id]);
    expect(s.active).toBe(false);
  });
});
