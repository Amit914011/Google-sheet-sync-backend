import { Router } from "express";
import { ingestRow } from "../../controllers/ingestion.controller";

const router = Router();
router.post("/rows", ingestRow);

export default router;
