import type { NetworkErrorCode } from "../src/shared/api/contracts";
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export class NetworkError extends Error {
  constructor(
    readonly code: NetworkErrorCode,
    message: string,
  ) {
    super(message);
  }
}
