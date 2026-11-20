import { BrandMark } from './Brand';

export function Splash({ label = 'Собираем пул моделей' }: { label?: string }) {
  return (
    <div className="splash">
      <div className="splash-orbit">
        <BrandMark size={58} />
      </div>
      <p>{label}<span className="loading-dots">...</span></p>
    </div>
  );
}
