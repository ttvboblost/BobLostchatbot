import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import type { ErrorRequestHandler } from "express";
import router from "./routes";
import { logger } from "./lib/logger";
import { ownerAppOnly } from "./lib/owner-device.js";

const app: Express = express();
const allowedOrigins = new Set(
  (process.env["ADMIN_CORS_ORIGINS"] ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(
  cors({
    origin(origin, callback) {
      callback(null, !origin || (ownerAppOnly() ? origin === "https://localhost" : allowedOrigins.has(origin)));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
    maxAge: 600,
  }),
);
app.use((_, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  next();
});
app.use(express.json({ limit: "1mb", strict: true }));

app.use("/api", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); }, router);
app.use("/api", (_req, res) => { res.status(404).json({ success: false, error: { code: "NOT_FOUND", message: "Rota não encontrada" } }); });

// Same-origin dashboard; avoids cross-site session/QR issues.
const webDist = process.env.WEB_DIST || fileURLToPath(new URL("../../boblost-admin/dist/public/", import.meta.url));
if (existsSync(path.join(webDist, "index.html"))) {
  app.use((_req, res, next) => { if (ownerAppOnly()) { res.sendStatus(404); return; } next(); });
  app.use(express.static(webDist, { index: false, setHeaders(res, file) {
    if (file.endsWith("sw.js") || file.endsWith(".html")) res.setHeader("Cache-Control", "no-store");
  } }));
  app.get(["/", "/commands", "/groups", "/activity", "/whatsapp"], (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(webDist, "index.html"));
  });
}

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  const statusCode =
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status >= 400 &&
    error.status < 500
      ? error.status
      : 500;
  logger.error({ errorName: error instanceof Error ? error.name : "UnknownError", statusCode }, "Erro não tratado na API");
  if (res.headersSent) return;
  res.status(statusCode).json({
    success: false,
    error: {
      code: statusCode === 400 ? "INVALID_JSON" : "INTERNAL_ERROR",
      message:
        statusCode === 400
          ? "O corpo JSON da requisição é inválido."
          : "Erro interno do servidor.",
    },
  });
};
app.use(errorHandler);

export default app;
