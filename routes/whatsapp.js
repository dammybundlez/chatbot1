import { Router } from "express";
import { wrapAsync } from "../utils/asyncHandler.js";
import { setUserSettings as setTgUserSettings } from "../telegram.js";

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
  if (user?.settings) setTgUserSettings(userId, user.settings);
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

router.get("/test-ai", authGuard, wrapAsync(async (req, res) => {
  const fetch = (await import("node-fetch")).default;
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      messages: [{ role: "user", content: "Say hello in one sentence" }],
      max_tokens: 30
    })
  });
  const data = await response.json();
  if (!response.ok) {
    return res.json({ status: "ERROR", code: response.status, error: data });
  }
  res.json({ status: "OK", reply: data.choices?.[0]?.message?.content, model: data.model });
}));

export default router;
