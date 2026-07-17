import "dotenv/config";
import express from "express";
import session from "express-session";
import http from "http";
import { Server } from "socket.io";
import mongoose from "mongoose";
import MongoStore from "connect-mongo";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import cookieParser from "cookie-parser";

import Message from "./models/Message.js";
import User from "./models/User.js";
import { startSession, setSocketIO, setUserSettings } from "./whatsapp.js";
import { setUserSettings as setTgUserSettings, telegramEvents } from "./telegram.js";
import { csrfProtection } from "./middlewares/csrf.js";
import logger from "./utils/logger.js";
import { wrapAsync } from "./utils/asyncHandler.js";

import authRoutes from "./routes/auth.js";
import dashboardRoutes from "./routes/dashboard.js";
import adminRoutes from "./routes/admin.js";

const app = express();
const server = http.createServer(app);
export const io = new Server(server);
setSocketIO(io);

// Security headers
app.use(helmet({ contentSecurityPolicy: false }));

// CORS
app.use(cors({ origin: process.env.CORS_ORIGIN || true, credentials: true }));

// Request parsing
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(cookieParser());

// View engine
app.set("view engine", "ejs");
app.use(express.static("public"));

// Rate limiters
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: "Too many attempts, try again later" },
  standardHeaders: true,
  legacyHeaders: false,
});

const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
});

app.use("/login", authLimiter);
app.use("/register", authLimiter);
app.use("/admin/login", authLimiter);

// MongoDB
mongoose.connect(process.env.MONGO_URI)
  .then(() => logger.info("MongoDB connected"))
  .catch(err => logger.fatal({ err }, "MongoDB connection failed"));

// Session
app.use(session({
  name: "connect.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({ mongoUrl: process.env.MONGO_URI }),
  cookie: {
    maxAge: 24 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  },
}));

// CSRF protection
app.use(csrfProtection);

// Flash messages
app.use((req, res, next) => {
  res.locals.flash = req.session.flash;
  delete req.session.flash;
  next();
});

// Request logger
app.use((req, res, next) => {
  logger.debug({ method: req.method, url: req.url, ip: req.ip }, "Request");
  next();
});

// Routes
app.use("/", authRoutes);
app.use("/", dashboardRoutes);
app.use("/admin", adminRoutes);

// Home
app.get("/", (req, res) => res.render("index"));

// --- WhatsApp API ---
import("./routes/whatsapp.js").then(mod => app.use("/api/whatsapp", apiLimiter, mod.default));
import("./routes/telegram.js").then(mod => app.use("/api/telegram", apiLimiter, mod.default));

// --- Socket.io ---
io.on("connection", async (socket) => {
  logger.info({ socketId: socket.id }, "Socket connected");

  const userId = socket.handshake?.auth?.userId;
  if (!userId) {
    logger.error("No userId in socket handshake");
    socket.emit("status", "NO_USER_ID");
    return;
  }

  startSession(
    userId,
    (qr) => socket.emit("qr", qr),
    (status) => socket.emit("status", status)
  ).catch((err) => {
    logger.error({ err, userId }, "startSession error");
    socket.emit("status", "ERROR");
  });

  try {
    const user = await User.findById(userId);
    if (user?.settings) {
      setUserSettings(userId, user.settings);
    }
    if (user?.language) {
      setUserSettings(userId, { ...user.settings, language: user.language });
    }
  } catch (err) {
    logger.error({ err, userId }, "Load user settings error");
  }

  socket.on("disconnect", () => {
    logger.info({ socketId: socket.id, userId }, "Socket disconnected");
  });

  socket.on("save-settings", wrapAsync(async (settings) => {
    const user = await User.findById(userId);
    if (user) {
      user.settings = settings;
      await user.save();
      setUserSettings(userId, settings);
      setTgUserSettings(userId, settings);
      socket.emit("settings-saved", { message: "Saved" });
    }
  }));

  socket.on("load-settings", wrapAsync(async () => {
    const user = await User.findById(userId);
    if (user) {
      socket.emit("load-settings", user.settings || {});
    }
  }));

  socket.on("save-message", wrapAsync(async (msg) => {
    await new Message({ ...msg, userId }).save();
  }));

  socket.emit("dashboard-stats", {
    messages: await Message.countDocuments({ userId }),
    conversations: (await Message.distinct("from", { userId })).length,
  });
});

// Telegram events
telegramEvents.on("status", ({ userId, status }) => {
  io.emit("status-update", { userId, platform: "tg", status });
  io.emit("telegram-status", { userId, status });
});

// Global error handler
app.use((err, req, res, next) => {
  logger.error({ err, method: req.method, url: req.url }, "Unhandled error");
  if (req.xhr || req.headers.accept?.includes("json")) {
    return res.status(500).json({ error: "Internal server error" });
  }
  req.session.flash = { type: "error", message: "Something went wrong" };
  res.redirect("/");
});

server.listen(process.env.PORT || 3000, () =>
  logger.info(`Server running on port ${process.env.PORT || 3000}`)
);
