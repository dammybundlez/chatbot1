import { Router } from "express";
import bcrypt from "bcryptjs";
import speakeasy from "speakeasy";
import User from "../models/User.js";
import Webhook from "../models/Webhook.js";
import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";
import { validatePassword } from "../utils/validation.js";
import { wrapAsync } from "../utils/asyncHandler.js";
import logger from "../utils/logger.js";

const router = Router();

function authGuard(req, res, next) {
  if (!req.session.user) {
    req.session.flash = { type: "error", message: "Please log in" };
    return res.redirect("/login");
  }
  res.locals.user = req.session.user;
  next();
}

router.get("/dashboard", authGuard, (req, res) => res.render("dashboard"));
router.get("/whatsapp", authGuard, (req, res) => res.render("whatsapp"));
router.get("/telegram", authGuard, (req, res) => res.render("telegram"));
router.get("/settings", authGuard, (req, res) => res.render("settings"));

router.get("/conversations", authGuard, wrapAsync(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = 20;
  const total = await Conversation.countDocuments({ userId: req.session.user.id });
  const conversations = await Conversation.find({ userId: req.session.user.id })
    .sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).lean();
  res.render("conversations", { conversations, page, total, pages: Math.ceil(total / limit) });
}));

router.get("/conversations/:contact", authGuard, wrapAsync(async (req, res) => {
  const contact = req.params.contact;
  const conv = await Conversation.findOne({ userId: req.session.user.id, contact }).lean();
  if (!conv) return res.redirect("/conversations");
  res.render("conversation-detail", { conversation: conv });
}));

router.get("/export-messages/:format", authGuard, wrapAsync(async (req, res) => {
  const format = req.params.format;
  const messages = await Message.find({ userId: req.session.user.id }).sort({ createdAt: 1 }).lean();
  if (format === "json") {
    res.setHeader("Content-Disposition", "attachment; filename=messages.json");
    res.json(messages);
  } else {
    const csv = ["userId,platform,from,incoming,reply,createdAt"].concat(
      messages.map(m => `"${m.userId}","${m.platform}","${(m.from||"").replace(/"/g,'""')}","${(m.incoming||"").replace(/"/g,'""')}","${(m.reply||"").replace(/"/g,'""')}","${m.createdAt}"`)
    ).join("\n");
    res.setHeader("Content-Disposition", "attachment; filename=messages.csv");
    res.setHeader("Content-Type", "text/csv");
    res.send(csv);
  }
}));

router.post("/setup-2fa", authGuard, wrapAsync(async (req, res) => {
  const secret = speakeasy.generateSecret({ name: `Echo (${req.session.user.email})` });
  const user = await User.findById(req.session.user.id);
  user.twoFactorSecret = secret.base32;
  await user.save();
  res.json({ secret: secret.base32, otpauth_url: secret.otpauth_url });
}));

router.post("/verify-2fa", authGuard, wrapAsync(async (req, res) => {
  const { token } = req.body;
  const user = await User.findById(req.session.user.id);
  if (!user.twoFactorSecret) return res.json({ success: false, message: "2FA not setup" });
  const verified = speakeasy.totp.verify({ secret: user.twoFactorSecret, encoding: "base32", token });
  if (verified) {
    user.twoFactorEnabled = !user.twoFactorEnabled;
    await user.save();
    res.json({ success: true, enabled: user.twoFactorEnabled });
  } else {
    res.json({ success: false, message: "Invalid token" });
  }
}));

router.post("/save-webhook", authGuard, wrapAsync(async (req, res) => {
  const { url, enabled } = req.body;
  await Webhook.findOneAndUpdate(
    { userId: req.session.user.id },
    { url: url || "", enabled: enabled !== false },
    { upsert: true }
  );
  res.json({ success: true });
}));

router.get("/load-webhook", authGuard, wrapAsync(async (req, res) => {
  const wh = await Webhook.findOne({ userId: req.session.user.id }).lean();
  res.json(wh || { url: "", enabled: false });
}));

router.post("/change-password", authGuard, wrapAsync(async (req, res) => {
  const { currentPassword, newPassword, confirmPassword } = req.body;
  if (!currentPassword || !newPassword || !confirmPassword) {
    return res.json({ success: false, message: "All fields required" });
  }
  if (newPassword !== confirmPassword) {
    return res.json({ success: false, message: "Passwords do not match" });
  }
  const pwErrors = validatePassword(newPassword);
  if (pwErrors.length > 0) {
    return res.json({ success: false, message: pwErrors.join(". ") });
  }
  const user = await User.findById(req.session.user.id);
  if (!user || !(await bcrypt.compare(currentPassword, user.password))) {
    return res.json({ success: false, message: "Current password is incorrect" });
  }
  user.password = await bcrypt.hash(newPassword, 10);
  await user.save();
  logger.info({ userId: user._id }, "Password changed");
  res.json({ success: true, message: "Password changed" });
}));

export default router;
