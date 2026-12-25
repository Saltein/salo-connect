import { get } from "node:https";
import type { ZapretMode, ZapretCheck } from "../src/shared/api/contracts";

type Target = {
  name: string;
  url: string;
  response: "empty" | "gateway" | "png";
};
const youtube: Target[] = [
  {
    name: "YouTube",
    url: "https://www.youtube.com/generate_204",
    response: "empty",
  },
  {
    name: "YouTube · видеосеть",
    url: "https://redirector.googlevideo.com/generate_204",
    response: "empty",
  },
];
const discord: Target[] = [
  {
    name: "Discord · API",
    url: "https://discord.com/api/v10/gateway",
    response: "gateway",
  },
  {
    name: "Discord · CDN",
    url: "https://cdn.discordapp.com/embed/avatars/0.png",
    response: "png",
  },
];
function request(url: string, signal: AbortSignal) {
  return new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
    const req = get(
      url,
      {
        agent: false,
        signal,
        headers: { "User-Agent": "salo.connect connectivity check" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 64 * 1024) req.destroy(Error("size"));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
  });
}
export async function testZapretEndpoints(
  mode: Exclude<ZapretMode, "off">,
  cancel: AbortSignal,
  read = request,
): Promise<ZapretCheck["results"]> {
  const targets =
    mode === "both"
      ? [...youtube, ...discord]
      : mode === "discord"
        ? discord
        : youtube;
  return Promise.all(
    targets.map(async ({ name, url, response }) => {
      const start = performance.now(),
        timeout = AbortSignal.timeout(8000);
      let ok = false,
        detail: string;
      try {
        const { status, body } = await read(
          url,
          AbortSignal.any([cancel, timeout]),
        );
        detail = "HTTP " + status;
        if (response === "empty") ok = status === 204;
        else if (status === 200) {
          if (response === "png")
            ok = body
              .subarray(0, 8)
              .equals(Buffer.from("89504e470d0a1a0a", "hex"));
          else {
            try {
              ok =
                JSON.parse(body.toString()).url === "wss://gateway.discord.gg";
            } catch {
              /* Unexpected response */
            }
          }
          if (!ok) detail += " · неожиданный ответ";
        }
      } catch (error) {
        cancel.throwIfAborted();
        const code =
          error instanceof Error && "code" in error ? String(error.code) : "";
        const reasons: Record<string, string> = {
          ENOTFOUND: "Ошибка DNS",
          EAI_AGAIN: "DNS временно недоступен",
          ECONNRESET: "Соединение сброшено",
          ECONNREFUSED: "Соединение отклонено",
          ENETUNREACH: "Сеть недоступна",
          ETIMEDOUT: "Тайм-аут",
        };
        detail = timeout.aborted
          ? "Тайм-аут"
          : (reasons[code] ?? "Ошибка сети или TLS");
      }
      return { name, ok, detail, ms: Math.round(performance.now() - start) };
    }),
  );
}
