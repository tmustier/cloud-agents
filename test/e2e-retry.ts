export function retryPlatformError(
  method: string,
  path: string,
  isStart: boolean,
  status: number,
  error: unknown,
): boolean {
  const isStop = method === "POST" && (path.endsWith("/stop-sandbox") || path.endsWith("/stop"));
  const isJobSetup = method === "PUT" && /^\/jobs\/[^/]+$/.test(path);
  return (
    status >= 500 &&
    (isJobSetup || isStart || isStop || method === "GET") &&
    (String(error).startsWith("internal error; reference =") ||
      error === "Durable Object reset because its code was updated.")
  );
}
