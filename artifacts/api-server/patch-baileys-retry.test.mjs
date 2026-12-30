import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { patchBaileysReceiveSource } from "./patch-baileys-retry.mjs";

const require = createRequire(import.meta.url);
const sourcePath = path.join(path.dirname(require.resolve("@whiskeysockets/baileys")), "Socket/messages-recv.js");
const installed = await readFile(sourcePath,"utf8");
const patched = patchBaileysReceiveSource(installed);
const part = (start, end) => {
  const a = patched.indexOf(start), b = patched.indexOf(end,a);
  assert.ok(a >= 0 && b > a);
  return patched.slice(a,b);
};
const logger = () => {
  const errors=[];
  return {errors,debug(){},info(){},error(details,message){errors.push({details,message});}};
};
const makeCache = () => {
  const map = new Map();
  return {get:key=>map.get(key),set:(key,value)=>map.set(key,value),del:key=>map.delete(key)};
};
test("patch is idempotent, checks actual installed Baileys source, and fails closed",()=>{
  assert.equal(patchBaileysReceiveSource(patched),patched);
  assert.match(patched,/BOBLOST_RETRY_GUARD_V1/);
  assert.throws(()=>patchBaileysReceiveSource("unknown upstream version"));
});
test("WhatsApp 400 phone-resend failure preserves the ordinary retry receipt",async()=>{
  const log=logger(), wire=[], authState={
    creds:{me:{id:"test"},account:{},signedPreKey:{},signedIdentityKey:{},registrationId:1},
    keys:{transaction:async run=>run()},
  };
  const proto={Message:{PeerDataOperationRequestType:{PLACEHOLDER_MESSAGE_RESEND:1}}};
  let fail=true;
  const placeholder = new Function("authState","placeholderResendCache","delay","logger","proto","setTimeout","sendPeerDataOperationMessage",
    part("    const requestPlaceholderResend = async","    const handleCall = async")+"\nreturn requestPlaceholderResend;"
  )(authState,makeCache(),async()=>{},log,proto,()=>{},async()=>{if(fail)throw Object.assign(new Error("bad-request"),{data:400});return "resend-id";});
  const runRetry = new Function("authState","decodeMessageNode","msgRetryCache","maxMsgRetryCount","logger","requestPlaceholderResend","encodeSignedDeviceIdentity","encodeBigEndian","sendNode",
    part("    const sendRetryRequest = async","    const handleEncryptNotification = async")+"\nreturn sendRetryRequest;"
  )(authState,()=>({fullMessage:{key:{id:"msg",participant:"test"}}}),makeCache(),5,log,placeholder,()=>Buffer.from([]),()=>Buffer.from([]),async node=>wire.push(node));
  await runRetry({attrs:{from:"testgroup",id:"msg",t:"1"}});
  assert.equal(wire.length,1);
  assert.equal(wire[0].attrs.type,"retry");
  assert.equal(log.errors[0].details.protocolCode,400);
  fail=false;
  assert.equal(await placeholder({id:"msg2"}),"resend-id");
});
test("a rejected detached retry task is handled locally, not an unhandled rejection",async()=>{
  const log=logger();
  const task=part("                        retryMutex.mutex(async () => {","                    }\n                    else {");
  const run = new Function("retryMutex","ws","getBinaryNodeChild","node","sendRetryRequest","retryRequestDelayMs","logger",
    "return "+task
  );
  await run({mutex:async operation=>operation()},{isOpen:true},()=>undefined,{},async()=>{throw Object.assign(new Error("bad-request"),{data:400});},0,log);
  assert.equal(log.errors.length,1);
  assert.match(log.errors[0].message,/keeping receiver running/);
  assert.equal(log.errors[0].details.protocolCode,400);
});
