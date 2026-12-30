import { z } from "zod/v4";
export const panelConfigSchema = z.object({
  prefix:z.enum(["!","/",".","#"]), adminPhone:z.string().regex(/^(?:[1-9]\d{7,14})?$/),
  autoReply:z.boolean(), antiLink:z.boolean(), welcome:z.boolean(), maintenance:z.boolean(),
}).strict().refine(v=>!v.maintenance||v.adminPhone.length>0,"Informe o número do administrador para manutenção.");
export type PanelConfig = z.infer<typeof panelConfigSchema>;
export const defaultPanelConfig:PanelConfig={prefix:"!",adminPhone:"",autoReply:true,antiLink:false,welcome:true,maintenance:false};
export function readPanelConfig(value:unknown):PanelConfig {
  const parsed=panelConfigSchema.safeParse(value); return parsed.success?parsed.data:{...defaultPanelConfig};
}
export function isConfiguredAdmin(config:PanelConfig,jids:string[]):boolean {
  return Boolean(config.adminPhone && jids.includes(config.adminPhone+"@s.whatsapp.net"));
}
export function containsInviteLink(text:string):boolean {
  // Target only WhatsApp group invitations, not normal social links.
  return /(?:^|[\s(])(?:https?:\/\/)?chat\.whatsapp\.com\/[a-zA-Z0-9_-]{10,}(?=$|[\s?&#).,;!])/i.test(text);
}
