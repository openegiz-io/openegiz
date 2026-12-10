import Router from 'express-promise-router';
import { digitalThreadController } from '../controllers/digitalThread.controller';

export const router = Router();

router.post('/links', digitalThreadController.createLink);
router.get('/links', digitalThreadController.listLinks);
router.get('/lineage/:twinId', digitalThreadController.getLineage);
router.post('/validate', digitalThreadController.validateLinks);
router.get('/events', digitalThreadController.listEvents);
