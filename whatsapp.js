import fs from "fs";
import path from "path";
import qrcode from "qrcode";
import { downloadContentFromMessage } from "@whiskeysockets/baileys";
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} from "@whiskeysockets/baileys";

import { askAI } from "./services/ai.js";
import { getConversationContext, saveConversationMessage, saveMessage } from "./services/conversation.js";
import { fireWebhook } from "./services/webhook.js";
import logger from "./utils/logger.js";

let io = null;
export function setSocketIO(socketIO) { io = socketIO; }

const SESSIONS_DIR = path.resolve("./sessions");
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR);

export const clients = {};
const reconnectTimers = {};
const reconnectAttempts = {};
const cooldown = {};
export const userSettings = {};

export function setUserSettings(userId, settings) {
  userSettings[userId] = settings;
}

export function getClient(userId) { return clients[userId]; }

export async function logoutSession(userId) {
  try {
    const sock = clients[userId];
    if (sock) { await sock.logout().catch(() => {}); delete clients[userId]; }
    const sessionPath = path.join(SESSIONS_DIR, userId);
    if (fs.existsSync(sessionPath)) fs.rmSync(sessionPath, { recursive: true, force: true });
    if (reconnectTimers[userId]) clearTimeout(reconnectTimers[userId]);
    logger.info({ userId }, "WhatsApp logged out & session removed");
  } catch (e) {
    logger.error({ err: e, userId }, "WhatsApp logout error");
  }
}

async function downloadMedia(sock, msg) {
  try {
    const key = msg.key?.id;
    const dir = path.resolve("./media");
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let stream, ext;
    if (msg.message?.imageMessage) {
      stream = await downloadContentFromMessage(msg.message.imageMessage, "image");
      ext = "jpg";
    } else if (msg.message?.videoMessage) {
      stream = await downloadContentFromMessage(msg.message.videoMessage, "video");
      ext = "mp4";
    } else if (msg.message?.audioMessage) {
      stream = await downloadContentFromMessage(msg.message.audioMessage, "audio");
      ext = msg.message.audioMessage.ptt ? "ogg" : "mp3";
    } else if (msg.message?.documentMessage) {
      stream = await downloadContentFromMessage(msg.message.documentMessage, "document");
      ext = "bin";
    } else return null;
    const filePath = path.join(dir, `${key}.${ext}`);
    const writeStream = fs.createWriteStream(filePath);
    for await (const chunk of stream) writeStream.write(chunk);
    writeStream.end();
    return filePath;
  } catch (e) {
    logger.error({ err: e }, "Media download error");
    return null;
  }
}

async function transcribeAudio(filePath) {
  try {
    const FormData = (await import("form-data")).default;
    const fetch = (await import("node-fetch")).default;
    const form = new FormData();
    form.append("file", fs.createReadStream(filePath));
    form.append("model", "whisper-1");
    const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: form
    });
    const data = await res.json();
    return data.text || "";
  } catch (e) {
    logger.error({ err: e }, "Transcription error");
    return "";
  }
}

async function describeImage(filePath) {
  try {
    const fetch = (await import("node-fetch")).default;
    const base64 = fs.readFileSync(filePath, { encoding: "base64" });
    const ext = path.extname(filePath).slice(1);
    const mime = ext === "jpg" ? "jpeg" : ext;
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.2-90b-vision-preview",
        messages: [{
          role: "user",
          content: [
            { type: "text", text: "Describe this image concisely." },
            { type: "image_url", image_url: { url: `data:image/${mime};base64,${base64}` } }
          ]
        }],
        max_tokens: 200
      })
    });
    const data = await res.json();
    return data.choices?.[0]?.message?.content || "[Could not describe image]";
  } catch (e) {
    logger.error({ err: e }, "Image describe error");
    return "[Error processing image]";
  }
}

const COMMANDS = {
  help: "Available commands:\n!help — Show this\n!status — Bot connection status\n!ping — Check if bot is alive\n!time — Current time\n!id — Your chat ID",
  ping: "Pong! I'm here.",
};

async function handleCommands(text, from, userId, sock) {
  const cmd = text.toLowerCase().split(" ")[0];
  if (cmd === "!help") {
    await sock.sendMessage(from, { text: COMMANDS.help });
    return true;
  }
  if (cmd === "!ping") {
    await sock.sendMessage(from, { text: "Pong! I'm here." });
    return true;
  }
  if (cmd === "!status") {
    const s = userSettings[userId] || {};
    const status = `🤖 Bot Status:\nAuto-reply: ${s.autoReply !== false ? "ON" : "OFF"}\nModel: ${s.model || "llama-3.3-70b-versatile"}\nDelay: ${s.delay || 1}s\nCooldown: ${s.cooldown || 1}s`;
    await sock.sendMessage(from, { text: status });
    return true;
  }
  if (cmd === "!time") {
    await sock.sendMessage(from, { text: `🕐 ${new Date().toLocaleString()}` });
    return true;
  }
  if (cmd === "!id") {
    await sock.sendMessage(from, { text: `Your chat ID: ${from}` });
    return true;
  }
  return false;
}

