/** Personalized test schedule. No other group can become its destination. */
export const TEST_HEARTBEAT_GROUP = "teste chatbot";
export const TEST_HEARTBEAT_INTERVAL_MS = 30 * 60_000;
export const TEST_HEARTBEAT_ACTION = "test_heartbeat";
export const TEST_HEARTBEAT_MARKER = "auto-test-heartbeat:last";

export function isTestHeartbeatGroup(name: string | null | undefined): boolean {
  return typeof name === "string" && name.trim().toLowerCase() === TEST_HEARTBEAT_GROUP;
}
export function testHeartbeatDue(last:Date|undefined,now:Date):boolean {
  return !last || now.getTime()-last.getTime() >= TEST_HEARTBEAT_INTERVAL_MS;
}
export const TEST_HEARTBEAT_TEXT = "🤖 *BobLost Chatbot online*\n\n✅ Teste automático de funcionamento.\n⏱️ Aviso enviado a cada 30 minutos.";
