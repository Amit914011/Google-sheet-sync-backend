import { Router } from "express";
import { listAuditEvents } from "../../controllers/audit-events.controller";
import { validate } from "../../middleware/validate.middleware";
import { ListAuditEventsQuerySchema } from "../../schemas/integration.schema";

const router = Router();

router.get("/", validate(ListAuditEventsQuerySchema, "query"), listAuditEvents);

export default router;