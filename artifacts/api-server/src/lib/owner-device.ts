import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { pool } from "@workspace/db";

export function ownerAppOnly(): boolean {
  return process.env.OWNER_APP_ONLY === "true";
}

const DEVICE_TOKEN_PATTERN = /^bl_device_[A-Za-z0-9_-]{43}$/;
export function hashOwnerSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function isOwnerActivationCodeValid(candidate: string): boolean {
  const expected = process.env.OWNER_DEVICE_SETUP_CODE ?? "";
  return ownerAppOnly() && /^[a-f0-9]{32,128}$/i.test(expected)
    && timingSafeEqual(Buffer.from(hashOwnerSecret(candidate)), Buffer.from(hashOwnerSecret(expected)));
}

// Single database row. A fresh environment code may replace an active device only
// when an operator explicitly enables replacement. The old token works until
// the new code is consumed atomically, and the code cannot be reused.
// The database never stores the actual activation code or device token.
export async function activateOwnerDevice(code: string): Promise<string | null> {
  if (!isOwnerActivationCodeValid(code)) return null;
  const token = "bl_device_" + randomBytes(32).toString("base64url");
  const result = await pool.query(
    `INSERT INTO owner_device_access (id, activation_code_hash, token_hash, activated_at)
     VALUES (1, $1, $2, now())
     ON CONFLICT (id) DO UPDATE SET activation_code_hash = EXCLUDED.activation_code_hash,
       token_hash = EXCLUDED.token_hash, activated_at = now()
     WHERE (owner_device_access.token_hash IS NULL OR $3::boolean)
       AND owner_device_access.activation_code_hash <> EXCLUDED.activation_code_hash
     RETURNING id`,
    [hashOwnerSecret(code), hashOwnerSecret(token), process.env.OWNER_DEVICE_ALLOW_REPLACE === "true"],
  );
  return result.rowCount === 1 ? token : null;
}

export async function isOwnerDeviceTokenValid(token: string): Promise<boolean> {
  if (!ownerAppOnly() || !DEVICE_TOKEN_PATTERN.test(token)) return false;
  const result = await pool.query(
    "SELECT 1 FROM owner_device_access WHERE id = 1 AND token_hash = $1",
    [hashOwnerSecret(token)],
  );
  return result.rowCount === 1;
}

export async function revokeOwnerDevice(): Promise<void> {
  await pool.query("UPDATE owner_device_access SET token_hash = NULL WHERE id = 1");
}
