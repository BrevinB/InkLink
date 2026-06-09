import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Landing } from './rooms/Landing.js';

// RoomView pulls in livekit-client, the card catalog, and (lazily) OpenCV/Tesseract — keep it out
// of the landing bundle.
const RoomView = lazy(() => import('./rooms/RoomView.js').then((m) => ({ default: m.RoomView })));

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route
          path="/room/:roomId"
          element={
            <Suspense
              fallback={<div className="grid h-full place-items-center text-ink-300/50">Loading…</div>}
            >
              <RoomView />
            </Suspense>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
