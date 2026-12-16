import { configureStore } from "@reduxjs/toolkit";
import { clientApi, session } from "@/entities/client";
export const store = configureStore({
  devTools: false,
  reducer: {
    session: session.reducer,
    [clientApi.reducerPath]: clientApi.reducer,
  },
  middleware: (getDefault) => getDefault().concat(clientApi.middleware),
});
