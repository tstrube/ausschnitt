import { Router, Request, Response } from 'express';
import * as db from '../db';
import { SelectorFingerprint } from '../types';

export const router = Router();

function subscribedComic(req: Request, res: Response) {
    const comicId = Number(req.params.id);
    const comic = isNaN(comicId) || !db.isUserSubscribed(req.user!.id, comicId) ? null : db.getComic(comicId);
    if (!comic) res.status(404).send('Comic not found');
    return comic;
}

function readingDirection(raw: unknown) {
    return raw === 'rtl' ? 'rtl' : 'ltr';
}

// A comic being added (routes/add.ts): only its address, name and panel
// order so far - it's stored by the POST below, once every element is
// selected.
router.get('/', (req: Request, res: Response) => {
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    if (!/^https?:\/\//i.test(url) || !title) {
        res.redirect('/add');
        return;
    }
    res.render('select', { comic: { id: null, url, title, reading_direction: readingDirection(req.query.reading_direction) } });
});

router.post('/', (req: Request, res: Response) => {
    const { url, title, selectors } = req.body ?? {};
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || typeof title !== 'string' || !title.trim()
        || !selectors || typeof selectors !== 'object' || !selectors.selector_image) {
        res.status(400).json({ success: false });
        return;
    }
    const comicId = db.addComic(url, title.trim(), readingDirection(req.body.reading_direction), req.user!.id,
        selectors as Record<string, SelectorFingerprint>);
    res.json({ success: true, comicId });
});

router.get('/:id', (req: Request, res: Response) => {
    const comic = subscribedComic(req, res);
    if (comic) res.render('select', { comic });
});

router.post('/:id', (req: Request, res: Response) => {
    const comic = subscribedComic(req, res);
    if (!comic) return;
    db.updateComicSelectors(comic.id, req.body);
    res.json({ success: true, comicId: comic.id });
});
