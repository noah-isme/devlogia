// @vitest-environment node
import type { LookupAddress } from "node:dns";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, test } from "vitest";

import {
  OutboundAddressBlockedError,
  createGuardedLookup,
  isBlockedAddress,
  sendGuardedRequest,
  validateOutboundUrl,
} from "@/lib/security/outbound-url";

const resolveTo =
  (...addresses: string[]) =>
  async (): Promise<LookupAddress[]> =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

describe("isBlockedAddress", () => {
  test.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "0.1.2.3",
    "192.0.0.8",
    "198.18.0.1",
    "198.19.255.255",
    "224.0.0.1",
    "239.255.255.250",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "64:ff9b::7f00:1",
    "::ffff:127.0.0.1",
    "::ffff:a9fe:a9fe",
    "::ffff:10.0.0.1",
    "[::1]",
    "not-an-ip",
  ])("blocks %s", (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  test.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (address) => {
      expect(isBlockedAddress(address)).toBe(false);
    },
  );
});

describe("validateOutboundUrl", () => {
  test.each([
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://2130706433/",
    "http://0x7f.1/",
    "http://0/",
  ])("rejects IP literal %s", async (url) => {
    await expect(validateOutboundUrl(url, resolveTo("93.184.216.34"))).resolves.toEqual({
      ok: false,
      reason: "host_not_allowed",
    });
  });

  test("rejects non-http(s) schemes", async () => {
    await expect(validateOutboundUrl("file:///etc/passwd")).resolves.toEqual({ ok: false, reason: "protocol_not_allowed" });
    await expect(validateOutboundUrl("gopher://example.com/")).resolves.toEqual({
      ok: false,
      reason: "protocol_not_allowed",
    });
  });

  test("rejects invalid URLs", async () => {
    await expect(validateOutboundUrl("not a url")).resolves.toEqual({ ok: false, reason: "invalid_url" });
  });

  test("rejects hostnames that resolve to any blocked address", async () => {
    await expect(validateOutboundUrl("https://example.test/", resolveTo("93.184.216.34", "10.0.0.5"))).resolves.toEqual({
      ok: false,
      reason: "host_not_allowed",
    });
  });

  test("rejects hostnames that fail to resolve", async () => {
    const failing = async (): Promise<LookupAddress[]> => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    };
    await expect(validateOutboundUrl("https://nope.invalid/", failing)).resolves.toEqual({
      ok: false,
      reason: "host_unresolvable",
    });
    await expect(validateOutboundUrl("https://empty.test/", resolveTo())).resolves.toEqual({
      ok: false,
      reason: "host_unresolvable",
    });
  });

  test("accepts public hosts", async () => {
    const result = await validateOutboundUrl("https://example.test/hook", resolveTo("93.184.216.34"));
    expect(result.ok).toBe(true);
    const literal = await validateOutboundUrl("http://93.184.216.34/hook");
    expect(result.ok && literal.ok).toBe(true);
  });
});

describe("createGuardedLookup", () => {
  function fakeLookup(addresses: LookupAddress[]) {
    return (
      _hostname: string,
      _options: unknown,
      callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
    ) => callback(null, addresses);
  }

  function run(lookup: ReturnType<typeof createGuardedLookup>, all: boolean) {
    return new Promise<{ error: Error | null; address: unknown; family?: number }>((resolve) => {
      lookup("example.test", { all }, (error, address, family) => resolve({ error, address, family }));
    });
  }

  test("blocks a rebinding answer at connect time", async () => {
    const lookup = createGuardedLookup(fakeLookup([{ address: "127.0.0.1", family: 4 }]));
    const single = await run(lookup, false);
    expect(single.error).toBeInstanceOf(OutboundAddressBlockedError);
    const all = await run(lookup, true);
    expect(all.error).toBeInstanceOf(OutboundAddressBlockedError);
  });

  test("passes public answers through in both callback forms", async () => {
    const lookup = createGuardedLookup(fakeLookup([{ address: "93.184.216.34", family: 4 }]));
    await expect(run(lookup, false)).resolves.toEqual({ error: null, address: "93.184.216.34", family: 4 });
    const all = await run(lookup, true);
    expect(all.error).toBeNull();
    expect(all.address).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  test("fails when nothing resolves", async () => {
    const lookup = createGuardedLookup(fakeLookup([]));
    const result = await run(lookup, false);
    expect((result.error as NodeJS.ErrnoException | null)?.code).toBe("ENOTFOUND");
  });
});

describe("sendGuardedRequest", () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise((resolve) => server?.close(resolve));
      server = null;
    }
  });

  test("rejects blocked IP literals without connecting", async () => {
    await expect(sendGuardedRequest(new URL("http://127.0.0.1:1/"))).rejects.toBeInstanceOf(OutboundAddressBlockedError);
    await expect(sendGuardedRequest(new URL("http://[::ffff:127.0.0.1]:1/"))).rejects.toBeInstanceOf(
      OutboundAddressBlockedError,
    );
  });

  test("classifies the actual connect address (DNS rebinding) and never connects", async () => {
    let hits = 0;
    server = http.createServer((_req, res) => {
      hits += 1;
      res.end("ok");
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    // The pre-flight check saw a public address; at connect time DNS answers loopback.
    const rebinding = createGuardedLookup((_hostname, _options, callback) =>
      callback(null, [{ address: "127.0.0.1", family: 4 }]),
    );
    await expect(
      sendGuardedRequest(new URL(`http://rebind.test:${port}/`), { method: "POST", body: "{}", lookup: rebinding }),
    ).rejects.toBeInstanceOf(OutboundAddressBlockedError);
    expect(hits).toBe(0);
  });

  test("does not follow redirects", async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(302, { location: "http://169.254.169.254/" });
      res.end("moved");
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    // Test-only lookup that permits the local server so the response path can be exercised.
    const permissive: ReturnType<typeof createGuardedLookup> = (_hostname, options, callback) => {
      if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
      else callback(null, "127.0.0.1", 4);
    };
    const response = await sendGuardedRequest(new URL(`http://redirect.test:${port}/`), { lookup: permissive });
    expect(response).toEqual({ status: 302, body: "moved" });
  });
});
