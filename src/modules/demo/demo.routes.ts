import { Router } from 'express';
import { authenticate, AuthRequest } from '../../middleware/auth';
import { ForbiddenError } from '../../shared/errors';
import { demoService } from './demo.service';

const router = Router();

router.post('/session', async (_req, res, next) => {
  try {
    res.status(201).json(await demoService.createSession());
  } catch (error) {
    next(error);
  }
});

router.post('/race', authenticate, async (req: AuthRequest, res, next) => {
  try {
    if (req.user!.role !== 'customer' || !/^demo-\d+-/.test(req.user!.userId)) {
      throw new ForbiddenError('Only demo customers can run this');
    }
    res.json(await demoService.runRace(req.user!.userId));
  } catch (error) {
    next(error);
  }
});

export default router;
