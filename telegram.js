import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { NewMessage } from "telegram/events/index.js";
import OpenAI from "openai";
import fs from "fs/promises";
import path from "path";
import dotenv from "dotenv";
import EventEmitter from "events";
// import { userStatus } from "./statusStore.js";

export const telegramEvents = new EventEmitter();

dotenv.config();
const OPENAI_KEY = process.env.OPENAI_API_KEY;
const openai = new OpenAI({ apiKey: OPENAI_KEY });

const clients = {}; 

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

import fsSync from "fs";
const joePrompt = fsSync.readFileSync(new URL("./joe_prompt.txt", import.meta.url), { encoding: "utf8" });

async function askOpenAI(userMessage) {
  try {
    const resp = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: joePrompt },
        { role: "user", content: userMessage }
      ],
      temperature: 0.7,
      max_tokens: 600,
    });

    return resp.choices?.[0]?.message?.content ?? "Give me a moment. Will get back to you. need to take care of something.";
  } catch (err) {
    console.error("OpenAI error:", err);
    return "Give me a moment. Will get back to you.";
  }
}

async function deleteSession(userId) {
  const sessionFile = path.resolve(process.cwd(), `telegram-session-${userId}.txt`);
  try {
    await fs.unlink(sessionFile);
    console.log(`Deleted session file for user ${userId}`);
  } catch (err) {
    if (err.code !== "ENOENT") console.error("Error deleting session file:", err);
  }
}

async function markDisconnected(userId) {
  if (clients[userId]?.client) {
    try { await clients[userId].client.disconnect(); } catch {}
  }
  clients[userId].client = null;
  await deleteSession(userId);
  userStatus[userId] = userStatus[userId] || {};
  userStatus[userId].telegram = "DISCONNECTED";
  telegramEvents.emit("status", { userId, status: "DISCONNECTED" });
}

export async function startLogin({ userId, apiId, apiHash, phone }) {
  if (!clients[userId]) {
    clients[userId] = {
      client: null,
      loginPromise: null,
      nextCodeResolver: null,
      nextPasswordResolver: null,
      autoReplyAttached: false,
      nextPasswordRequested: false,
    };
  }

  const sessionFile = path.resolve(process.cwd(), `telegram-session-${userId}.txt`);
  let savedSession = "";

  try { 
    savedSession = await fs.readFile(sessionFile, "utf8"); // <<–– FIXED
  } catch {}

  // Create client
  let client = new TelegramClient(
    new StringSession(savedSession || ""),
    Number(apiId),
    apiHash,
    { connectionRetries: 5 }
  );
  clients[userId].client = client;

  // Try connecting with existing session
  if (savedSession) {
    try {
      await client.connect();
      await attachAutoReply(userId);
      telegramEvents.emit("status", { userId, status: "CONNECTED" });
      userStatus[userId] = userStatus[userId] || {};
      userStatus[userId].telegram = "CONNECTED";
      return { status: "ALREADY_LOGGED_IN" };
    } catch (err) {
      console.log(`Session invalid for user ${userId}, deleting session.`, err.message);
      await markDisconnected(userId);
      clients[userId].client = null;
    }
  }

  // Start fresh login flow
  client = new TelegramClient(new StringSession(""), Number(apiId), apiHash, { connectionRetries: 5 });
  clients[userId].client = client;

  clients[userId].loginPromise = client.start({
    phoneNumber: async () => phone,
    phoneCode: async () => new Promise((resolve) => { clients[userId].nextCodeResolver = resolve; }),
    password: async () => new Promise((resolve) => {
      clients[userId].nextPasswordResolver = resolve;
      clients[userId].nextPasswordRequested = true;
    }),
    onError: async (err) => {
      console.error("Telegram start error:", err);
      if (err.message?.includes("AUTH_KEY_INVALID") || err.message?.includes("SESSION_PASSWORD_NEEDED")) {
        console.log(`Detected invalid session for user ${userId} during start.`);
        await markDisconnected(userId);
      }
    },
  }).then(async () => {
    const sessionStr = client.session.save();
    await fs.writeFile(sessionFile, sessionStr, "utf8"); // <<–– FIXED
    await attachAutoReply(userId);
    telegramEvents.emit("status", { userId, status: "CONNECTED" });
    return sessionStr;
  });

  return { status: "CODE_SENT" };
}

// ---------- Submit code ----------
export async function submitCode(userId, code) {
  if (!clients[userId]?.nextCodeResolver) {
    return { status: "ERROR", message: "No pending code request. Start connect first." };
  }

  try { 
    clients[userId].nextCodeResolver(code); 
    clients[userId].nextCodeResolver = null; 
  } catch (err) {
    return { status: "ERROR", message: "Failed to submit code" };
  }

  await delay(500);
  if (clients[userId].nextPasswordRequested) return { status: "NEED_PASSWORD" };

  try {
    await clients[userId].loginPromise;
    telegramEvents.emit("status", { userId, status: "CONNECTED" });
    return { status: "LOGGED_IN" };
  } catch (err) {
    if (err.message?.includes("AUTH_KEY_INVALID")) {
      await markDisconnected(userId);
      return { status: "CODE_SENT", message: "Previous session invalid, start fresh." };
    }
    return { status: "ERROR", message: err.message || String(err) };
  }
}

// ---------- Submit 2FA password ----------
export async function submitPassword(userId, password) {
  if (!clients[userId]?.nextPasswordResolver) {
    return { status: "ERROR", message: "No password requested" };
  }

  try {
    clients[userId].nextPasswordResolver(password);
    clients[userId].nextPasswordResolver = null;
    clients[userId].nextPasswordRequested = false;
  } catch (err) {
    return { status: "ERROR", message: "Failed to submit password" };
  }

  try {
    await clients[userId].loginPromise;
    telegramEvents.emit("status", { userId, status: "CONNECTED" });
    return { status: "LOGGED_IN" };
  } catch (err) {
    if (err.message?.includes("AUTH_KEY_INVALID")) {
      await markDisconnected(userId);
      return { status: "CODE_SENT", message: "Previous session invalid, start fresh." };
    }
    return { status: "ERROR", message: err.message || String(err) };
  }
}

async function attachAutoReply(userId) {
  const userState = clients[userId];
  if (!userState?.client) throw new Error("Client not initialized");
  if (userState.autoReplyAttached) return;
  userState.autoReplyAttached = true;

  let busy = false;

  userState.client.addEventHandler(
    async (event) => {
      const msg = event.message;
      if (!msg || msg.out || !msg.text) return;
      if (busy) return;
      busy = true;

      try {
        const aiReply = await askOpenAI(msg.text);
        await userState.client.sendMessage(msg.chatId, { message: aiReply, replyTo: msg.id });
      } catch (err) {
        console.error("Auto-reply error:", err);
        if (err.message?.includes("AUTH_KEY_INVALID") || err.message?.includes("SESSION_PASSWORD_NEEDED")) {
          console.log(`Detected invalid session during auto-reply for user ${userId}`);
          await markDisconnected(userId);
        } else {
          try { 
            await userState.client.sendMessage(msg.chatId, { message: "Give a moment. Will get back to you.", replyTo: msg.id }); 
          } catch {}
        }
      }

      await delay(1000);
      busy = false;
    },
    new NewMessage({})
  );

  console.log(`Auto-reply attached for user ${userId}`);
  telegramEvents.emit("status", { userId, status: "CONNECTED" });
}

// ---------- Get client ----------
export function getClient(userId) {
  return clients[userId]?.client;
}
