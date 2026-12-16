import type { CoreSession } from "./core-adapter.cjs";
import { selectedOutbound } from "./config.cjs";
import { api } from "./net.cjs";

type SelectorState = { now: string; all: string[] };
const endpoint = "/proxies/" + selectedOutbound;
const node = "node-";

export function clashSelector(
  controller: string,
  secret: string,
  probeUrl = "https://www.gstatic.com/generate_204",
) {
  function request(
    path: string,
    signal: AbortSignal,
    mutation?: Parameters<typeof api>[5],
    timeout?: number,
  ) {
    return api(controller, secret, path, timeout, signal, mutation);
  }

  async function read(signal: AbortSignal): Promise<SelectorState> {
    const data = await request(endpoint, signal);
    if (
      !data ||
      typeof data !== "object" ||
      !("now" in data) ||
      typeof data.now !== "string" ||
      !("all" in data) ||
      !Array.isArray(data.all) ||
      !data.all.every(
        (tag) => typeof tag === "string" && tag.startsWith(node),
      ) ||
      !data.all.includes(data.now)
    )
      throw Error("Ядро не подтвердило состояние Selector");
    return { now: data.now, all: data.all };
  }

  return async (
    expectedIds: string[],
    selectedId: string,
    signal: AbortSignal,
  ) => {
    const { now, all } = await read(signal);
    if (
      now !== node + selectedId ||
      all.length !== expectedIds.length ||
      !expectedIds.every((id) => all.includes(node + id))
    )
      throw Error("Состав Selector отличается от проверенной конфигурации");
    const selector: NonNullable<CoreSession["selector"]> = {
      ids: expectedIds,
      async current(signal) {
        return (await read(signal)).now.slice(node.length);
      },
      async select(id, signal) {
        if (!expectedIds.includes(id))
          throw Error("Сервер отсутствует в Selector");
        if (
          (await request(endpoint, signal, {
            method: "PUT",
            body: { name: node + id },
          })) !== null
        )
          throw Error("Ядро не подтвердило команду Selector");
      },
      async verify(id, signal) {
        const path =
          id === null ? endpoint : "/proxies/" + encodeURIComponent(node + id);
        const data = await request(
          path + "/delay?timeout=8000&url=" + encodeURIComponent(probeUrl),
          signal,
          undefined,
          9000,
        );
        if (
          !data ||
          typeof data !== "object" ||
          !("delay" in data) ||
          typeof data.delay !== "number" ||
          !Number.isFinite(data.delay) ||
          data.delay <= 0
        )
          throw Error("Нет HTTPS-ответа через выбранный сервер");
      },
      async connections(signal, exceptServerId) {
        const data = await request("/connections", signal);
        if (
          !data ||
          typeof data !== "object" ||
          !("connections" in data) ||
          !Array.isArray(data.connections)
        )
          throw Error("Ядро не вернуло список соединений");
        const ids = new Set<string>();
        for (const entry of data.connections) {
          if (
            !entry ||
            typeof entry !== "object" ||
            !Array.isArray(entry.chains) ||
            !entry.chains.every((tag: unknown) => typeof tag === "string") ||
            typeof entry.id !== "string" ||
            !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(entry.id)
          )
            throw Error("Некорректный список соединений ядра");
          if (
            entry.chains.includes(selectedOutbound) &&
            (exceptServerId === undefined ||
              !entry.chains.includes(node + exceptServerId))
          )
            ids.add(entry.id);
        }
        return ids;
      },
      async closeConnections(ids, signal) {
        const list = [...ids];
        for (let i = 0; i < list.length; i += 16) {
          // Wait for every issued mutation before propagating a failure.
          const results = await Promise.allSettled(
            list.slice(i, i + 16).map(async (id) => {
              if (
                (await request("/connections/" + id, signal, {
                  method: "DELETE",
                })) !== null
              )
                throw Error("Ядро не подтвердило закрытие соединения");
            }),
          );
          if (results.some((result) => result.status === "rejected"))
            throw Error("Ядро не подтвердило закрытие всех соединений");
        }
      },
    };
    return selector;
  };
}
