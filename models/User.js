import mongoose from "mongoose";

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  registerIP: String,
  blockedIPs: { type: [String], default: [] },
  lastLoginIP: String,
  twoFactorSecret: String,
  twoFactorEnabled: { type: Boolean, default: false },
  language: { type: String, default: "en" },
  settings: {
    personality: { type: String, default: "" },
    autoReply: { type: Boolean, default: true },
    delay: { type: Number, default: 1 },
    waEnabled: { type: Boolean, default: true },
    tgEnabled: { type: Boolean, default: true },
    model: { type: String, default: "llama-3.3-70b-versatile" },
    cooldown: { type: Number, default: 1 },
  },
  createdAt: { type: Date, default: Date.now }
});

export default mongoose.model("User", UserSchema);
