import { useState } from 'react';
import { imageUrl, cardById } from '@inklink/card-data';

interface Props {
  cardId: string;
  onClick?: () => void;
  label?: string;
  className?: string;
}

/** Small card image button used in the alternates strip and history rail. */
export function CardThumb({ cardId, onClick, label, className }: Props) {
  const card = cardById(cardId);
  const url = imageUrl(cardId);
  const [error, setError] = useState(false);
  return (
    <button
      onClick={onClick}
      title={card?.name}
      className={`group relative shrink-0 overflow-hidden rounded-lg ring-1 ring-ink-700/60 transition hover:ring-ink-500 ${className ?? ''}`}
    >
      {url && !error ? (
        <img
          src={url}
          alt={card?.name ?? cardId}
          loading="lazy"
          onError={() => setError(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="grid h-full w-full place-items-center bg-ink-800 p-1 text-center text-[10px] text-ink-300/60">
          {card?.name ?? cardId}
        </div>
      )}
      {label && (
        <span className="absolute inset-x-0 bottom-0 bg-ink-950/80 px-1 py-0.5 text-center text-[10px] text-ink-300/80">
          {label}
        </span>
      )}
    </button>
  );
}
