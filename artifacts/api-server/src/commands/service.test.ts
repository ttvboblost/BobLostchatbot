import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

const canRunDatabaseTest = Boolean(process.env["DATABASE_URL"]);
let closeDatabase: (() => Promise<void>) | undefined;

test(
  "persists command state and sends replies only to its authorized source group",
  { skip: !canRunDatabaseTest },
  async () => {
    const {
      authorizedGroupsTable,
      commandLogsTable,
      commandsTable,
      db,
      pool,
      replyOutboxTable,
    } = await import("@workspace/db");
    const { and, eq, inArray } = await import("drizzle-orm");
    const { processIncomingCommand, retryPendingReplies, recordReplyAcknowledgment, upsertBotSettings } = await import("./service.js");
    closeDatabase = () => pool.end();

    const groupId = `${randomUUID().replaceAll("-", "")}-test@g.us`;
    const blockedGroupId = `${randomUUID().replaceAll("-", "")}-blocked@g.us`;
    const name = `test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const replies: Array<{ jid: string; text: string }> = [];
    let primaryError: unknown;
    const socket = {
      sendMessage: async (jid: string, content: { text: string }) => {
        if (content.text === "SIMULATED_SEND_FAILURE") {
          throw Object.assign(new Error("Connection Closed"), {
            code: "EPIPE",
            output: { statusCode: 428 },
          });
        }
        replies.push({ jid, text: content.text });
        return { key: { id: "test" } };
      },
      getSendDiagnostics: () => ({ connected: true, generation: 7 }),
      groupMetadata: async () => ({ subject: "Test group" }),
      logout: async () => {},
      end: () => {},
    };

    try {
      await upsertBotSettings();
      await db.insert(authorizedGroupsTable).values({
        groupId,
        groupName: "Test group",
        isAuthorized: true,
      });
      await db.insert(commandsTable).values({
        name,
        description: "temporary integration test",
        responseContent: "Olá {nome} em {grupo} ({data} {hora})",
        isActive: false,
      });

      await processIncomingCommand({
        socket,
        groupId,
        senderJid: "5511999999999@s.whatsapp.net",
        senderName: "Ana",
        text: `!${name}`,
      });
      assert.equal(replies.length, 0, "inactive commands must not reply");

      await db
        .update(commandsTable)
        .set({ isActive: true })
        .where(eq(commandsTable.name, name));
      await processIncomingCommand({
        socket,
        groupId,
        senderJid: "5511999999999@s.whatsapp.net",
        senderName: "Ana",
        text: `!${name}`,
      });
      assert.equal(replies.length, 1);
      assert.equal(replies[0]?.jid, groupId);
      assert.match(
        replies[0]?.text ?? "",
        /Olá Ana em Test group \(\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\)/,
      );

      await processIncomingCommand({
        socket,
        groupId,
        senderJid: "5511999999999@s.whatsapp.net",
        senderName: "Ana",
        text: "!menu",
      });
      assert.equal(replies.length, 2);
      assert.equal(replies[1]?.jid, groupId);
      assert.match(replies[1]?.text ?? "", new RegExp(`!${name}`));

      await processIncomingCommand({
        socket,
        groupId,
        senderJid: "5511999999999@s.whatsapp.net",
        senderName: "Ana",
        text: "!comandos",
      });
      assert.equal(replies.length, 3);
      assert.equal(replies[2]?.jid, groupId);
      assert.match(replies[2]?.text ?? "", new RegExp(`!${name}`));

      await db
        .update(commandsTable)
        .set({ responseContent: "SIMULATED_SEND_FAILURE" })
        .where(eq(commandsTable.name, name));
      await processIncomingCommand({
        socket,
        groupId,
        senderJid: "5511999999999@s.whatsapp.net",
        senderName: "Ana",
        text: `!${name}`,
      });
      assert.equal(replies.length, 3, "failed sends must not be marked as delivered");

      await processIncomingCommand({
        socket,
        groupId: blockedGroupId,
        senderJid: "5511888888888@s.whatsapp.net",
        senderName: "Bruno",
        text: `!${name}`,
      });
      assert.equal(replies.length, 3, "unapproved groups must not receive replies");

      const [pending] = await db.select().from(replyOutboxTable).where(and(eq(replyOutboxTable.groupId, groupId), eq(replyOutboxTable.status, "pending")));
      assert.ok(pending, "failed reply must persist for retry");
      assert.equal(pending.attempts, 1);
      const logs = await db
        .select({ status: commandLogsTable.status })
        .from(commandLogsTable)
        .where(inArray(commandLogsTable.groupId, [groupId, blockedGroupId]));
      assert.ok(logs.some((log) => log.status === "inactive_command"));
      assert.ok(logs.some((log) => log.status === "executed"));
      assert.ok(logs.some((log) => log.status === "blocked_group"));
      const failureLog = logs.find((log) => log.status === "send_failed");
      assert.ok(failureLog);
      const [diagnostic] = await db
        .select()
        .from(commandLogsTable)
        .where(
          and(
            eq(commandLogsTable.groupId, groupId),
            eq(commandLogsTable.status, "send_failed"),
          ),
        )
        .orderBy(commandLogsTable.createdAt)
        .limit(1);
      assert.equal(diagnostic?.errorName, "Error");
      assert.equal(diagnostic?.errorMessage, "Connection Closed");
      assert.equal(diagnostic?.errorCode, "EPIPE");
      assert.equal(diagnostic?.errorStatusCode, 428);
      assert.equal(diagnostic?.errorContext?.destinationJid, groupId);
      assert.equal(diagnostic?.errorContext?.socketConnectedBefore, true);
      assert.equal(diagnostic?.errorContext?.socketGenerationBefore, 7);
      await db.update(replyOutboxTable).set({nextAttemptAt: new Date(0)}).where(eq(replyOutboxTable.id, pending.id));
      await retryPendingReplies({ ...socket, sendMessage: async (jid, content, options) => {
        assert.equal(jid, groupId);
        assert.equal(options?.messageId, pending.id);
        assert.equal(content.text, "SIMULATED_SEND_FAILURE");
        return { key: { id: pending.id } };
      } });
      const [accepted] = await db.select().from(replyOutboxTable).where(eq(replyOutboxTable.id, pending.id));
      assert.equal(accepted?.status, "accepted");
      await recordReplyAcknowledgment(pending.id, groupId, 3);
      const [delivered] = await db.select().from(replyOutboxTable).where(eq(replyOutboxTable.id, pending.id));
      assert.equal(delivered?.status, "delivered");
      assert.equal(delivered?.text, "");
      const [logAfterRetry] = await db.select().from(commandLogsTable).where(eq(commandLogsTable.id, pending.commandLogId!));
      assert.equal(logAfterRetry?.status, "executed");

    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      try {
        await db.delete(replyOutboxTable).where(inArray(replyOutboxTable.groupId, [groupId, blockedGroupId]));
        await db
          .delete(commandLogsTable)
          .where(inArray(commandLogsTable.groupId, [groupId, blockedGroupId]));
        await db.delete(commandsTable).where(eq(commandsTable.name, name));
        await db
          .delete(authorizedGroupsTable)
          .where(inArray(authorizedGroupsTable.groupId, [groupId, blockedGroupId]));
      } catch (cleanupError) {
        if (!primaryError) throw cleanupError;
      }
    }
  },
);

after(async () => {
  await closeDatabase?.();
});
