import * as dotenv from "dotenv";
dotenv.config();

import express from "express";
import session from "express-session";
import http from "http";
import { Server } from "socket.io";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import MongoStore from "connect-mongo";
import User from "./models/User.js";
import { startSession, logoutSession , clients } from "./whatsapp.js";
import { startLogin, submitCode, submitPassword, telegramEvents } from "./telegram.js";
import cors from "cors";

const app = express();
const server = http.createServer(app);
export const io = new Server(server);
app.use(cors());

app.set("view engine", "ejs");
app.use(express.static("public"));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// MongoDB connection
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log("MongoDB connected"))
  .catch(err => console.error(err));

// Admin model
const AdminSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
});
const Admin = mongoose.model("Admin", AdminSchema);

// Session
app.use(session({
  name: "connect.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({ mongoUrl: process.env.MONGO_URI }),
  cookie: { maxAge: 15 * 60 * 1000, httpOnly: true, sameSite: "lax" },
}));

// Flash messages
app.use((req, res, next) => {
  res.locals.flash = req.session.flash;
  delete req.session.flash;
  next();
});

function authGuard(req, res, next) {
  if (!req.session.user) {
    req.session.flash = { type: "error", message: "Please log in" };
    return res.redirect("/login");
  }
  res.locals.user = req.session.user;
  next();
}

function adminGuard(req, res, next) {
  if (!req.session.admin) {
    req.session.flash = { type: "error", message: "Please log in as admin" };
    return res.redirect("/admin/login");
  }
  res.locals.admin = req.session.admin;
  next();
}

function getIp(req) {
  return req.headers['x-forwarded-for']?.split(",")[0] || req.socket.remoteAddress;
}
app.get("/", (req, res) => res.render("index"));

app.get("/login", (req, res) => res.render("login"));
app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    req.session.flash = { type: "error", message: "All fields required" };
    return res.redirect("/login");
  }
 
  const user = await User.findOne({ email });
  if (!user || !(await bcrypt.compare(password, user.password))) {
    req.session.flash = { type: "error", message: "Invalid credentials" };
    return res.redirect("/login");
  }
  
  req.session.user = { id: user._id, name: user.name, email: user.email};
  res.redirect("/dashboard");

  if(user.blockedIPs.includes(getIp(req))) {
    req.session.flash = { type: "error", message: "Login from your IP has been blocked." };
    req.session.destroy();
    return res.redirect("/login");
  }
  const ip = getIp(req);
  user.lastLoginIP = ip;
  user.save();
});

app.post("/admin/users/:id/unblock-ip", adminGuard, async (req, res) => {
  const { ip } = req.body;

  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.json({ success: false, message: "User not found" });

    user.blockedIPs = user.blockedIPs.filter(bip => bip !== ip);
    await user.save();

    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.json({ success: false, message: err.message });
  }
});


app.get("/register", (req, res) => res.render("register"));
app.post("/register", async (req, res) => {
  const { name, email, password, confirmPassword } = req.body;
  if (!name || !email || !password || !confirmPassword) {
    req.session.flash = { type: "error", message: "All fields required" };
    return res.redirect("/register");
  }
  if (password !== confirmPassword) {
    req.session.flash = { type: "error", message: "Passwords do not match" };
    return res.redirect("/register");
  }
  if (await User.findOne({ email })) {
    req.session.flash = { type: "error", message: "Email already exists" };
    return res.redirect("/register");
  }

  const ip = req.headers['x-forwarded-for']?.split(",") || req.socket.remoteAddress;

  const hashed = await bcrypt.hash(password, 10);
  await new User({ name, email, password: hashed , registerIP: ip, lastLoginIP: ip }).save();
  req.session.flash = { type: "success", message: "Registration successful. Please log in." };
  res.redirect("/login");
});

app.get("/dashboard", authGuard, (req, res) => res.render("dashboard"));
app.get("/whatsapp", authGuard, (req, res) => res.render("whatsapp"));
app.get("/telegram", authGuard, (req, res) => res.render("telegram"));
app.get("/settings", authGuard, (req, res) => res.render("settings"));

app.get("/logout", (req, res) => {
  req.session.destroy(err => {
    res.clearCookie("connect.sid");
    res.redirect("/login");
  });
});

app.get("/admin/login", (req, res) => {
  res.render("admin-login");
});

