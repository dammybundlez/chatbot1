import mongoose from "mongoose";

const AuditLogSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
  adminEmail: String,
  action: { type: String, required: true },
  targetUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  targetEmail: String,
  details: String,
  ip: String,
  createdAt: { type: Date, default: Date.now }
});

export default mongoose.model("AuditLog", AuditLogSchema);
