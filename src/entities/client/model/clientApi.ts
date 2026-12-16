import { createApi, fakeBaseQuery } from "@reduxjs/toolkit/query/react";
import type { Snapshot } from "@/shared/api/contracts";

export const clientApi = createApi({
  reducerPath: "clientApi",
  baseQuery: fakeBaseQuery<string>(),
  endpoints: (build) => ({
    snapshot: build.query<Snapshot, void>({
      async queryFn() {
        try {
          return { data: await window.vpn.get() };
        } catch (error) {
          return { error: String(error) };
        }
      },
      async onCacheEntryAdded(
        _,
        { cacheDataLoaded, cacheEntryRemoved, updateCachedData },
      ) {
        let latest: Snapshot | undefined;
        const unsubscribe = window.vpn.onSnapshot((snapshot) => {
          latest = snapshot;
          updateCachedData(() => snapshot);
        });
        try {
          await cacheDataLoaded;
          if (latest) updateCachedData(() => latest);
          await cacheEntryRemoved;
        } finally {
          unsubscribe();
        }
      },
    }),
  }),
});
