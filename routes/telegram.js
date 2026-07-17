import { Router } from "express";
import { wrapAsync } from "../utils/asyncHandler.js";

const router = Router();

function authGuard(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

router.post("/connect", authGuard, wrapAsync(async (req, res) => {
  const { apiId, apiHash, phone } = req.body;
  const userId = req.session.user.id;
  const User = (await import("../models/User.js")).default;
  const { startLogin } = await import("../telegram.js");
  const user = await User.findById(userId);
  if (user?.settings) {
    const { setUserSettings } = await import("../telegram.js");
    setUserSettings(userId, user.settings);
  }
  const result = await startLogin({ userId, apiId, apiHash, phone });
  if (result.status === "CODE_SENT" && result.message?.includes("Previous session invalid")) {
    return res.json({ status: "CODE_SENT", message: "Previous session invalid. Start fresh." });
  }
  res.json(result);
}));

router.post("/submit-code", authGuard, wrapAsync(async (req, res) => {
  const { code } = req.body;
  const userId = req.session.user.id;
  const { submitCode } = await import("../telegram.js");
  const result = await submitCode(userId, code);
  res.json(result);
}));

router.post("/submit-password", authGuard, wrapAsync(async (req, res) => {
  const { password } = req.body;
  const userId = req.session.user.id;
  const { submitPassword } = await import("../telegram.js");
  const result = await submitPassword(userId, password);
  res.json(result);
}));

export default router;
