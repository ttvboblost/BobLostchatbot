import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldIgnoreWhatsAppJid } from "./traffic-filter.js";
test("ignores status broadcasts before decryption, still permits group and linked-device protocol traffic",()=>{
  assert.equal(shouldIgnoreWhatsAppJid("status@broadcast"),true);
  assert.equal(shouldIgnoreWhatsAppJid("list@broadcast"),true);
  assert.equal(shouldIgnoreWhatsAppJid("test@g.us"),false);
  assert.equal(shouldIgnoreWhatsAppJid("test@s.whatsapp.net"),false);
  assert.equal(shouldIgnoreWhatsAppJid("test@lid"),false);
});
