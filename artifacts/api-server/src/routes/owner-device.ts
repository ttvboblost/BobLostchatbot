import { Router, type IRouter } from "express";
import { z } from "zod/v4";
import { adminLoginRateLimit, isAdminTokenValid } from "../middlewares/admin-auth.js";
import { activateOwnerDevice, ownerAppOnly, revokeOwnerDevice } from "../lib/owner-device.js";

const router: IRouter = Router();
router.use((_req, res, next) => {
  if (!ownerAppOnly()) {
    res.sendStatus(404);
    return;
  }
  next();
});

router.post("/activate", adminLoginRateLimit, async (req, res) => {
  if (process.env.NODE_ENV === "production" && !req.secure) {
    res.status(403).json({ success: false, error: { code: "HTTPS_REQUIRED", message: "Use HTTPS." } });
    return;
  }
  const parsed = z.object({ code: z.string().trim().regex(/^[a-f0-9]{32,128}$/i) }).strict().safeParse(req.body);
  const token = parsed.success ? await activateOwnerDevice(parsed.data.code) : null;
  if (!token) {
    res.status(403).json({ success: false, error: { code: "ACTIVATION_DENIED", message: "Código inválido, já utilizado ou outro dispositivo cadastrado." } });
    return;
  }
  res.status(201).json({ success: true, data: { token } });
});

// Maintenance only: the app/device token cannot revoke or enroll itself.
router.post("/revoke", adminLoginRateLimit, async (req, res) => {
  if (process.env.NODE_ENV === "production" && !req.secure) {
    res.sendStatus(403);
    return;
  }
  const match = /^Bearer\s+(.+)$/i.exec(req.get("authorization") ?? "");
  if (!match || !isAdminTokenValid(match[1] ?? "")) {
    res.sendStatus(401);
    return;
  }
  await revokeOwnerDevice();
  res.json({ success: true });
});

export default router;