app.post("/admin/login", async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    req.session.flash = { type: "error", message: "All fields required" };
    return res.redirect("/admin/login");
  }

  const admin = await Admin.findOne({ email });
  if (!admin || !(await bcrypt.compare(password, admin.password))) {
    req.session.flash = { type: "error", message: "Invalid admin credentials" };
    return res.redirect("/admin/login");
  }

  req.session.admin = {
    id: admin._id,
    name: admin.name,
    email: admin.email
  };

  res.redirect("/admin/dashboard");
});


app.get("/admin/dashboard", adminGuard, async (req, res) => {
  const users = await User.find().sort({ createdAt: -1 });
  res.render("admin-dashboard", { users });
});

app.get("/admin/logout", (req, res) => {
  req.session.destroy(err => {
    res.clearCookie("connect.sid");
    res.redirect("/admin/login");
  });
});

app.put("/admin/users/:id/edit", adminGuard, async (req, res) => {
  try {
    const { name, email, password } = req.body;

    const updateData = { name, email };

    if (password && password.trim() !== "") {
      updateData.password = await bcrypt.hash(password, 10);
    }

    await User.findByIdAndUpdate(req.params.id, updateData);

    return res.json({ success: true });
  } catch (err) {
    console.error("Edit user error:", err);
    return res.status(500).json({ success: false });
  }
});

app.post("/admin/users/:id/force-logout", adminGuard, async (req, res) => {
  const userId = req.params.id;
  try {
    const sock = clients[userId];

    if (!sock) {
      return res.status(404).json({ success: false, message: "User not connected" });
    }

    await sock.logout();
    delete clients[userId];

    res.json({ success: true });

  } catch (err) {
    console.error("Force logout error:", err);
    res.status(500).json({ success: false });
  }
});

app.post("/admin/users/:id/block-ip", adminGuard, async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.json({ success: false, message: "User not found" });

    const ip = user.lastLoginIP;
    if (!ip) return res.json({ success: false, message: "User has no known IP" });

    if (!user.blockedIPs.includes(ip)) {
      user.blockedIPs.push(ip);
      await user.save();
    }

    res.json({ success: true, blockedIP: ip });
  } catch (err) {
    console.error(err);
    res.json({ success: false, message: err.message });
  }
});

app.delete("/admin/delete-user/:id", adminGuard, async (req, res) => {
  try {
    await User.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.json({ success: false });
  }
});

io.on("connection", (socket) => {
  console.log("Socket connected:", socket.id);

  // get user ID from handshake auth
  const userId = socket.handshake?.auth?.userId;
  if (!userId) {
    console.error("No userId provided in handshake");
    socket.emit("status", "NO_USER_ID");
    return;
  }

  // Start WhatsApp session for this user
  startSession(
    userId,
    (qr) => socket.emit("qr", qr),         // QR code callback
    (status) => socket.emit("status", status) // status updates
  ).catch((err) => {
    console.error(`[${userId}] startSession error:`, err);
    socket.emit("status", "ERROR");
  });

  socket.on("disconnect", () => {
    console.log(`Socket disconnected: ${socket.id} (user: ${userId})`);
    // session still stays alive in memory; bot keeps running
  });
});

// --- TELEGRAM EVENTS ---
telegramEvents.on("status", ({ userId, status }) => {
  io.emit("status-update", { userId, platform: "tg", status });
});

app.post("/connect", async (req, res) => {
  const { userId, apiId, apiHash, phone } = req.body;
  try {
    const result = await startLogin({ userId, apiId, apiHash, phone });
    if (result.status === "CODE_SENT" && result.message?.includes("Previous session invalid")) {
      return res.json({ status: "CODE_SENT", message: "Previous session invalid. Start fresh." });
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ status: "ERROR", message: err.message });
  }
});

app.post("/submit-code", async (req, res) => {
  const { userId, code } = req.body;
  try {
    const result = await submitCode(userId, code);
    res.json(result);
  } catch (err) {
    res.status(500).json({ status: "ERROR", message: err.message });
  }
});

app.post("/submit-password", async (req, res) => {
  const { userId, password } = req.body;
  try {
    const result = await submitPassword(userId, password);
    res.json(result);
  } catch (err) {
    res.status(500).json({ status: "ERROR", message: err.message });
  }
});

server.listen(process.env.PORT || 3000, () =>
  console.log(`Server running on port ${process.env.PORT || 3000}`)
);
