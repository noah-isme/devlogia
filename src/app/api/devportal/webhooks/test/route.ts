import { createHmac, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";

import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth";
import type { Role } from "@/lib/rbac";
import { ReplayStoreUnavailableError, registerNonce } from "@/lib/security/replay-store";
import { OutboundAddressBlockedError, sendGuardedRequest, validateOutboundUrl } from "@/lib/security/outbound-url";

const requestSchema = z.object({
  url: z.string().url(),
  event: z.string().min(1),
  payload: z.unknown().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  nonce: z.string().min(1).max(128).optional(),
});

const ALLOWED_ROLES = new Set<Role>(["superadmin", "admin", "tenantAdmin"]);

function getSigningKey() {
  const key = process.env.WEBHOOK_SIGNING_KEY;
  if (!key) {
    throw new Error("WEBHOOK_SIGNING_KEY is not configured");
  }
  return key;
}

function generateNonce() {
  return randomBytes(12).toString("hex");
}

function targetNotAllowed() {
  return NextResponse.json({ error: "Target host not allowed" }, { status: 400 });
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const role = session.user.role ?? "viewer";
  if (!ALLOWED_ROLES.has(role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid webhook request" }, { status: 400 });
  }

  const target = await validateOutboundUrl(parsed.data.url);
  if (!target.ok) {
    if (target.reason === "protocol_not_allowed" || target.reason === "invalid_url") {
      return NextResponse.json({ error: "Target URL not allowed" }, { status: 400 });
    }
    return targetNotAllowed();
  }

  const ttlSeconds = Number(process.env.WEBHOOK_REPLAY_TTL_SEC ?? "300");
  const ttlMs = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds * 1000 : 300_000;
  const nonce = parsed.data.nonce ?? generateNonce();

  let registered: boolean;
  try {
    registered = await registerNonce(nonce, ttlMs);
  } catch (error) {
    if (error instanceof ReplayStoreUnavailableError) {
      return NextResponse.json({ error: "Replay protection unavailable" }, { status: 503 });
    }
    throw error;
  }
  if (!registered) {
    return NextResponse.json({ error: "Replay detected" }, { status: 409 });
  }

  const timestamp = Math.floor(Date.now() / 1000).toString();
  let signingKey: string;
  try {
    signingKey = getSigningKey();
  } catch (error) {
    console.error("Webhook signing key missing", error);
    return NextResponse.json({ error: "Webhook signing key missing" }, { status: 500 });
  }

  const envelope = {
    event: parsed.data.event,
    payload: parsed.data.payload ?? {},
    timestamp,
    nonce,
  };
  const serialized = JSON.stringify(envelope);
  const signature = createHmac("sha256", signingKey).update(serialized).digest("hex");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  const started = performance.now();

  try {
    // http/https.request with a guarded `lookup` hook: the connect address is
    // re-classified (DNS rebinding) and redirects are never followed.
    const response = await sendGuardedRequest(target.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-devlogia-signature": signature,
        "x-devlogia-timestamp": timestamp,
        "x-devlogia-nonce": nonce,
        ...parsed.data.headers,
      },
      body: serialized,
      signal: controller.signal,
    });

    clearTimeout(timeout);

    const latencyMs = performance.now() - started;
    const text = response.body;
    const excerpt = text.length > 2000 ? `${text.slice(0, 2000)}…` : text;

    return NextResponse.json({
      result: {
        status: response.status,
        latencyMs,
        body: excerpt,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    clearTimeout(timeout);
    if (error instanceof OutboundAddressBlockedError) {
      return targetNotAllowed();
    }
    console.error("Failed to dispatch webhook", error);
    return NextResponse.json({ error: "Failed to dispatch webhook" }, { status: 422 });
  }
}
