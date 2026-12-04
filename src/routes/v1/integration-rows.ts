import { Router } from "express";
import { listIntegrationRows } from "../../controllers/integration-rows.controller";
import { validate } from "../../middleware/validate.middleware";
import { ListIntegrationRowsQuerySchema } from "../../schemas/integration.schema";

const router = Router();

router.get("/", validate(ListIntegrationRowsQuerySchema, "query"), listIntegrationRows);

export default router;