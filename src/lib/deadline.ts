export class RouteDeadlineError extends Error {
  constructor() {
    super("Route deadline exceeded");
    this.name = "RouteDeadlineError";
  }
}

/** Resolve with `work`, or reject when `ms` elapses. The loser keeps running. */
export async function withDeadline<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RouteDeadlineError()), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
