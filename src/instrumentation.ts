export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // next build evaluates server code in worker processes; syncing there would
  // commit and push the data repository as a side effect of building.
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NEXT_PUBLIC_DEMO === "true") return;

  const { startScheduler } = await import("./lib/scheduler");
  startScheduler();
}
