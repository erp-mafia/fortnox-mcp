// Vercel serverless handler

import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createRemoteServer } from "../src/server/remote.js";
import { getStorageFromEnv } from "../src/auth/storage/index.js";

function validateEnv(): void {
  const required = ["SERVER_URL", "JWT_SECRET"];
  const missing = required.filter((key) => !process.env[key]);

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
}

// Create the Express app once (reused across invocations)
let app: ReturnType<typeof createRemoteServer> | null = null;

function getApp() {
  if (!app) {
    validateEnv();
    const tokenStorage = getStorageFromEnv();
    app = createRemoteServer({
      serverUrl: process.env.SERVER_URL!,
      jwtSecret: process.env.JWT_SECRET!,
      tokenStorage,
    });
  }
  return app;
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    res.status(200).end();
    return;
  }

  const expressApp = getApp();

  // Convert Vercel request to Express-compatible format and handle
  return new Promise<void>((resolve) => {
    expressApp(req as any, res as any, () => {
      // No route handled the request: answer it, or the invocation
      // runs until the 300 s function timeout.
      if (!res.headersSent) {
        res.status(404).json({ error: "not_found" });
      }
      resolve();
    });
  });
}
