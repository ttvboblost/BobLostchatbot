/** Stories/status broadcasts are not WhatsApp group conversations. A linked
 * group-only bot must not decrypt or request phone resends for those stories. */
export function shouldIgnoreWhatsAppJid(jid:string):boolean {
  return jid === "status@broadcast" || jid.endsWith("@broadcast");
}
