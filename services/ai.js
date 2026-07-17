import fetch from "node-fetch";
import fs from "fs";
import path from "path";

const promptPath = path.resolve("joe_prompt.txt");
const defaultPrompt = fs.existsSync(promptPath) ? fs.readFileSync(promptPath, "utf8") : "You are a friendly person.";

export const MODEL_ALIASES = {
  "llama": "llama-3.3-70b-versatile",
  "mixtral": "mixtral-8x7b-32768",
  "gemma": "gemma2-9b-it",
  "llama-vision": "llama-3.2-90b-vision-preview"
};

function buildSystemPrompt(settings) {
  const personality = settings.personality || defaultPrompt;
  const langMap = { en: "English", es: "Spanish", fr: "French", de: "German", pt: "Portuguese", hi: "Hindi", ar: "Arabic", ja: "Japanese", zh: "Chinese" };
  const langName = langMap[settings.language] || "English";
  return `${personality}\n\nIMPORTANT: Respond in ${langName}. Keep replies very short and concise — 1-2 sentences max. Be natural and human-like. Express emotion, mood, and feeling naturally. Use contractions, casual language, sound like a friend. Never be overly formal.`;
}

function resolveModel(model) {
  return MODEL_ALIASES[model] || model || "llama-3.3-70b-versatile";
}

export async function askAI(message, settings = {}, context = []) {
  const systemPrompt = buildSystemPrompt(settings);
  const model = resolveModel(settings.model);

  const messages = [
    { role: "system", content: systemPrompt },
    ...context,
    { role: "user", content: message }
  ];

  const payload = {
    model,
    messages,
    temperature: 0.9,
    max_tokens: 60
  };

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      console.error("Groq API error:", res.status, JSON.stringify(data));
      return "Hmm… I'm thinking.";
    }
    const output = data.choices?.[0]?.message?.content;
    return output ? output.trim() : "Hmm… I'm thinking.";
  } catch (err) {
    console.error("askAI() Error:", err.message);
    return "Oops, something went wrong.";
  }
}
