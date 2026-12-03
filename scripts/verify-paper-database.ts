/** Real PostgreSQL integration checks. Uses and drops its own random schema. */
import "../src/server/jobs/load-env";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import type { PrismaClient, Prisma } from "@prisma/client";
import type { EngineState } from "../src/lib/strategy/engine";

async function main() {
  const original = process.env.DATABASE_URL;
  assert(original, "DATABASE_URL is required");
  const schema = `paper_verify_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: original, connectionTimeoutMillis: 5000 });
  let prisma: PrismaClient | undefined;
  let created = false;
  let failures = 0;
  try {
    await admin.connect();
    console.log("Database:", (await admin.query("select version()")).rows[0].version);
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await admin.query(`SET search_path TO "${schema}"`);
    const migrations = path.resolve("prisma/migrations");
    for (const dir of (await readdir(migrations)).sort()) {
      if (!/^\d/.test(dir)) continue;
      await admin.query(await readFile(path.join(migrations, dir, "migration.sql"), "utf8"));
    }
    const url = new URL(original);
    url.searchParams.set("schema", schema);
    url.searchParams.set("connection_limit", "16");
    process.env.DATABASE_URL = url.toString();
    prisma = (await import("../src/lib/prisma")).prisma;
    const db = prisma;
    const { advanceSession } = await import("../src/lib/paper/advance");
    const { createInitialState } = await import("../src/lib/strategy/engine");
    const { POST: stopSession } = await import("../src/app/api/paper/[sessionId]/stop/route");
    const { POST: resetSession } = await import("../src/app/api/paper/[sessionId]/reset/route");
    const { NextRequest } = await import("next/server");

    // Failures originate inside PostgreSQL, after the app has updated the
    // session. Sequence increments survive rollback for a fail-once race.
    await admin.query(`
      CREATE TABLE fault (target text, operation text, mode text);
      CREATE SEQUENCE fault_attempt;
      CREATE FUNCTION inject_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE selected_mode text;
      BEGIN
        SELECT mode INTO selected_mode FROM fault WHERE target = TG_TABLE_NAME AND operation = TG_OP LIMIT 1;
        IF selected_mode = 'always' THEN
          RAISE EXCEPTION 'injected database write failure' USING ERRCODE = '23514';
        ELSIF selected_mode = 'once' THEN
          IF nextval('fault_attempt') = 1 THEN
            RAISE EXCEPTION 'injected database write failure' USING ERRCODE = '23514';
          END IF;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER trade_fault BEFORE INSERT OR UPDATE ON "PaperTrade" FOR EACH ROW EXECUTE FUNCTION inject_fault();
      CREATE TRIGGER session_fault BEFORE UPDATE ON "PaperSession" FOR EACH ROW EXECUTE FUNCTION inject_fault();
    `);
    const fault = async (target: string, operation: string, mode = "always") => {
      await admin.query("TRUNCATE fault; ALTER SEQUENCE fault_attempt RESTART WITH 1");
      await admin.query("INSERT INTO fault VALUES ($1,$2,$3)", [target, operation, mode]);
    };
    const clearFault = async () => { await admin.query("TRUNCATE fault"); };
    const strategy = await db.strategy.create({ data: { name: "isolated database verification", nodes: [], edges: [] } });
    const session = async () => {
      const state = createInitialState();
      state.pendingActions = [{ type: "OPEN", side: "long", qty: 1, sourceNodeId: "test" }];
      return db.paperSession.create({ data: { strategyId: strategy.id, status: "running", engineState: JSON.parse(JSON.stringify(state)) as Prisma.InputJsonValue } });
    };
    const bars = [100, 110, 120].map((price, i) => ({ openTime: new Date(Date.UTC(2026, 0, 1, i)), open: price, high: price, low: price, close: price, volume: 10 }));
    const snapshot = (id: string) => db.paperSession.findUniqueOrThrow({ where: { id }, include: { trades: { orderBy: { entryTime: "asc" } } } });
    const test = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); console.log(`PASS ${name}`); }
      catch (error) { failures++; console.error(`FAIL ${name}:`, error instanceof Error ? error.message : error); }
      finally { await clearFault(); }
    };

    await test("paper sizes full equity at the fill, rejects an unfunded BTC and preserves a fixed fraction", async () => {
      const price = 60_000;
      const bar = { ...bars[0], open: price, high: price, low: price, close: price };
      for (const qty of [undefined, 1, 0.05]) {
        const state = createInitialState(10_000);
        state.pendingActions = [{ type: "OPEN", side: "long", ...(qty === undefined ? { qtyType: "fullEquity" } : { qty }), sourceNodeId: "capital-check" }];
        const row = await db.paperSession.create({ data: { strategyId: strategy.id, status: "running",
          engineState: JSON.parse(JSON.stringify(state)) as Prisma.InputJsonValue } });
        await advanceSession(row.id, [bar]);
        const saved = await snapshot(row.id);
        const expected = qty === 1 ? 0 : qty ?? 10_000 / price;
        assert.equal(saved.trades.length, expected ? 1 : 0);
        if (qty === undefined) {
          // Prisma's JSON transport can round the last decimal of a repeating fraction.
          assert.ok(Math.abs(saved.positionQty * price - 10_000) < 1e-9);
          assert.ok(Math.abs(saved.trades[0].qty * price - 10_000) < 1e-9);
        } else {
          assert.equal(saved.positionQty, expected);
          if (expected) assert.equal(saved.trades[0].qty, expected);
        }
      }
    });

    await test("12 concurrent advances of identical bars produce exactly one fill", async () => {
      for (let round = 0; round < 5; round++) {
        const s = await session();
        const results = await Promise.all(Array.from({ length: 12 }, () => advanceSession(s.id, bars)));
        assert.equal(results.filter(r => r.kind === "advanced").length, 1);
        const final = await snapshot(s.id);
        assert.equal(final.trades.length, 1);
        assert.equal(final.trades[0].entryPrice, 100);
        assert.equal(final.equity, 10020);
        assert.equal(final.barCursor?.getTime(), bars[2].openTime.getTime());
      }
    });
    await test("overlapping prefix batches converge without duplicate fills", async () => {
      for (let round = 0; round < 5; round++) {
        const s = await session();
        await Promise.all([advanceSession(s.id, bars.slice(0, 1)), advanceSession(s.id, bars.slice(0, 2)), advanceSession(s.id, bars)]);
        const final = await snapshot(s.id);
        assert.equal(final.trades.length, 1);
        assert.equal(final.equity, 10020);
        assert.equal(final.barCursor?.getTime(), bars[2].openTime.getTime());
      }
    });
    await test("failed insert rolls back the entire session; retry inserts once", async () => {
      const s = await session();
      const before = await snapshot(s.id);
      await fault("PaperTrade", "INSERT");
      await assert.rejects(advanceSession(s.id, bars), /injected database write failure/);
      assert.deepEqual(await snapshot(s.id), before);
      await clearFault();
      await advanceSession(s.id, bars);
      await advanceSession(s.id, bars);
      assert.equal((await snapshot(s.id)).trades.length, 1);
    });
    await test("one database failure among concurrent writers recovers without loss", async () => {
      const s = await session();
      await fault("PaperTrade", "INSERT", "once");
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => advanceSession(s.id, bars)));
      assert.equal(results.filter(r => r.status === "rejected").length, 1);
      const final = await snapshot(s.id);
      assert.equal(final.trades.length, 1);
      assert.equal(final.equity, 10020);
    });
    await test("failed close rolls back position and cursor; retry closes once", async () => {
      const s = await session();
      await advanceSession(s.id, bars.slice(0, 1));
      const opened = await snapshot(s.id);
      const state = opened.engineState as unknown as EngineState;
      state.pendingActions = [{ type: "CLOSE", reason: "signal", exitPrice: 0, sourceNodeId: "test" }];
      await db.paperSession.update({ where: { id: s.id }, data: { engineState: JSON.parse(JSON.stringify(state)) } });
      const before = await snapshot(s.id);
      await fault("PaperTrade", "UPDATE");
      await assert.rejects(advanceSession(s.id, bars.slice(1)), /injected database write failure/);
      assert.deepEqual(await snapshot(s.id), before);
      await clearFault();
      await advanceSession(s.id, bars.slice(1));
      await advanceSession(s.id, bars.slice(1));
      const final = await snapshot(s.id);
      assert.equal(final.trades.length, 1);
      assert.equal(final.trades[0].pnl, 10);
      assert.equal(final.equity, 10010);
      assert.equal(final.positionSide, null);
    });
    await test("stop failure leaves both trade and session unchanged", async () => {
      const s = await session();
      await advanceSession(s.id, bars.slice(0, 1));
      const before = await snapshot(s.id);
      await fault("PaperSession", "UPDATE");
      await assert.rejects(stopSession(new NextRequest("http://localhost/api/paper/test/stop", { method: "POST" }), { params: Promise.resolve({ sessionId: s.id }) }), /injected database write failure/);
      assert.deepEqual(await snapshot(s.id), before);
      await clearFault();
      await stopSession(new NextRequest("http://localhost/api/paper/test/stop", { method: "POST" }), { params: Promise.resolve({ sessionId: s.id }) });
      const final = await snapshot(s.id);
      assert.equal(final.status, "stopped");
      assert.equal(final.positionSide, null);
      assert.notEqual(final.trades[0].exitTime, null);
    });
    await test("stop racing eight advances always ends flat with consistent trades", async () => {
      for (let round = 0; round < 10; round++) {
        const s = await session();
        await advanceSession(s.id, bars.slice(0, 1));
        const stop = () => stopSession(new NextRequest("http://localhost/api/paper/test/stop", { method: "POST" }), { params: Promise.resolve({ sessionId: s.id }) });
        const advance = () => advanceSession(s.id, bars.slice(1));
        if (round % 2) await Promise.all([stop(), ...Array.from({ length: 8 }, advance)]);
        else await Promise.all([...Array.from({ length: 8 }, advance), stop()]);
        const final = await snapshot(s.id);
        assert.equal(final.status, "stopped");
        assert.equal(final.positionSide, null);
        assert.equal(final.trades.length, 1);
        assert.notEqual(final.trades[0].exitTime, null);
        assert.equal(final.realizedPnl, final.trades[0].pnl);
        assert.equal(final.equity, 10000 + final.trades[0].pnl);
        assert.equal((final.engineState as unknown as EngineState).position, null);
      }
    });
    await test("reset queued behind an advance removes the newly committed fill", async () => {
      const s = await session();
      // Skip market-data lookup: this check exercises only session/trade locking.
      await db.paperSession.update({ where: { id: s.id }, data: { instrument: "TEST" } });
      const waitForBlocked = async (count: number) => {
        for (let attempt = 0; attempt < 300; attempt++) {
          const result = await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE $1", [`%${schema}%`]);
          if (result.rows[0].n >= count) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`Expected ${count} blocked database writers`);
      };
      await admin.query("BEGIN");
      const pending: Promise<unknown>[] = [];
      try {
        await admin.query('SELECT id FROM "PaperSession" WHERE id = $1 FOR UPDATE', [s.id]);
        pending.push(advanceSession(s.id, bars));
        await waitForBlocked(1);
        pending.push(resetSession(new NextRequest("http://localhost/api/paper/test/reset", { method: "POST" }), { params: Promise.resolve({ sessionId: s.id }) }));
        await waitForBlocked(2);
        await admin.query("COMMIT");
        await Promise.all(pending);
      } finally {
        await admin.query("ROLLBACK");
        await Promise.allSettled(pending);
      }
      const final = await snapshot(s.id);
      assert.equal(final.status, "idle");
      assert.equal(final.barCursor, null);
      assert.equal(final.engineState, null);
      assert.equal(final.trades.length, 0);
    });
    assert.equal(failures, 0, `${failures} real database check(s) failed`);
  } finally {
    await prisma?.$disconnect();
    if (created) {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      console.log("Removed isolated verification schema.");
    }
    await admin.end();
    process.env.DATABASE_URL = original;
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
