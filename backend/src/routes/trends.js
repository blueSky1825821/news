import { Router } from 'express';
import { getTrendComments, getTrends } from '../services/trends.js';

const router = Router();

router.get('/:board/comments', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.sendJson(0, 'success', await getTrendComments(req.params.board, req.query.url));
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.sendJson(0, 'success', await getTrends({ refresh: req.query.refresh === '1' }));
  } catch (err) {
    next(err);
  }
});

export default router;