export async function startSession(userId, onQR = () => {}, onStatus = () => {}) {
  try {
    const sessionPath = path.join(SESSIONS_DIR, userId);
    if (!fs.existsSync(sessionPath)) fs.mkdirSync(sessionPath, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      auth: state,
      version,
      browser: [`WhatsApp-Bot-${userId}`, "Chrome", "1.0.0"],
      syncFullHistory: false,
    });

    clients[userId] = sock;
    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async ({ connection, qr, lastDisconnect }) => {
      if (qr) {
        const qrDataUrl = await qrcode.toDataURL(qr);
        onQR(qrDataUrl);
        onStatus("QR_READY");
        if (io) io.emit("status-update", { userId, status: "QR_READY" });
        logger.info({ userId }, "QR generated");
      }

      if (connection === "open") {
        onStatus("CONNECTED");
        if (io) io.emit("status-update", { userId, status: "CONNECTED" });
        logger.info({ userId }, "WhatsApp connected");
        reconnectAttempts[userId] = 0;
        if (reconnectTimers[userId]) clearTimeout(reconnectTimers[userId]);
      }

      if (connection === "close") {
        const reason = lastDisconnect?.error?.output?.statusCode;
        logger.warn({ userId, reason }, "WhatsApp disconnected");
        onStatus("DISCONNECTED");
        if (io) io.emit("status-update", { userId, status: "DISCONNECTED" });

        if (reason === DisconnectReason.loggedOut || reason === 405) {
          await logoutSession(userId);
          onStatus("LOGGED_OUT");
          if (io) io.emit("status-update", { userId, status: "LOGGED_OUT" });
          return;
        }

        const attempts = (reconnectAttempts[userId] || 0) + 1;
        reconnectAttempts[userId] = attempts;
        const d = Math.min(1000 * Math.pow(2, attempts), 60000);
        reconnectTimers[userId] = setTimeout(() => startSession(userId, onQR, onStatus), d);
      }
    });

    sock.ev.on("messages.upsert", async ({ messages }) => {
      const msg = messages[0];
      if (!msg.message || msg.key.fromMe) return;

      const from = msg.key.remoteJid;
      const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";

      if (!text && !msg.message.imageMessage && !msg.message.audioMessage) return;

      const settings = userSettings[userId] || {};
      if (settings.autoReply === false) return;

      if (cooldown[from]) return;
      const cdMs = (parseInt(settings.cooldown) || 1) * 1000;
      cooldown[from] = true;
      setTimeout(() => { delete cooldown[from]; }, cdMs);

      logger.info({ userId, from }, "WhatsApp message received");

      const humanDelay = 4000 + Math.random() * 6000;
      await new Promise(r => setTimeout(r, humanDelay));

      let inputText = text;
      if (msg.message.imageMessage && !text) {
        await sock.sendPresenceUpdate("composing", from);
        await sock.sendMessage(from, { text: "👀 Let me look at that image..." });
        const filePath = await downloadMedia(sock, msg);
        if (filePath) {
          inputText = await describeImage(filePath);
          inputText = `[Image: ${inputText}]`;
        }
      } else if (msg.message.audioMessage) {
        await sock.sendPresenceUpdate("composing", from);
        await sock.sendMessage(from, { text: "🎧 Let me listen..." });
        const filePath = await downloadMedia(sock, msg);
        if (filePath) {
          inputText = await transcribeAudio(filePath);
          inputText = `[Voice: ${inputText}]`;
        }
      } else if (msg.message.imageMessage && text) {
        const filePath = await downloadMedia(sock, msg);
        if (filePath) {
          const desc = await describeImage(filePath);
          inputText = `${text}\n[Image: ${desc}]`;
        }
      }

      if (!inputText || !inputText.trim()) return;

      const cmdHandled = await handleCommands(inputText, from, userId, sock);
      if (cmdHandled) return;

      await sock.sendPresenceUpdate("composing", from);

      const baseDelay = Math.max((parseInt(settings.delay) || 1) * 1000, 800);
      await new Promise(r => setTimeout(r, baseDelay));

      const context = await getConversationContext(userId, from);
      await saveConversationMessage(userId, from, "user", inputText, "whatsapp");

      const reply = await askAI(inputText, settings, context);

      if (reply) {
        const typingMs = Math.min(reply.length * 150, 10000);
        await new Promise(r => setTimeout(r, typingMs));
      }

      await sock.sendPresenceUpdate("available", from);
      if (reply) await sock.sendMessage(from, { text: reply });

      await saveConversationMessage(userId, from, "assistant", reply || "", "whatsapp");
      await saveMessage(userId, "whatsapp", from, inputText, reply);
      fireWebhook(userId, "message", { platform: "whatsapp", from, incoming: inputText, reply });

      if (io) {
        io.emit("new-message", { userId, from, incoming: inputText, reply, timestamp: new Date().toISOString() });
      }
    });

    return sock;
  } catch (err) {
    logger.error({ err, userId }, "startSession error");
    onStatus("ERROR");
  }
}
