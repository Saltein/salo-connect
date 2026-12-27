import http from "node:http";
import tls from "node:tls";
import { once } from "node:events";
import type { Ping } from "../src/shared/api/contracts";
export const probeHost = "www.gstatic.com";
export interface XrayProbe {
  qualityPort?: number;
  ids?: string[];
  port: number;
  secret: string;
}
// Both authenticated listeners probe the same fixed HTTPS target. The
// per-node account bypasses the selected route for the pre-switch check.
export async function probeXray(
  probe: XrayProbe,
  id: string,
  cancel: AbortSignal,
  candidate?: { port: number; user: string },
): Promise<Ping> {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(8000)]);
  const start = performance.now();
  const request = http.request({
    host: "127.0.0.1",
    port: candidate?.port ?? probe.port,
    method: "CONNECT",
    path: probeHost + ":443",
    signal,
    headers: {
      "Proxy-Authorization":
        "Basic " +
        Buffer.from((candidate?.user ?? "probe") + ":" + probe.secret).toString(
          "base64",
        ),
    },
  });
  try {
    const connected = once(request, "connect", { signal });
    request.end();
    const [response, socket] = await connected;
    try {
      if (response.statusCode !== 200) throw Error();
      const stream = tls.connect({
        socket,
        servername: probeHost,
        rejectUnauthorized: true,
      });
      const abort = () => stream.destroy();
      signal.addEventListener("abort", abort, { once: true });
      try {
        await once(stream, "secureConnect", { signal });
        stream.write(
          "GET /generate_204 HTTP/1.1\r\nHost: " +
            probeHost +
            "\r\nConnection: close\r\n\r\n",
        );
        let line = "";
        for await (const chunk of stream) {
          line += chunk.toString("latin1");
          if (line.includes("\r\n") || line.length > 8192) break;
        }
        if (!/^HTTP\/1\.[01] 204\b/.test(line)) throw Error();
        return { id, ms: Math.round(performance.now() - start), error: null };
      } finally {
        signal.removeEventListener("abort", abort);
        stream.destroy();
      }
    } finally {
      socket.destroy();
    }
  } catch {
    return {
      id,
      ms: null,
      error: "Нет подтверждённого HTTPS-ответа через Xray",
    };
  } finally {
    request.destroy();
  }
}
