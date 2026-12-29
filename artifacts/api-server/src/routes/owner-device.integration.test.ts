import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

const adminToken = process.env.ADMIN_TOKEN ?? "";
const integrationEnabled = Boolean(process.env.DATABASE_URL && adminToken.length >= 32 && (process.env.SESSION_SECRET?.length ?? 0) >= 32);

test("personal Android activation is single-device, revocable, and disables browser sign-in", { skip: !integrationEnabled }, async () => {
  const [{ default: app }, { pool }, { migrateDatabase }] = await Promise.all([
    import("../app.js"), import("@workspace/db"), import("../lib/migrations.js"),
  ]);
  // This test uses CI's disposable integration database, never a configured production device.
  const existingTable = await pool.query("SELECT to_regclass('owner_device_access') AS name");
  if (existingTable.rows[0]?.name) {
    const existing = await pool.query("SELECT 1 FROM owner_device_access");
    assert.equal(existing.rowCount, 0, "Owner-device integration tests require an empty disposable database.");
  }
  await migrateDatabase();
  const priorMode = process.env.OWNER_APP_ONLY;
  const priorCode = process.env.OWNER_DEVICE_SETUP_CODE;
  const priorReplace = process.env.OWNER_DEVICE_ALLOW_REPLACE;
  delete process.env.OWNER_DEVICE_ALLOW_REPLACE;
  const code = randomBytes(32).toString("hex");
  const otherCode = randomBytes(32).toString("hex");
  process.env.OWNER_APP_ONLY = "true";
  process.env.OWNER_DEVICE_SETUP_CODE = code;
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const activate = (value: string) => fetch(base + "/api/owner/activate", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: value }),
  });
  const getSession = (token: string) => fetch(base + "/api/admin/session", { headers: { authorization: "Bearer " + token } });
  const revoke = (token: string) => fetch(base + "/api/owner/revoke", { method: "POST", headers: { authorization: "Bearer " + token } });
  try {
    assert.equal((await fetch(base + "/api/admin/session")).status, 401);
    assert.equal((await fetch(base + "/api/status")).status, 401);
    assert.equal((await fetch(base + "/api/admin/session/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: adminToken }) })).status, 404);
    assert.equal((await fetch(base + "/api/admin/session/google/available")).status, 404);
    assert.equal((await activate("0".repeat(64))).status, 403);
    const results = await Promise.all([activate(code), activate(code)]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 403]);
    const payload = await results.find(r => r.status === 201)!.json() as { data: { token: string } };
    const token = payload.data.token;
    assert.match(token, /^bl_device_[A-Za-z0-9_-]{43}$/);
    assert.equal((await getSession(token)).status, 200);
    assert.equal((await fetch(base + "/api/status", { headers: { authorization: "Bearer " + token } })).status, 200);
    assert.equal((await fetch(base + "/api/admin/commands", { headers: { authorization: "Bearer " + token } })).status, 200);
    const saved = await pool.query("SELECT activation_code_hash, token_hash FROM owner_device_access WHERE id = 1");
    assert.notEqual(saved.rows[0]?.activation_code_hash, code);
    assert.notEqual(saved.rows[0]?.token_hash, token);
    process.env.OWNER_DEVICE_SETUP_CODE = otherCode;
    assert.equal((await activate(otherCode)).status, 403);
    assert.equal((await revoke(token)).status, 401);
    assert.equal((await revoke(adminToken)).status, 200);
    assert.equal((await getSession(token)).status, 401);
    process.env.OWNER_DEVICE_SETUP_CODE = code;
    assert.equal((await activate(code)).status, 403);
    process.env.OWNER_DEVICE_SETUP_CODE = otherCode;
    const replacement = await activate(otherCode);
    assert.equal(replacement.status, 201);
    const second = await replacement.json() as { data: { token: string } };
    assert.equal((await getSession(second.data.token)).status, 200);
    assert.equal((await getSession(token)).status, 401);
    const { activateOwnerDevice } = await import("../lib/owner-device.js");
    const upgradeCode = randomBytes(32).toString("hex");
    process.env.OWNER_DEVICE_SETUP_CODE = upgradeCode;
    process.env.OWNER_DEVICE_ALLOW_REPLACE = "true";
    assert.equal((await getSession(second.data.token)).status, 200, "Old device remains active before upgrade.");
    const concurrent = await Promise.all([activateOwnerDevice(upgradeCode), activateOwnerDevice(upgradeCode)]);
    const nextToken = concurrent.find(Boolean);
    assert.equal(concurrent.filter(Boolean).length,1);
    assert.ok(nextToken);
    assert.equal((await getSession(second.data.token)).status,401);
    assert.equal((await getSession(nextToken)).status,200);
    assert.equal(await activateOwnerDevice(upgradeCode),null);
  } finally {
    await pool.query("DELETE FROM owner_device_access WHERE id = 1");
    if (priorMode === undefined) delete process.env.OWNER_APP_ONLY; else process.env.OWNER_APP_ONLY = priorMode;
    if (priorReplace === undefined) delete process.env.OWNER_DEVICE_ALLOW_REPLACE; else process.env.OWNER_DEVICE_ALLOW_REPLACE = priorReplace;
    if (priorCode === undefined) delete process.env.OWNER_DEVICE_SETUP_CODE; else process.env.OWNER_DEVICE_SETUP_CODE = priorCode;
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.end();
  }
});
