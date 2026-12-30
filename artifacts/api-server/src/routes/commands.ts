import { Router, type IRouter, type Response } from "express";
import { and, eq, notInArray } from "drizzle-orm";
import { z } from "zod/v4";
import { commandsTable, db } from "@workspace/db";
import { recordAdminAudit } from "../lib/admin-audit.js";

const router: IRouter = Router();
const NATIVE_STATUS_ID = "00000000-0000-4000-8000-000000000002";
const NATIVE_PING_ID = "00000000-0000-4000-8000-000000000003";
const RESERVED_NAMES = ["afk", "status", "ping"];
const NATIVE_AFK_ID = "00000000-0000-4000-8000-000000000001";
const NATIVE_AFK_DESCRIPTION =
  "Comando nativo: ativa o AFK neste grupo e avisa quando alguém mencionar você.";
const NATIVE_AFK_RESPONSE =
  "Use !afk [motivo]. O status é removido quando você envia uma mensagem ou figurinha neste grupo.";

const commandNameSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/^!/, "").toLowerCase())
  .pipe(
    z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]{0,31}$/)
      .refine((value) => !RESERVED_NAMES.includes(value), {
        message: "Comando reservado do sistema.",
      }),
  );

const createCommandSchema = z
  .object({
    name: commandNameSchema,
    description: z.string().trim().min(1).max(500),
    responseContent: z.string().trim().min(1).max(4000),
    isActive: z.boolean().optional(),
  })
  .strict();

const updateCommandSchema = z
  .object({
    name: commandNameSchema.optional(),
    description: z.string().trim().min(1).max(500).optional(),
    responseContent: z.string().trim().min(1).max(4000).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);

const commandIdParamsSchema = z.object({
  id: z.string().uuid(),
});

router.get("/commands", async (_req, res): Promise<void> => {
  const savedCommands = await db
    .select()
    .from(commandsTable)
    .where(notInArray(commandsTable.name, RESERVED_NAMES))
    .orderBy(commandsTable.name);
  const now = new Date().toISOString();
  const commands = [
    ...savedCommands.map((command) => ({ ...command, isNative: false })),
    {
      id: NATIVE_AFK_ID,
      name: "afk",
      description: NATIVE_AFK_DESCRIPTION,
      responseContent: NATIVE_AFK_RESPONSE,
      isActive: true,
      createdAt: now,
      updatedAt: now,
      isNative: true,
    },
    { id: NATIVE_STATUS_ID, name: "status", description: "Estado real da conexão", responseContent: "Mostra o estado e o tempo conectado.", isActive: true, createdAt: now, updatedAt: now, isNative: true },
    { id: NATIVE_PING_ID, name: "ping", description: "Latência real e saúde da conexão", responseContent: "Mede a resposta do WhatsApp e o tempo de preparo a cada execução.", isActive: true, createdAt: now, updatedAt: now, isNative: true },
  ].sort((left, right) => left.name.localeCompare(right.name));
  res.json({ success: true, data: commands });
});

router.post("/commands", async (req, res): Promise<void> => {
  const parsed = createCommandSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: { code: "INVALID_COMMAND", message: "Dados do comando inválidos." },
    });
    return;
  }

  const [command] = await db
    .insert(commandsTable)
    .values({
      ...parsed.data,
      isActive: parsed.data.isActive ?? true,
    })
    .onConflictDoNothing()
    .returning();

  if (!command) {
    res.status(409).json({
      success: false,
      error: { code: "COMMAND_EXISTS", message: "Já existe um comando com esse nome." },
    });
    return;
  }

  await recordAdminAudit({
    action: "command.create",
    resourceType: "command",
    resourceId: command.id,
    metadata: { name: command.name, isActive: command.isActive },
  });
  res.status(201).json({ success: true, data: command });
});

router.patch("/commands/:id", async (req, res): Promise<void> => {
  const params = commandIdParamsSchema.safeParse(req.params);
  const parsed = updateCommandSchema.safeParse(req.body);
  if (!params.success || !parsed.success) {
    res.status(400).json({
      success: false,
      error: { code: "INVALID_COMMAND", message: "Dados do comando inválidos." },
    });
    return;
  }

  if ([NATIVE_AFK_ID, NATIVE_STATUS_ID, NATIVE_PING_ID].includes(params.data.id)) { sendNativeCommandError(res); return; }
  const [current] = await db
    .select({ name: commandsTable.name, responseContent: commandsTable.responseContent })
    .from(commandsTable)
    .where(eq(commandsTable.id, params.data.id))
    .limit(1);
  if (!current) {
    res.status(404).json({
      success: false,
      error: { code: "COMMAND_NOT_FOUND", message: "Comando não encontrado." },
    });
    return;
  }
  if (RESERVED_NAMES.includes(current.name)) {
    sendNativeCommandError(res);
    return;
  }

  let command;
  try {
    [command] = await db
      .update(commandsTable)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(
        and(
          eq(commandsTable.id, params.data.id),
          notInArray(commandsTable.name, RESERVED_NAMES),
        ),
      )
      .returning();
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "23505"
    ) {
      res.status(409).json({
        success: false,
        error: {
          code: "COMMAND_EXISTS",
          message: "Já existe um comando com esse nome.",
        },
      });
      return;
    }
    throw error;
  }

  if (!command) {
    res.status(404).json({
      success: false,
      error: { code: "COMMAND_NOT_FOUND", message: "Comando não encontrado." },
    });
    return;
  }
  await recordAdminAudit({
    action: "command.update",
    resourceType: "command",
    resourceId: command.id,
    metadata: { changedFields: Object.keys(parsed.data) },
  });
  res.json({ success: true, data: command });
});

