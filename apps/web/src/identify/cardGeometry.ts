// Card geometry shared by the main thread (crop fallback) and the OpenCV worker.

/** Lorcana card is 63x88mm -> portrait aspect ~0.716 (w/h). */
export const CARD_ASPECT = 63 / 88;

// Most cards are portrait; the flatten warps the detected quad to FLAT_W x FLAT_H. Location cards
// are landscape, so they get a separate LAND_W x LAND_H flatten + descriptor set — stretching a
// landscape card into the portrait frame (or vice versa) destroys ORB feature correspondence, so
// each orientation is matched in its own frame. (pHash is unaffected: toGray32 squishes to 32x32.)
export const FLAT_W = 350;
export const FLAT_H = 489;
export const LAND_W = 489;
export const LAND_H = 350;
