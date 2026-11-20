import { Link } from 'react-router-dom';

export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 44" aria-hidden="true" className="brand-mark">
      <defs>
        <linearGradient id="hive-a" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--accent)" />
          <stop offset="1" stopColor="var(--accent-2)" />
        </linearGradient>
      </defs>
      <path d="M20 2.5 35.5 11v18L20 37.5 4.5 29V11Z" fill="none" stroke="var(--border-strong)" strokeWidth="1.3" />
      <path d="M20 10 28.5 14.7v9.6L20 29l-8.5-4.7v-9.6Z" fill="url(#hive-a)" opacity=".96" />
      <path d="m13.2 14.8 6.8-3.8 6.8 3.8" fill="none" stroke="var(--bg)" strokeOpacity=".45" strokeWidth="1.2" />
      <circle cx="20" cy="20.2" r="2.3" fill="var(--bg)" />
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
          <span className="brand-tag">free models, orchestrated</span>
        </span>
      )}
    </Link>
  );
}