router.post("/commands/:id/activate", async (req, res): Promise<void> => {
  await setCommandActive(req.params, true, res);
});

router.post("/commands/:id/deactivate", async (req, res): Promise<void> => {
  await setCommandActive(req.params, false, res);
});

router.delete("/commands/:id", async (req, res): Promise<void> => {
  const params = commandIdParamsSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      success: false,
      error: { code: "INVALID_ID", message: "ID do comando inválido." },
    });
    return;
  }

  if ([NATIVE_AFK_ID, NATIVE_STATUS_ID, NATIVE_PING_ID].includes(params.data.id)) { sendNativeCommandError(res); return; }
  const [current] = await db
    .select({ name: commandsTable.name, responseContent: commandsTable.responseContent })
    .from(commandsTable)
    .where(eq(commandsTable.id, params.data.id))
    .limit(1);
  if (!current) {
    res.status(404).json({
      success: false,
      error: { code: "COMMAND_NOT_FOUND", message: "Comando não encontrado." },
    });
    return;
  }
  if (RESERVED_NAMES.includes(current.name)) {
    sendNativeCommandError(res);
    return;
  }

  const [command] = await db
    .delete(commandsTable)
    .where(
      and(
        eq(commandsTable.id, params.data.id),
        notInArray(commandsTable.name, RESERVED_NAMES),
      ),
    )
    .returning({ id: commandsTable.id });

  if (!command) {
    res.status(404).json({
      success: false,
      error: { code: "COMMAND_NOT_FOUND", message: "Comando não encontrado." },
    });
    return;
  }
  await recordAdminAudit({
    action: "command.delete",
    resourceType: "command",
    resourceId: command.id,
  });
  res.json({ success: true, data: { id: command.id, deleted: true } });
});

async function setCommandActive(
  rawParams: unknown,
  isActive: boolean,
  res: Response,
): Promise<void> {
  const params = commandIdParamsSchema.safeParse(rawParams);
  if (!params.success) {
    res.status(400).json({
      success: false,
      error: { code: "INVALID_ID", message: "ID do comando inválido." },
    });
    return;
  }

  if ([NATIVE_AFK_ID, NATIVE_STATUS_ID, NATIVE_PING_ID].includes(params.data.id)) { sendNativeCommandError(res); return; }
  const [current] = await db
    .select({ name: commandsTable.name, responseContent: commandsTable.responseContent })
    .from(commandsTable)
    .where(eq(commandsTable.id, params.data.id))
    .limit(1);
  if (!current) {
    res.status(404).json({
      success: false,
      error: { code: "COMMAND_NOT_FOUND", message: "Comando não encontrado." },
    });
    return;
  }
  if (RESERVED_NAMES.includes(current.name)) {
    sendNativeCommandError(res);
    return;
  }

  if (isActive && !current.responseContent.trim()) {
    res.status(409).json({ success: false, error: { code: "EMPTY_RESPONSE", message: "Configure uma resposta antes de ativar." } });
    return;
  }

  const [command] = await db
    .update(commandsTable)
    .set({ isActive, updatedAt: new Date() })
    .where(
      and(
        eq(commandsTable.id, params.data.id),
        notInArray(commandsTable.name, RESERVED_NAMES),
      ),
    )
    .returning();
  if (!command) {
    res.status(404).json({
      success: false,
      error: { code: "COMMAND_NOT_FOUND", message: "Comando não encontrado." },
    });
    return;
  }
  await recordAdminAudit({
    action: isActive ? "command.activate" : "command.deactivate",
    resourceType: "command",
    resourceId: command.id,
    metadata: { name: command.name },
  });
  res.json({ success: true, data: command });
}

function sendNativeCommandError(res: Response): void {
  res.status(409).json({
    success: false,
    error: {
      code: "NATIVE_COMMAND",
      message: "Comando nativo não pode ser alterado pelo painel.",
    },
  });
}

export default router;
