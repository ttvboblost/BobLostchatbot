import type { Server, IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { logger } from "../lib/logger.js";
import { isAdminTokenValid } from "../middlewares/admin-auth.js";
import { ownerAppOnly } from "../lib/owner-device.js";
import { getAdminSessionExpiry } from "../middlewares/admin-session.js";

type RealtimeEvent = { event: string; data: Record<string, unknown>; timestamp: string };
const clients = new Set<WebSocket>();
let disposeHeartbeat: (() => void) | undefined;
const heartbeats = new Map<WebSocket, { alive: boolean; request: IncomingMessage; cookieAuth: boolean }>();
let websocketServer: WebSocketServer | null = null;
function originAllowed(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return true; // CLI token clients only.
  try {
    const url = new URL(origin);
    const extraOrigins = (process.env.ADMIN_CORS_ORIGINS ?? "").split(",").map(x => x.trim());
    return (["http:", "https:"].includes(url.protocol) && url.host === request.headers.host) || extraOrigins.includes(origin);
  } catch { return false; }
}

export function attachWebSocketServer(server: Server): void {
  if (websocketServer) return;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  websocketServer = wss;
  server.on("upgrade", (request, socket, head) => {
    const pathname = (request.url ?? "/").split("?")[0];
    if (pathname !== "/api/ws" || !originAllowed(request)) { socket.destroy(); return; }
    wss.handleUpgrade(request, socket, head, client => wss.emit("connection", client, request));
  });

  wss.on("connection", (client, request: IncomingMessage) => {
    let authenticated = false;
    const authTimeout = setTimeout(() => { if (!authenticated) client.close(1008, "Authentication required"); }, 5000);
    const authenticate = (cookieAuth: boolean) => {
      if (client.readyState !== WebSocket.OPEN || authenticated) return;
      authenticated = true;
      clearTimeout(authTimeout);
      clients.add(client);
      heartbeats.set(client, { alive: true, request, cookieAuth });
      client.send(JSON.stringify({ event: "authenticated", timestamp: new Date().toISOString() }));
    };
    client.on("pong", () => { const state = heartbeats.get(client); if (state) state.alive = true; });
    const cleanup = () => { clearTimeout(authTimeout); clients.delete(client); heartbeats.delete(client); };
    client.on("close", cleanup);
    client.on("error", cleanup);

    if (request.headers.origin || request.headers.cookie) {
      if (ownerAppOnly()) { client.close(1008, "Unauthorized"); return; }
      // Browser clients authenticate solely with the HttpOnly session cookie.
      void getAdminSessionExpiry(request).then(expiry => expiry ? authenticate(true) : client.close(1008, "Unauthorized")).catch(() => client.close(1011));
    } else {
      // Preserve the existing trusted CLI protocol; never expose a token in a browser.
      client.once("message", raw => {
        try {
          const p = JSON.parse(raw.toString()) as { type?: string; token?: string };
          if (p.type !== "auth" || typeof p.token !== "string" || !isAdminTokenValid(p.token)) throw new Error("Unauthorized");
          authenticate(false);
        } catch { client.close(1008, "Unauthorized"); }
      });
    }
  });
  const timer = setInterval(() => {
    for (const [client, state] of heartbeats) {
      if (!state.alive) { client.terminate(); continue; }
      state.alive = false;
      client.ping();
      if (state.cookieAuth) void getAdminSessionExpiry(state.request).then(expiry => {
        if (!expiry) client.close(1008, "Session expired");
      }).catch(() => client.close(1011));
    }
  }, 30_000);
  timer.unref();
  disposeHeartbeat = () => clearInterval(timer);
  server.on("close", closeWebSocketServer);
}

export function closeWebSocketServer(): void {
  disposeHeartbeat?.();
  disposeHeartbeat = undefined;
  if (websocketServer) {
    for (const client of websocketServer.clients) client.terminate();
    websocketServer.close();
    websocketServer = null;
  }
  clients.clear();
  heartbeats.clear();
}

export function publishEvent(event: string, data: Record<string, unknown> = {}): void {
  const message: RealtimeEvent = { event, data, timestamp: new Date().toISOString() };
  const serialized = JSON.stringify(message);
  for (const client of clients) {
    if (client.readyState !== WebSocket.OPEN) { clients.delete(client); continue; }
    try { client.send(serialized); } catch { logger.warn({ event }, "Falha ao publicar evento WebSocket"); client.terminate(); }
  }
}
