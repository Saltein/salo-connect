import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { useDispatch, useSelector } from "react-redux";
import type { Notice, Ping, Preferences } from "@/shared/api/contracts";
interface Session {
  demoIds: string[];
  pending: string[];
  notice: Notice | null;
  logs: string[];
  pings: Record<string, Ping>;
}
const initialState: Session = {
  demoIds: [],
  pending: [],
  notice: null,
  logs: [],
  pings: {},
};
export const session = createSlice({
  name: "session",
  initialState,
  reducers: {
    addDemo(state, action: PayloadAction<string>) {
      state.demoIds.push(action.payload);
    },
    clearDemos(state) {
      state.demoIds = [];
    },
    removeDemo(state, action: PayloadAction<string>) {
      state.demoIds = state.demoIds.filter((id) => id !== action.payload);
    },
    started(state, action: PayloadAction<string>) {
      state.pending.push(action.payload);
    },
    finished(state, action: PayloadAction<string>) {
      const index = state.pending.indexOf(action.payload);
      if (index >= 0) state.pending.splice(index, 1);
    },
    notice(state, action: PayloadAction<Notice | null>) {
      state.notice = action.payload;
    },
    log(state, action: PayloadAction<string>) {
      state.logs.push(action.payload);
      if (state.logs.length > 250) state.logs.shift();
    },
    clearLogs(state) {
      state.logs = [];
    },
    ping(state, action: PayloadAction<Ping>) {
      state.pings[action.payload.id] = action.payload;
    },
    clearPings(state, action: PayloadAction<string | undefined>) {
      if (action.payload) delete state.pings[action.payload];
      else state.pings = {};
    },
  },
});
export const useSession = <T>(select: (state: Session) => T) =>
  useSelector((state: { session: Session }) => select(state.session));
export const useBusy = () =>
  useSession(({ pending }) =>
    pending.includes("ping") ? "ping" : (pending.at(-1) ?? ""),
  );
export function useCommands() {
  const dispatch = useDispatch();
  async function act<T>(
    key: string,
    fn: () => Promise<T>,
    message?: string | ((result: T) => string),
  ) {
    dispatch(session.actions.started(key));
    dispatch(session.actions.notice(null));
    try {
      const result = await fn();
      if (message)
        dispatch(
          session.actions.notice({
            type: "ok",
            text: typeof message === "function" ? message(result) : message,
          }),
        );
      return result;
    } catch (error) {
      const message = (
        error instanceof Error ? error.message : String(error)
      ).replace(/^Error invoking remote method '[^']+': Error: /, "");
      const codes: readonly NonNullable<Notice["code"]>[] = [
        "busy",
        "cancelled",
        "incompatible",
        "config",
        "startup",
        "crash",
        "storage",
        "rollback",
      ];
      const code = codes.find((value) =>
        message.startsWith("[" + value + "] "),
      );
      dispatch(
        session.actions.notice({
          type: "error",
          code,
          text: code ? message.slice(code.length + 3) : message,
        }),
      );
      return null;
    } finally {
      dispatch(session.actions.finished(key));
    }
  }
  return {
    act,
    patch: (patch: Partial<Preferences>) =>
      act("settings", () => window.vpn.settings(patch)),
  };
}
