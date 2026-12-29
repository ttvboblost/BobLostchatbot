import { Router, type IRouter } from "express";
import QRCode from "qrcode";
import { adminRateLimit, requireAdmin } from "../middlewares/admin-auth.js";
import { ownerAppOnly } from "../lib/owner-device.js";
import { whatsappState } from "../whatsapp/state.js";

const router: IRouter = Router();

router.get("/status", async (req, res, next) => {
  if (ownerAppOnly()) { await requireAdmin(req, res, next); return; }
  next();
}, (_req, res) => {
  res.json({
    success: true,
    data: {
      status: whatsappState.status,
      connected: whatsappState.status === "connected",
    },
  });
});

router.get("/qr", adminRateLimit, requireAdmin, async (_req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  if (whatsappState.status === "connected") {
    res.json({
      success: true,
      data: {
        status: "connected",
        qr: null,
        qrSvg: null,
        timestamp: null,
        expiresAt: null,
        expired: false,
      },
    });
    return;
  }

  const qr = whatsappState.qrExpiresAt && whatsappState.qrExpiresAt > Date.now() ? whatsappState.qr : null;
  const qrSvg = qr
    ? await QRCode.toString(qr, {
        type: "svg",
        margin: 1,
        errorCorrectionLevel: "M",
      })
    : null;
  res.json({
    success: true,
    data: {
      status: whatsappState.status,
      qr,
      qrSvg,
      timestamp: whatsappState.qrTimestamp
        ? new Date(whatsappState.qrTimestamp).toISOString()
        : null,
      expiresAt: whatsappState.qrExpiresAt
        ? new Date(whatsappState.qrExpiresAt).toISOString()
        : null,
      expired: whatsappState.qrExpired,
    },
  });
});

export default router;
