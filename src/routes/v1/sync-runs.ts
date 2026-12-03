import { Router } from "express";
import { listSyncRuns } from "../../controllers/sync-runs.controller";
import { validate } from "../../middleware/validate.middleware";
import { ListSyncRunsQuerySchema } from "../../schemas/integration.schema";

const router = Router();

router.get("/", validate(ListSyncRunsQuerySchema, "query"), listSyncRuns);

export default router;