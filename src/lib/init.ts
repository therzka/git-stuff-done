let initialized = false;

// next build evaluates server modules in worker processes; syncing there would
// commit and push the data repository as a side effect of building.
const isProductionBuild = process.env.NEXT_PHASE === "phase-production-build";

if (typeof window === "undefined" && !initialized && !isProductionBuild && process.env.NEXT_PUBLIC_DEMO !== "true") {
  initialized = true;
  import("./scheduler").then(({ startScheduler }) => startScheduler());
}
