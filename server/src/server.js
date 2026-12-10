import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import app from "./app.js";
import { connectDB } from "./config/db.js";

const port = Number(process.env.PORT) || 3001;
const distDir = path.resolve(process.cwd(), "client/dist");

const rootApp = express();

if (process.env.SERVE_CLIENT_DIST === "true" && fs.existsSync(distDir)) {
  rootApp.use(express.static(distDir));
  rootApp.get(/^\/(?!api(?:\/|$)).*/, (req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

rootApp.use(app);

await connectDB();
rootApp.listen(port, () => {
  console.log(`API running on http://localhost:${port}`);
});
