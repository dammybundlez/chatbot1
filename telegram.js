import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { NewMessage } from "telegram/events/index.js";
import EventEmitter from "events";

import { askAI } from "./services/ai.js";
import { getConversationContext, saveConversationMessage, saveMessage } from "./services/conversation.js";
import { fireWebhook } from "./services/webhook.js";
import logger from "./utils/logger.js";

export const telegramEvents = new EventEmitter();

const userStatus = {};
export const userSettings = {};

export function setUserSettings(userId, settings) {
  userSettings[userId] = settings;
}

export const clients = {};
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const COMMANDS = {
  help: "Available commands:\n!help — Show this\n!status — Bot status\n!ping — Check alive\n!time — Current time\n!id — Your chat ID",
};

async function handleCommands(text, from, userId, client) {
  const cmd = text.toLowerCase().split(" ")[0];
  if (cmd === "!help") {
    await client.sendMessage(from, { message: COMMANDS.help }); return true;
  }
  if (cmd === "!ping") {
    await client.sendMessage(from, { message: "Pong! I'm here." }); return true;
  }
  if (cmd === "!status") {
    const s = userSettings[userId] || {};
    await client.sendMessage(from, { message: `🤖 Bot Status:\nAuto-reply: ${s.autoReply !== false ? "ON" : "OFF"}\nModel: ${s.model || "llama-3.3-70b-versatile"}\nDelay: ${s.delay || 1}s` });
    return true;
  }
  if (cmd === "!time") {
    await client.sendMessage(from, { message: `🕐 ${new Date().toLocaleString()}` }); return true;
  }
  if (cmd === "!id") {
    await client.sendMessage(from, { message: `Your chat ID: ${from}` }); return true;
  }
  return false;
}

function markDisconnected(userId) {
  telegramEvents.emit("status", { userId, status: "DISCONNECTED" });
  userStatus[userId] = "DISCONNECTED";
}

export async function startLogin({ userId, apiId, apiHash, phone }) {
  try {
    if (!clients[userId]) {
      clients[userId] = { client: null, nextCodeResolver: null, nextPasswordResolver: null, nextPasswordRequested: false, loginPromise: null, autoReplyAttached: false };
    } else {
      if (clients[userId]?.client) {
        try { await clients[userId].client.disconnect(); } catch (e) { logger.error({ err: e }, "TG disconnect error"); }
      }
      clients[userId].client = null;
    }

    const stringSession = new StringSession("");
    const client = new TelegramClient(stringSession, Number(apiId), apiHash, { connectionRetries: 2 });
    clients[userId].client = client;

    userStatus[userId] = "CONNECTING";
    telegramEvents.emit("status", { userId, status: "CONNECTING" });

    await client.connect();

    clients[userId].loginPromise = client.start({
      phoneNumber: phone,
      phoneCode: async () => new Promise((resolve) => { clients[userId].nextCodeResolver = resolve; }),
      password: async () => new Promise((resolve) => {
        clients[userId].nextPasswordResolver = resolve;
        clients[userId].nextPasswordRequested = true;
      }),
      onError: (err) => logger.error({ err, userId }, "TG login error"),
    });

    const result = await Promise.race([
      clients[userId].loginPromise.then(() => ({ status: "LOGGED_IN" })),
      new Promise((resolve) => {
        const check = setInterval(() => {
          if (clients[userId]?.nextCodeResolver) {
            clearInterval(check);
            resolve({ status: "CODE_SENT", message: "Code sent to phone" });
          }
          if (clients[userId]?.nextPasswordRequested) {
            clearInterval(check);
            resolve({ status: "NEED_PASSWORD" });
          }
        }, 200);
        setTimeout(() => { clearInterval(check); resolve({ status: "TIMEOUT" }); }, 60000);
      })
    ]);

    return result;
  } catch (err) {
    logger.error({ err, userId }, "startLogin error");
    const errStr = String(err);
    if (errStr.includes("Previous session invalid")) {
      markDisconnected(userId);
      return { status: "CODE_SENT", message: "Previous session invalid, start fresh." };
    }
    return { status: "ERROR", message: err.message || String(err) };
  }
}

