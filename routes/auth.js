import { Router } from "express";
import bcrypt from "bcryptjs";
import User from "../models/User.js";
import Admin from "../models/Admin.js";
import { validatePassword, validateEmail, sanitizeString, sanitizeEmail } from "../utils/validation.js";
import { wrapAsync } from "../utils/asyncHandler.js";
import logger from "../utils/logger.js";

const router = Router();

function getIp(req) {
  return req.headers["x-forwarded-for"]?.split(",")[0] || req.socket.remoteAddress;
}

router.get("/login", (req, res) => {
  res.render("login");
});

router.post("/login", wrapAsync(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    req.session.flash = { type: "error", message: "All fields required" };
    return res.redirect("/login");
  }

  const user = await User.findOne({ email: sanitizeEmail(email) });
  if (!user || !(await bcrypt.compare(password, user.password))) {
    req.session.flash = { type: "error", message: "Invalid credentials" };
    return res.redirect("/login");
  }

  if (user.blockedIPs.includes(getIp(req))) {
    req.session.flash = { type: "error", message: "Login from your IP has been blocked." };
    return res.redirect("/login");
  }

  req.session.user = { id: user._id, name: user.name, email: user.email };
  user.lastLoginIP = getIp(req);
  await user.save();
  logger.info({ userId: user._id }, "User logged in");
  res.redirect("/dashboard");
}));

router.get("/register", (req, res) => {
  res.render("register");
});

router.post("/register", wrapAsync(async (req, res) => {
  const { name, email, password, confirmPassword } = req.body;
  if (!name || !email || !password || !confirmPassword) {
    req.session.flash = { type: "error", message: "All fields required" };
    return res.redirect("/register");
  }
  if (password !== confirmPassword) {
    req.session.flash = { type: "error", message: "Passwords do not match" };
    return res.redirect("/register");
  }

  const pwErrors = validatePassword(password);
  if (pwErrors.length > 0) {
    req.session.flash = { type: "error", message: pwErrors.join(". ") };
    return res.redirect("/register");
  }

  const cleanEmail = sanitizeEmail(email);
  if (!validateEmail(cleanEmail)) {
    req.session.flash = { type: "error", message: "Invalid email address" };
    return res.redirect("/register");
  }

  if (await User.findOne({ email: cleanEmail })) {
    req.session.flash = { type: "error", message: "Email already exists" };
    return res.redirect("/register");
  }

  const ip = getIp(req);
  const hashed = await bcrypt.hash(password, 10);
  await new User({ name: sanitizeString(name), email: cleanEmail, password: hashed, registerIP: ip, lastLoginIP: ip }).save();
  req.session.flash = { type: "success", message: "Registration successful. Please log in." };
  logger.info({ email: cleanEmail }, "User registered");
  res.redirect("/login");
}));

router.get("/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) logger.error({ err }, "Logout error");
    res.clearCookie("connect.sid");
    res.redirect("/login");
  });
});

export default router;
