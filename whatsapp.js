// whatsapp.js
import fs from "fs";
import path from "path";
import qrcode from "qrcode";
import fetch from "node-fetch";
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} from "@whiskeysockets/baileys";

const io = null;
export function setSocketIO(socketIO) {
  io = socketIO;
}


const SESSIONS_DIR = path.resolve("./sessions");
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR);

export const clients = {};
const reconnectTimers = {};

export function getClient(userId) {
  return clients[userId];
}

export async function logoutSession(userId) {
  try {
    const sock = clients[userId];
    if (sock) {
      await sock.logout().catch(() => {});
      delete clients[userId];
    }

    const sessionPath = path.join(SESSIONS_DIR, userId);
    if (fs.existsSync(sessionPath)) fs.rmSync(sessionPath, { recursive: true, force: true });

    if (reconnectTimers[userId]) clearTimeout(reconnectTimers[userId]);

    console.log(`[${userId}] logged out & session removed.`);
  } catch (e) {
    console.error("logout error", e);
  }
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
        onStatus("QR_READY")
        if (io) {
          io.emit("status-update", {
            userId,
            status : "QR_READY"
          });
        }
        console.log(`[${userId}] QR generated`);
      }

      if (connection === "open") {
        onStatus("CONNECTED");
        if (io) {
          io.emit("status-update", {
            userId,
            status : "CONNECTED"
          });
        }
        console.log(`[${userId}] WhatsApp connected!`);
        if (reconnectTimers[userId]) clearTimeout(reconnectTimers[userId]);
      }

      if (connection === "close") {
        const reason = lastDisconnect?.error?.output?.statusCode;
        console.log(`[${userId}] disconnected. Reason:`, reason);
        onStatus("DISCONNECTED");
        if (io) {
          io.emit("status-update", {
            userId,
            status : "DISCONNECTED"
          });
        }

        if (reason === DisconnectReason.loggedOut || reason === 405) {
          await logoutSession(userId);
          onStatus("LOGGED_OUT");
          if (io) {
          io.emit("status-update", {
            userId,
            status : "LOGGED_OUT"
          });
        }
          return;
        }

        // Reconnect with exponential backoff
        reconnectTimers[userId] = setTimeout(() => startSession(userId, onQR, onStatus), Math.min(5000, 60000));
      }
    });

    // ---------------- Message handler ----------------
    sock.ev.on("messages.upsert", async ({ messages }) => {
      const msg = messages[0];
      if (!msg.message || msg.key.fromMe) return;

      const from = msg.key.remoteJid;
      const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";

      if (!text) return;

      if(cooldown[from]) {
        console.log(`[${userId}] Cooldown active for ${from}, skipping message.`);
        return;
      }
      cooldown[from] = true;
      setTimeout(() => { delete cooldown[from]; }, 10000); // 10 seconds cooldown

      console.log(`[${userId}] Message from ${from}:`, text);

      await new Promise(r => setTimeout(r, 1200));

      const reply = await askAI(text);
      if (reply) await sock.sendMessage(from, { text: reply });
    });

    return sock;

  } catch (err) {
    console.error(`[${userId}] startSession error:`, err);
    onStatus("ERROR");
  }
}

async function askAI(message) {
  const promptFile = "joe_prompt.txt";
  const systemPrompt = fs.existsSync(promptFile)
    ? fs.readFileSync(promptFile, "utf8")
    : "You are Joe, a friendly Offshore engineer. kind and lovely. a devoted man to family";

  const payload = {
    model: "gpt-4o-mini",
    input: [
      { role: "system", content: systemPrompt },
      { role: "user", content: message }
    ],
    temperature: 0.9,
    max_output_tokens: 200
  };

  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();

    const outputs = data.output
      ?.flatMap(o => o.content)
      ?.filter(c => c.type === "output_text")
      ?.map(c => c.text);

    if (outputs?.length) return outputs.join("\n").trim();
    return "Hmm… I’m thinking.";
  } catch (err) {
    console.error("askAI() Error:", err);
    return "Oops, something went wrong.";
  }
}