export async function submitCode(userId, code) {
  try {
    if (!clients[userId]?.nextCodeResolver) return { status: "ERROR", message: "No pending login" };
    clients[userId].nextCodeResolver(code);
    clients[userId].nextCodeResolver = null;
    if (clients[userId].nextPasswordRequested) return { status: "NEED_PASSWORD" };
    await clients[userId].loginPromise;
    return { status: "LOGGED_IN" };
  } catch (err) {
    logger.error({ err, userId }, "submitCode error");
    const errStr = String(err);
    if (errStr.includes("Previous session invalid")) {
      markDisconnected(userId);
      return { status: "CODE_SENT", message: "Previous session invalid, start fresh." };
    }
    return { status: "ERROR", message: err.message };
  }
}

export async function submitPassword(userId, password) {
  try {
    if (!clients[userId]?.nextPasswordResolver) return { status: "ERROR", message: "No password prompt" };
    clients[userId].nextPasswordResolver(password);
    clients[userId].nextPasswordResolver = null;
    clients[userId].nextPasswordRequested = false;
    await clients[userId].loginPromise;
    return { status: "LOGGED_IN" };
  } catch (err) {
    logger.error({ err, userId }, "submitPassword error");
    return { status: "ERROR", message: err.message };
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
      const tgSettings = userSettings[userId] || {};
      if (tgSettings.autoReply === false) return;
      busy = true;

      try {
        const humanDelay = 4000 + Math.random() * 6000;
        await delay(humanDelay);

        const cmdHandled = await handleCommands(msg.text, msg.chatId, userId, userState.client);
        if (cmdHandled) { busy = false; return; }

        const context = await getConversationContext(userId, msg.chatId);
        await saveConversationMessage(userId, msg.chatId, "user", msg.text, "telegram");

        const aiReply = await askAI(msg.text, tgSettings, context);

        if (aiReply) {
          const typingMs = Math.min(aiReply.length * 150, 10000);
          await delay(typingMs);
        }
        await userState.client.sendMessage(msg.chatId, { message: aiReply, replyTo: msg.id });

        await saveConversationMessage(userId, msg.chatId, "assistant", aiReply || "", "telegram");
        await saveMessage(userId, "telegram", msg.chatId, msg.text, aiReply);
        fireWebhook(userId, "message", { platform: "telegram", from: msg.chatId, incoming: msg.text, reply: aiReply });

      } catch (err) {
        logger.error({ err, userId }, "Auto-reply error");
        if (err.message?.includes("AUTH_KEY_INVALID") || err.message?.includes("SESSION_PASSWORD_NEEDED")) {
          logger.warn({ userId }, "Invalid Telegram session");
          markDisconnected(userId);
        } else {
          try {
            await userState.client.sendMessage(msg.chatId, { message: "Give a moment. Will get back to you.", replyTo: msg.id });
          } catch (innerErr) {
            logger.error({ err: innerErr }, "Error sending fallback message");
          }
        }
      }

      await delay(1000);
      busy = false;
    },
    new NewMessage({})
  );

  logger.info({ userId }, "Telegram auto-reply attached");
  telegramEvents.emit("status", { userId, status: "CONNECTED" });
}

export function getClient(userId) {
  return clients[userId]?.client;
}

const origSubmitCode = submitCode;
const origSubmitPassword = submitPassword;

const _origStartLogin = startLogin;
startLogin = async (opts) => {
  const result = await _origStartLogin(opts);
  if (result.status === "LOGGED_IN") {
    try { await attachAutoReply(opts.userId); } catch (e) { logger.error({ err: e }, "Attach reply error"); }
  }
  return result;
};

submitCode = async (userId, code) => {
  const result = await origSubmitCode(userId, code);
  if (result.status === "LOGGED_IN") {
    try { await attachAutoReply(userId); } catch (e) { logger.error({ err: e }, "Attach reply error"); }
  }
  return result;
};

submitPassword = async (userId, password) => {
  const result = await origSubmitPassword(userId, password);
  if (result.status === "LOGGED_IN") {
    try { await attachAutoReply(userId); } catch (e) { logger.error({ err: e }, "Attach reply error"); }
  }
  return result;
};
