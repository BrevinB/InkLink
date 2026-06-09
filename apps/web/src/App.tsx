import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Landing } from './rooms/Landing.js';
import { RoomView } from './rooms/RoomView.js';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/room/:roomId" element={<RoomView />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
