// Card geometry shared by the main thread (crop fallback) and the OpenCV worker.

/** Lorcana card is 63x88mm -> portrait aspect ~0.716 (w/h). */
export const CARD_ASPECT = 63 / 88;
export const FLAT_W = 350;
export const FLAT_H = Math.round(FLAT_W / CARD_ASPECT); // ~489
