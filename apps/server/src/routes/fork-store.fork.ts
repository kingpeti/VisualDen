import { Hono } from "hono";
import { FORK_STORE } from "../fork-store";
import type { AppServices } from "../services/container";

/** Whether VisualDen's own data can be used, and if not, why (#6). */
export const forkStoreRoutes = (services: AppServices) =>
  new Hono().get("/fork/store", (context) => context.json(services.fork.get(FORK_STORE).status()));
