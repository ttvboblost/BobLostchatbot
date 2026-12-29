import { z } from "zod/v4";

const text = z.string().trim().max(3000);
const toggleMessage = z.object({ enabled: z.boolean(), text }).strict().refine(value => !value.enabled || value.text.length > 0, "Preencha a mensagem.");
const ruleId = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const keywords = z.array(z.string().trim().min(2).max(100)).min(1).max(12);
const faq = z.object({ id: ruleId, enabled: z.boolean(), keywords, text }).strict().refine(value => !value.enabled || value.text.length > 0, "Preencha a resposta.");
const daily = z.object({ id: ruleId, enabled: z.boolean(), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), text }).strict().refine(value => !value.enabled || value.text.length > 0, "Preencha o aviso.");
export const automationConfigSchema = z.object({
  enabled: z.boolean(),
  welcome: toggleMessage,
  farewell: toggleMessage,
  rules: toggleMessage,
  sendRulesOnWelcome: z.boolean(),
  faq: z.array(faq).max(30),
  daily: z.array(daily).max(10),
  cooldownSeconds: z.number().int().min(10).max(300),
  timezone: z.enum(["America/Bahia", "America/Sao_Paulo", "America/Manaus", "America/Rio_Branco", "UTC"]),
}).strict().refine(value => new Set(value.faq.map(r => r.id)).size === value.faq.length &&
  new Set(value.daily.map(r => r.id)).size === value.daily.length, "IDs duplicados.");
export type AutomationConfig = z.infer<typeof automationConfigSchema>;
export const defaultAutomations = (): AutomationConfig => ({
  enabled: false,
  welcome: { enabled: false, text: "👋 Bem-vindo(a), {membro}! Você está no grupo {grupo}. Digite !menu para conhecer a comunidade." },
  farewell: { enabled: false, text: "👋 {membro} saiu do grupo {grupo}. Até mais!" },
  rules: { enabled: false, text: "Respeite todos os membros, evite spam e siga as orientações da moderação." },
  sendRulesOnWelcome: false,
  faq: [],
  daily: [],
  cooldownSeconds: 30,
  timezone: "America/Bahia",
});
export function readAutomationConfig(raw: unknown): AutomationConfig | null {
  const result = automationConfigSchema.safeParse(raw);
  return result.success ? result.data : null;
}
export function normalizedText(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
export function matchAutoReply(config: AutomationConfig, message: string): { id: string; text: string } | null {
  if (!config.enabled || message.trimStart().startsWith("!")) return null;
  const haystack = " " + normalizedText(message) + " ";
  const matches = (word: string) => {
    const normalized = normalizedText(word);
    return normalized.length >= 2 && haystack.includes(" " + normalized + " ");
  };
  if (config.rules.enabled && ["regras", "regulamento"].some(matches)) return { id: "rules", text: config.rules.text };
  const rule = config.faq.find(rule => rule.enabled && rule.keywords.some(matches));
  return rule ? { id: "faq_" + rule.id, text: rule.text } : null;
}
export function applicableAutomation(config: AutomationConfig, action: string): boolean {
  if (!config.enabled) return false;
  if (action === "automation_welcome") return config.welcome.enabled;
  if (action === "automation_farewell") return config.farewell.enabled;
  if (action === "automation_rules") return config.rules.enabled;
  if (action.startsWith("automation_faq_")) return config.faq.some(rule => rule.enabled && "automation_faq_" + rule.id === action);
  if (action.startsWith("automation_daily_")) return config.daily.some(rule => rule.enabled && "automation_daily_" + rule.id === action);
  return false;
}
export function dailyDue(config: AutomationConfig, now: Date): { date: string; rules: AutomationConfig["daily"] } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: config.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(part => [part.type, part.value]));
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return { date: parts.year + "-" + parts.month + "-" + parts.day, rules: config.enabled ? config.daily.filter(rule => {
    const [hour, min] = rule.time.split(":").map(Number);
    const elapsed = minute - (hour! * 60 + min!);
    // Never flood the group with old notices when a free host wakes late.
    return rule.enabled && elapsed >= 0 && elapsed < 2;
  }) : [] };
}
export function renderAutomation(text: string, values: { member?: string; group: string }): string {
  return text.replace(/\{(membro|grupo)\}/g, (_match, key) => key === "membro" ? (values.member || "participante") : values.group).slice(0, 4000);
}
