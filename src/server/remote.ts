import express, { Express, Request, Response, NextFunction } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";

import {
  FortnoxProxyOAuthProvider,
  getUserIdFromAuth,
  initializeTokenProvider,
} from "../auth/index.js";
import { runWithContext } from "../auth/context.js";
import { registerCustomerTools } from "../tools/customers.js";
import { registerInvoiceTools } from "../tools/invoices.js";
import { registerSupplierTools } from "../tools/suppliers.js";
import { registerSupplierInvoiceTools } from "../tools/supplierInvoices.js";
import { registerAccountTools } from "../tools/accounts.js";
import { registerVoucherTools } from "../tools/vouchers.js";
import { registerCompanyTools } from "../tools/company.js";
import { registerAnalyticsTools } from "../tools/analytics.js";
import { registerOrderTools } from "../tools/orders.js";
import { registerBIAnalyticsTools } from "../tools/biAnalytics.js";
import { registerReceiptTools } from "../tools/receipts.js";
import { ITokenStorage } from "../auth/storage/types.js";

export interface RemoteServerOptions {
  serverUrl: string;
  jwtSecret: string;
  tokenStorage: ITokenStorage;
  port?: number;
}

export function createRemoteServer(options: RemoteServerOptions): Express {
  const { serverUrl, jwtSecret, tokenStorage } = options;

  const oauthProvider = new FortnoxProxyOAuthProvider(
    jwtSecret,
    serverUrl,
    tokenStorage
  );

  initializeTokenProvider(oauthProvider.getTokenProvider());

  const app = express();
  app.use(express.json());

  // Trust proxy headers (for Vercel, etc.)
  app.set("trust proxy", 1);

  // Health check endpoint (no auth required)
  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      server: "fortnox-mcp-server",
      mode: "remote",
    });
  });

  app.use(
    mcpAuthRouter({
      provider: oauthProvider,
      issuerUrl: new URL(serverUrl),
      scopesSupported: ["fortnox:read", "fortnox:write"],
      resourceName: "Fortnox MCP Server",
    })
  );

  // Fortnox OAuth callback handler
  app.get("/oauth/fortnox/callback", async (req, res) => {
    try {
      const { code, state, error, error_description } = req.query;

      if (error) {
        console.error(`[OAuth] Fortnox error: ${error} - ${error_description}`);
        res.status(400).type("text").send(`OAuth error: ${error_description || error}`);
        return;
      }

      if (!code || !state) {
        res.status(400).type("text").send("Missing code or state parameter");
        return;
      }

      const result = await oauthProvider.handleFortnoxCallback(
        code as string,
        state as string
      );

      // Redirect back to Claude with our authorization code
      const redirectUrl = new URL(result.redirectUri);
      redirectUrl.searchParams.set("code", result.code);
      if (result.state) {
        redirectUrl.searchParams.set("state", result.state);
      }

      res.redirect(redirectUrl.toString());
    } catch (error) {
      console.error("[OAuth] Callback error:", error);
      res.status(500).type("text").send("OAuth callback failed");
    }
  });

  const mcpServer = new McpServer({
    name: "fortnox-mcp-server",
    version: "1.0.0",
  });

  registerCustomerTools(mcpServer);
  registerInvoiceTools(mcpServer);
  registerSupplierTools(mcpServer);
  registerSupplierInvoiceTools(mcpServer);
  registerAccountTools(mcpServer);
  registerVoucherTools(mcpServer);
  registerCompanyTools(mcpServer);
  registerAnalyticsTools(mcpServer);
  registerOrderTools(mcpServer);
  registerBIAnalyticsTools(mcpServer);
  registerReceiptTools(mcpServer);

  // Protected MCP endpoint
  app.post(
    "/mcp",
    requireBearerAuth({
      verifier: oauthProvider,
      resourceMetadataUrl: `${serverUrl}/.well-known/oauth-protected-resource`,
    }),
    async (req: Request, res: Response) => {
      try {
        const userId = req.auth ? getUserIdFromAuth(req.auth) : undefined;

        if (!userId) {
          res.status(401).json({ error: "No user context" });
          return;
        }

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });

        res.on("close", () => transport.close());

        await runWithContext({ userId }, async () => {
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, req.body);
        });
      } catch (error) {
        console.error("[MCP] Request error:", error);
        res.status(500).json({ error: "Internal server error" });
      }
    }
  );

  // Stateless server: there is no server-to-client SSE stream (GET) and no
  // session to end (DELETE). The Streamable HTTP spec says answer 405 here;
  // without a route the request never got a response and hung until the
  // 300 s function timeout.
  app.all("/mcp", (_req: Request, res: Response) => {
    res.set("Allow", "POST").status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  });

  // Error handler
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[Server] Error:", err);
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}

export async function runRemoteServer(options: RemoteServerOptions): Promise<void> {
  const app = createRemoteServer(options);
  const port = options.port || parseInt(process.env.PORT || "3000", 10);

  app.listen(port, () => {
    console.error(`[FortnoxMCP] Remote server: http://localhost:${port}`);
  });
}
