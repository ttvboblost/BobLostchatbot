/**
 * Regression test of the actual compiled owner dashboard in a DOM/WebView mock.
 * Run after building with VITE_OWNER_APP=true:
 * npm install --prefix /tmp/boblost-ui-test jsdom@26.1.0
 * JSDOM_MODULE=/tmp/boblost-ui-test/node_modules/jsdom/lib/api.js node scripts/test-owner-input-stability.mjs
 * All network requests and the Android bridge are mocked; no production secrets.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { JSDOM } = require(process.env.JSDOM_MODULE || "jsdom");
const root = resolve(import.meta.dirname, "../artifacts/boblost-admin/dist/public");
const js = readdirSync(resolve(root,"assets")).find(name => /^index-.*\.js$/.test(name));
assert(js,"Build the owner dashboard first.");
const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
  url: "https://app.test/", runScripts: "outside-only", pretendToBeVisual: true,
});
const w = dom.window;
const d = w.document;
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const eventually = async (condition, description) => {
  const until = Date.now()+5000;
  while(Date.now()<until) { const result = condition(); if (result) return result; await wait(10); }
  throw new Error("Timed out: "+description+"\n"+d.body.textContent.slice(0,700));
};
const server = "https://mock-chatbot.invalid";
Object.assign(w, { Request, Response, Headers, structuredClone, fetch: undefined, matchMedia: () => ({matches: false,addEventListener(){},removeEventListener(){}}) });
const viewport = new w.EventTarget();
Object.assign(viewport,{height:760,offsetTop:0});
Object.defineProperty(w,"visualViewport",{configurable:true,value:viewport});
w.androidBridge = {};
w.Capacitor = { PluginHeaders: [{name:"OwnerAccess", methods:[{name:"get",rtype:"promise"}]}],
  nativePromise: async () => ({serverUrl:server,token:"bl_device_"+"a".repeat(43)}) };
let sessionChecks = 0, healthChecks = 0, sleeping = false;
let savedAutomation = {
  enabled:false,welcome:{enabled:false,text:"Bem-vindo"},farewell:{enabled:false,text:"Até mais"},
  rules:{enabled:false,text:"Regras"},sendRulesOnWelcome:false,faq:[],daily:[],cooldownSeconds:30,timezone:"America/Bahia",
};
w.fetch = async (input,options) => {
  const u=new URL(typeof input==="string"?input:input.url,server);
  assert.equal(u.origin,server);
  let status=200, data=[];
  if (u.pathname==="/api/healthz") { healthChecks++; status=sleeping?503:200; data={status:"ok"}; }
  if (u.pathname==="/api/admin/session") data={authenticated:true,refreshCount:++sessionChecks};
  if (u.pathname==="/api/admin/groups") data=[{groupId:"123456789@g.us",groupName:"Comunidade",isAuthorized:true}];
  if (u.pathname.startsWith("/api/admin/automations/")) {
    if (options?.method==="PUT") savedAutomation=JSON.parse(options.body);
    data=savedAutomation;
  }
  return new Response(JSON.stringify({success:status===200,data}), {status,headers:{"content-type":"application/json"}});
};
const interval = w.setInterval.bind(w);
w.setInterval = (callback, delay, ...args) => interval(callback, delay===15000?120:delay,...args);
const byTest = id=>d.querySelector('[data-testid="'+id+'"]');
const find = id=>eventually(()=>byTest(id),id);
function type(element,value) {
  element.focus();
  const prototype=element.tagName==="TEXTAREA"?w.HTMLTextAreaElement.prototype:w.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype,"value").set.call(element,value);
  element.dispatchEvent(new w.Event("input",{bubbles:true}));
}
try {
  w.eval(readFileSync(resolve(root,"assets",js),"utf8"));
  (await find("link-nav-commands")).click();
  (await find("button-add-command")).click();
  const name=await find("input-command-name");
  const description=await find("input-command-description");
  const response=await find("input-command-response");
  type(name,"liveon");
  type(description,"Minha transmissão");
  type(response,"Estamos ao vivo!");
  await wait(30);
  const checkDraft = () => {
    for(const [element,id,value] of [[name,"input-command-name","liveon"],[description,"input-command-description","Minha transmissão"],[response,"input-command-response","Estamos ao vivo!"]]) {
      assert.equal(byTest(id),element,"Field remounted: "+id);
      assert.equal(element.value,value,"Draft lost: "+id);
    }
    assert.equal(d.activeElement,response,"Text field lost focus");
  };
  const initial=sessionChecks; await eventually(()=>sessionChecks>initial,"session refresh"); await wait(30);
  checkDraft();
  // Keyboard-size changes do not replace the editor.
  w.dispatchEvent(new w.Event("resize"));
  viewport.height=410; viewport.offsetTop=16;viewport.dispatchEvent(new w.Event("resize"));
  const overlay=d.querySelector(".modal-backdrop");
  assert.equal(overlay.style.getPropertyValue("--dialog-vh"),"410px");
  assert.equal(overlay.style.getPropertyValue("--dialog-top"),"16px");
  // A tap outside the keyboard-adjusted editor must not discard the draft.
  overlay.dispatchEvent(new w.MouseEvent("mousedown",{bubbles:true}));
  await wait(30); checkDraft();
  // Simulate a long period in the background, then server wake.
  const now=w.Date.now.bind(w.Date);
  let offset=0; w.Date.now=()=>now()+offset;
  Object.defineProperty(d,"hidden",{configurable:true,value:true});
  d.dispatchEvent(new w.Event("visibilitychange"));
  offset=11*60*1000;
  sleeping=true;
  const firstHealth=healthChecks;
  Object.defineProperty(d,"hidden",{configurable:true,value:false});
  d.dispatchEvent(new w.Event("visibilitychange"));
  await eventually(()=>healthChecks>firstHealth,"resume wake"); await wait(30); checkDraft();
  sleeping=false;
  await wait(3200); checkDraft();
  for(const [route,id] of [["groups","input-search-groups"],["activity","input-filter-command"]]) {
    (await find("link-nav-"+route)).click();
    const input=await find(id); type(input,"texto digitado");
    const before=sessionChecks; await eventually(()=>sessionChecks>before,route+" session refresh"); await wait(30);
    assert.equal(byTest(id),input);
    assert.equal(input.value,"texto digitado");
    assert.equal(d.activeElement,input);
  }
  (await find("link-nav-automações")).click();
  const welcome=await eventually(()=>d.querySelector('textarea[aria-label="Boas-vindas"]'),"welcome editor");
  type(welcome,"Bem-vindo, {membro}!");
  const beforeAuto=sessionChecks;await eventually(()=>sessionChecks>beforeAuto,"automation session refresh");await wait(30);
  assert.equal(d.querySelector('textarea[aria-label="Boas-vindas"]'),welcome);
  assert.equal(welcome.value,"Bem-vindo, {membro}!");
  assert.equal(d.activeElement,welcome);
  const save=[...d.querySelectorAll("button")].find(button=>button.textContent==="Salvar automações");
  save.click();await eventually(()=>savedAutomation.welcome.text==="Bem-vindo, {membro}!","automation save");
  console.log("PASS: command editor, session polling, viewport resize, background wake, groups, activity filters, automation editor and save.");
} finally { dom.window.close(); }
