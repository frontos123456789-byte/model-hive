import { Link } from 'react-router-dom';

export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="brand-mark">
      <path d="M12 2.2 20.8 7.3v9.4L12 21.8 3.2 16.7V7.3Z" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function Brand({ compact = false, to = '/chat' }: { compact?: boolean; to?: string }) {
  return (
    <Link to={to} className={`brand ${compact ? 'brand--compact' : ''}`} aria-label="ModelHive">
      <BrandMark />
      {!compact && (
        <span className="brand-copy">
          <span className="brand-name">ModelHive</span>
        </span>
      )}
    </Link>
  );
}
