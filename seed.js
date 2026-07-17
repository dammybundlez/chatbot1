import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import "dotenv/config";
import Admin from "./models/Admin.js";

async function seed() {
  await mongoose.connect(process.env.MONGO_URI);
  console.log("Connected to MongoDB");

  const existing = await Admin.findOne({ email: "admin@echo.com" });
  if (existing) {
    console.log("Admin already exists:", existing.email);
    await mongoose.disconnect();
    return;
  }

  const password = await bcrypt.hash("admin123", 10);
  await new Admin({ name: "Admin", email: "admin@echo.com", password }).save();
  console.log("Admin created — email: admin@echo.com / password: admin123");
  await mongoose.disconnect();
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
