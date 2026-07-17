import { Router } from "express";
import bcrypt from "bcryptjs";
import User from "../models/User.js";
import Admin from "../models/Admin.js";
import Message from "../models/Message.js";
import Conversation from "../models/Conversation.js";
import AuditLog from "../models/AuditLog.js";
import { validatePassword, validateEmail, sanitizeEmail, sanitizeString } from "../utils/validation.js";
import { wrapAsync } from "../utils/asyncHandler.js";
import logger from "../utils/logger.js";
import { clients } from "../whatsapp.js";
import { clients as tgClients } from "../telegram.js";

const router = Router();

function adminGuard(req, res, next) {
  if (!req.session.admin) {
    req.session.flash = { type: "error", message: "Please log in as admin" };
    return res.redirect("/admin/login");
  }
  res.locals.admin = req.session.admin;
  next();
}

async function logAudit(adminId, adminEmail, action, targetUserId = "", targetEmail = "", details = "") {
  try {
    await new AuditLog({ adminId, adminEmail, action, targetUserId, targetEmail, details, ip: "" }).save();
  } catch (e) {
    logger.error({ err: e }, "Audit log error");
  }
}

router.get("/login", (req, res) => {
  res.render("admin-login");
});

router.post("/login", wrapAsync(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    req.session.flash = { type: "error", message: "All fields required" };
    return res.redirect("/admin/login");
  }
  const admin = await Admin.findOne({ email: sanitizeEmail(email) });
  if (!admin || !(await bcrypt.compare(password, admin.password))) {
    req.session.flash = { type: "error", message: "Invalid admin credentials" };
    return res.redirect("/admin/login");
  }
  req.session.admin = { id: admin._id, name: admin.name, email: admin.email };
  logger.info({ adminId: admin._id }, "Admin logged in");
  res.redirect("/admin/dashboard");
}));

router.get("/register", wrapAsync(async (req, res) => {
  const count = await Admin.countDocuments();
  if (count > 0 && !req.session.admin) return res.redirect("/admin/login");
  res.render("admin-register", { admin: req.session.admin || null });
}));

router.post("/register", wrapAsync(async (req, res) => {
  const count = await Admin.countDocuments();
  if (count > 0 && !req.session.admin) {
    return res.status(403).json({ error: "Unauthorized" });
  }
  const { name, email, password } = req.body;
  if (!name || !email || !password) {
    req.session.flash = { type: "error", message: "All fields required" };
    return res.redirect("/admin/register");
  }
  const pwErrors = validatePassword(password);
  if (pwErrors.length > 0) {
    req.session.flash = { type: "error", message: pwErrors.join(". ") };
    return res.redirect("/admin/register");
  }
  const cleanEmail = sanitizeEmail(email);
  if (!validateEmail(cleanEmail)) {
    req.session.flash = { type: "error", message: "Invalid email" };
    return res.redirect("/admin/register");
  }
  if (await Admin.findOne({ email: cleanEmail })) {
    req.session.flash = { type: "error", message: "Admin email already exists" };
    return res.redirect("/admin/register");
  }
  const hashed = await bcrypt.hash(password, 10);
  await new Admin({ name: sanitizeString(name), email: cleanEmail, password: hashed }).save();
  if (req.session.admin) {
    await logAudit(req.session.admin.id, req.session.admin.email, "create_admin", "", cleanEmail);
  }
  req.session.flash = { type: "success", message: "Admin created. Please log in." };
  res.redirect("/admin/login");
}));

router.get("/dashboard", adminGuard, wrapAsync(async (req, res) => {
  const { search } = req.query;
  let query = {};
  if (search) {
    const re = new RegExp(search, "i");
    query = { $or: [{ name: re }, { email: re }] };
  }
  const users = await User.find(query).sort({ createdAt: -1 }).lean();
  const totalUsers = await User.countDocuments();
  const totalMessages = await Message.countDocuments();
  const recentMessages = await Message.countDocuments({
    createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
  });
  const waConnected = Object.keys(clients).length;
  const tgConnected = Object.keys(tgClients).filter(uid => tgClients[uid]?.client?.connected).length;
  const connectedUsers = {};
  for (const uid of Object.keys(clients)) connectedUsers[uid] = "whatsapp";
  for (const uid of Object.keys(tgClients)) {
    if (tgClients[uid]?.client?.connected) connectedUsers[uid] = connectedUsers[uid] ? "both" : "telegram";
  }
  res.render("admin-dashboard", {
    users,
    stats: { totalUsers, totalMessages, recentMessages, waConnected, tgConnected },
    connectedUsers,
    search: search || ""
  });
}));

router.post("/change-password", adminGuard, wrapAsync(async (req, res) => {
  const { current, password } = req.body;
  if (!current || !password) return res.json({ success: false, message: "All fields required" });
  const pwErrors = validatePassword(password);
  if (pwErrors.length > 0) return res.json({ success: false, message: pwErrors.join(". ") });
  const admin = await Admin.findById(req.session.admin.id);
  if (!admin || !(await bcrypt.compare(current, admin.password))) {
    return res.json({ success: false, message: "Current password incorrect" });
  }
  admin.password = await bcrypt.hash(password, 10);
  await admin.save();
  await logAudit(req.session.admin.id, req.session.admin.email, "change_password");
  res.json({ success: true });
}));

router.get("/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) logger.error({ err }, "Admin logout error");
    res.clearCookie("connect.sid");
    res.redirect("/admin/login");
  });
});

