import express from "express";
import * as riderIncentiveController from "../../controller/rider/riderIncentive.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import { isRider } from "../../middleware/checkRole.middleware.js";

const router = express.Router();

router.use(authenticate, isRider);

router.get("/", riderIncentiveController.getMyIncentives);

export default router;
