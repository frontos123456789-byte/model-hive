import { useId } from 'react';
import { Link } from 'react-router-dom';

export function BrandMark({ size = 34 }: { size?: number }) {
  const raw = useId().replace(/:/g, '');
  const gradientId = `hive-${raw}`;
  return (
    <svg width={size} height={size} viewBox="0 0 40 44" aria-hidden="true" className="brand-mark">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--accent-2)" />
          <stop offset="1" stopColor="var(--accent)" />
        </linearGradient>
      </defs>
      <path d="M20 2.2 36 11.2v17.6L20 37.8 4 28.8V11.2Z" fill="color-mix(in srgb, var(--accent) 16%, transparent)" stroke="var(--accent-line)" strokeWidth="1.2" />
      <path d="M20 9.2 29.2 14.4v10.4L20 30 10.8 24.8V14.4Z" fill={`url(#${gradientId})`} />
      <path d="M20 15.2 24.6 17.8v5.2L20 25.6l-4.6-2.6v-5.2Z" fill="var(--accent-ink)" opacity=".9" />
    </svg>
  );
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link to="/chat" className={`brand ${compact ? 'brand--compact' : ''}`} aria-label="ModelHive">
      <BrandMark />
      {!compact && (
        <span className="brand-copy">
          <span className="brand-name">Model<span>Hive</span></span>
          <span className="brand-tag">модели в одном улье</span>
        </span>
      )}
    </Link>
  );
}