router.put("/users/:id/edit", adminGuard, wrapAsync(async (req, res) => {
  const { name, email, password } = req.body;
  const updateData = { name: sanitizeString(name), email: sanitizeEmail(email) };
  if (password && password.trim() !== "") {
    const pwErrors = validatePassword(password);
    if (pwErrors.length > 0) return res.json({ success: false, message: pwErrors.join(". ") });
    updateData.password = await bcrypt.hash(password, 10);
  }
  await User.findByIdAndUpdate(req.params.id, updateData);
  await logAudit(req.session.admin.id, req.session.admin.email, "edit", req.params.id, email, password ? "password changed" : "");
  res.json({ success: true });
}));

router.post("/users/:id/force-logout", adminGuard, wrapAsync(async (req, res) => {
  const userId = req.params.id;
  const sock = clients[userId];
  if (!sock) return res.status(404).json({ success: false, message: "User not connected" });
  await sock.logout();
  delete clients[userId];
  await logAudit(req.session.admin.id, req.session.admin.email, "logout", userId);
  res.json({ success: true });
}));

router.post("/users/:id/block-ip", adminGuard, wrapAsync(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) return res.json({ success: false, message: "User not found" });
  const ip = user.lastLoginIP;
  if (!ip) return res.json({ success: false, message: "User has no known IP" });
  if (!user.blockedIPs.includes(ip)) {
    user.blockedIPs.push(ip);
    await user.save();
  }
  await logAudit(req.session.admin.id, req.session.admin.email, "block", req.params.id, user.email, ip);
  res.json({ success: true, blockedIP: ip });
}));

router.post("/users/:id/unblock-ip", adminGuard, wrapAsync(async (req, res) => {
  const { ip } = req.body;
  const user = await User.findById(req.params.id);
  if (!user) return res.json({ success: false, message: "User not found" });
  user.blockedIPs = user.blockedIPs.filter(bip => bip !== ip);
  await user.save();
  await logAudit(req.session.admin.id, req.session.admin.email, "unblock", user._id.toString(), user.email, ip);
  res.json({ success: true });
}));

router.delete("/delete-user/:id", adminGuard, wrapAsync(async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  await User.findByIdAndDelete(req.params.id);
  await logAudit(req.session.admin.id, req.session.admin.email, "delete", req.params.id, user?.email);
  res.json({ success: true });
}));

router.get("/users/:id/settings", adminGuard, wrapAsync(async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) return res.redirect("/admin/dashboard");
  res.render("admin-user-settings", { user });
}));

router.get("/users/:id/messages", adminGuard, wrapAsync(async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) return res.redirect("/admin/dashboard");
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = 50;
  const total = await Message.countDocuments({ userId: req.params.id });
  const messages = await Message.find({ userId: req.params.id })
    .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean();
  res.render("admin-user-messages", { user, messages, page, total, pages: Math.ceil(total / limit) });
}));

router.get("/users/:id/conversations", adminGuard, wrapAsync(async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) return res.redirect("/admin/dashboard");
  const conversations = await Conversation.find({ userId: req.params.id }).sort({ updatedAt: -1 }).lean();
  res.render("admin-conversations", { user, conversations });
}));

router.get("/analytics", adminGuard, wrapAsync(async (req, res) => {
  const totalUsers = await User.countDocuments();
  const totalMessages = await Message.countDocuments();
  const messagesByDay = await Message.aggregate([
    { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
    { $sort: { _id: 1 } }, { $limit: 30 }
  ]);
  const platforms = await Message.aggregate([
    { $group: { _id: "$platform", count: { $sum: 1 } } }
  ]);
  const busyHours = await Message.aggregate([
    { $group: { _id: { $hour: "$createdAt" }, count: { $sum: 1 } } },
    { $sort: { _id: 1 } }
  ]);
  const topContacts = await Message.aggregate([
    { $group: { _id: { userId: "$userId", from: "$from" }, count: { $sum: 1 } } },
    { $sort: { count: -1 } }, { $limit: 10 }
  ]);
  res.render("admin-analytics", {
    stats: { totalUsers, totalMessages },
    messagesByDay, platforms, busyHours, topContacts
  });
}));

router.get("/audit-log", adminGuard, wrapAsync(async (req, res) => {
  const logs = await AuditLog.find().sort({ createdAt: -1 }).limit(100).lean();
  res.render("admin-audit-log", { logs });
}));

router.get("/broadcast", adminGuard, wrapAsync(async (req, res) => {
  const users = await User.find().lean();
  res.render("admin-broadcast", { users });
}));

router.post("/broadcast", adminGuard, wrapAsync(async (req, res) => {
  const { userIds, message, platform } = req.body;
  const targets = userIds === "all" ? Object.keys(clients) : (Array.isArray(userIds) ? userIds : [userIds]);
  let sent = 0;
  for (const uid of targets) {
    const sock = clients[uid];
    if (sock && platform !== "telegram") {
      try { await sock.sendMessage(sock.user?.id || "status@broadcast", { text: message }); sent++; } catch (e) { logger.error({ err: e }, "Broadcast WA error"); }
    }
    const tg = tgClients[uid]?.client;
    if (tg && platform !== "whatsapp") {
      try { await tg.sendMessage("me", { message }); sent++; } catch (e) { logger.error({ err: e }, "Broadcast TG error"); }
    }
  }
  await logAudit(req.session.admin.id, req.session.admin.email, "broadcast", "", "", `Sent to ${sent} users`);
  res.json({ success: true, sent });
}));

router.post("/backup-user/:id", adminGuard, wrapAsync(async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) return res.json({ success: false });
  const messages = await Message.find({ userId: req.params.id }).lean();
  const conversations = await Conversation.find({ userId: req.params.id }).lean();
  res.json({ success: true, data: { user, messages, conversations } });
}));

router.post("/restore-user/:id", adminGuard, wrapAsync(async (req, res) => {
  const { settings } = req.body;
  await User.findByIdAndUpdate(req.params.id, { settings });
  res.json({ success: true });
}));

export default router;
