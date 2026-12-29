import test from "node:test";
import assert from "node:assert/strict";
import { validateSupabaseSessionUrl } from "./supabase-url";

const ref = "abcdefghijklmnopqrst";
const url = "postgresql://postgres." + ref + ":dummy%40secret@aws-0-example.pooler.supabase.com:5432/postgres";

test("accepts selected session pooler, strips URI overrides", () => {
  assert.equal(validateSupabaseSessionUrl(url + "?sslmode=disable&host=evil.example", ref), url);
});
test("diagnoses direct and transaction pooler without disclosing values", () => {
  assert.throws(() => validateSupabaseSessionUrl(url.replace("aws-0-example.pooler.supabase.com", "db.example.supabase.co"), ref), /host must be/);
  assert.throws(() => validateSupabaseSessionUrl(url.replace(":5432", ":6543"), ref), /port must be 5432/);
});
test("diagnoses wrong project or password placeholder", () => {
  assert.throws(() => validateSupabaseSessionUrl(url.replace(ref, "wrongproject"), ref), /user must be/);
  assert.throws(() => validateSupabaseSessionUrl(url.replace("dummy%40secret", "%5BYOUR-PASSWORD%5D"), ref), /password is missing or still a placeholder/);
});
test("does not include supplied credentials in validation errors", () => {
  assert.throws(() => validateSupabaseSessionUrl(url.replace(":5432", ":6543"), ref), err => err instanceof Error && !err.message.includes("dummy") && !err.message.includes("secret"));
});
