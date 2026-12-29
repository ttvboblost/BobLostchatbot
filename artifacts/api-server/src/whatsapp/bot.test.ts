import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createResilientSocketAdapter,
  extractMentionedJids,
  hasNormalUserContent,
  isManualIncomingMessage,
  normalizeParticipant,
} from "./bot.js";
import type { ActiveSocket } from "./state.js";

test("reads and deduplicates participant JIDs from Baileys mention context", () => {
  assert.deepEqual(
    extractMentionedJids({
      extendedTextMessage: {
        text: "Are you there?",
        contextInfo: {
          mentionedJid: [
            "5511999990001@s.whatsapp.net",
            "5511999990001@s.whatsapp.net",
            "5511999990002@lid",
          ],
        },
      },
    }),
    ["5511999990001@s.whatsapp.net", "5511999990002@lid"],
  );
});

test("counts stickers as user activity but ignores protocol and system events", () => {
  assert.equal(hasNormalUserContent({ stickerMessage: { mimetype: "image/webp" } }), true);
  assert.equal(hasNormalUserContent({ imageMessage: { caption: "hello" } }), true);
  assert.equal(hasNormalUserContent({ protocolMessage: {} }), false);
  assert.equal(
    hasNormalUserContent({ extendedTextMessage: { text: "system event" } }, 7),
    false,
  );
});

test("retries a transient Baileys send after reconnect with the same message ID", async () => {
  const destinations: string[] = [];
  const messageIds: string[] = [];
  const firstSocket: ActiveSocket = {
    sendMessage: async (
      jid: string,
      _content: { text: string; mentions?: string[] },
      options?: { messageId?: string },
    ) => {
      destinations.push(jid);
      messageIds.push(options?.messageId ?? "");
      throw Object.assign(new Error("Connection Closed"), {
        output: { statusCode: 428 },
      });
    },
    groupMetadata: async () => ({ subject: "test" }),
    logout: async () => {},
    end: () => {},
  };
  const secondSocket: ActiveSocket = {
    ...firstSocket,
    sendMessage: async (
      jid: string,
      _content: { text: string; mentions?: string[] },
      options?: { messageId?: string },
    ) => {
      destinations.push(jid);
      messageIds.push(options?.messageId ?? "");
      return { key: { id: options?.messageId } };
    },
  };
  let activeSnapshot = { socket: firstSocket, generation: 1 };
  const adapter = createResilientSocketAdapter(
    () => activeSnapshot,
    async (generation) => {
      assert.equal(generation, 1);
      activeSnapshot = { socket: secondSocket, generation: 2 };
      return activeSnapshot;
    },
  );

  const result = await adapter.sendMessage(
    "120000000-123@g.us",
    { text: "reply", mentions: ["5511999990001@s.whatsapp.net"] },
    { messageId: "BAE5A1B2C3D4E5F6" },
  );

  assert.deepEqual(destinations, ["120000000-123@g.us", "120000000-123@g.us"]);
  assert.deepEqual(messageIds, ["BAE5A1B2C3D4E5F6", "BAE5A1B2C3D4E5F6"]);
  assert.deepEqual(result, { key: { id: "BAE5A1B2C3D4E5F6" } });
  assert.deepEqual(adapter.getSendDiagnostics?.(), {
    connected: true,
    generation: 2,
  });
});

test("accepts manually sent commands from linked account but not bot reply IDs", () => {
  assert.equal(isManualIncomingMessage({ fromMe: true, id: "MANUAL" }), true);
  assert.equal(isManualIncomingMessage({ fromMe: true, id: "BAE5B10C" + "A".repeat(24) }), false);
  assert.equal(isManualIncomingMessage({ fromMe: false, id: "BAE5B10C" + "A".repeat(24) }), true);
  assert.equal(normalizeParticipant("5511912345678:2@s.whatsapp.net"), "5511912345678@s.whatsapp.net");
  assert.equal(normalizeParticipant("12345@lid"), "12345@lid");
  assert.equal(normalizeParticipant("12345@g.us"), null);
});
test("reactions, edits, and device metadata do not remove AFK", () => {
  assert.equal(hasNormalUserContent({ reactionMessage: {} }), false);
  assert.equal(hasNormalUserContent({ protocolMessage: { editedMessage: { conversation: "edited" } } }), false);
  assert.equal(hasNormalUserContent({ messageContextInfo: {}, senderKeyDistributionMessage: {} }), false);
  assert.equal(hasNormalUserContent({ conversation: "ola" }), true);
});
