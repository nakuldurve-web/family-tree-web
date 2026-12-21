/** A Material Symbols (Rounded) icon as inline SVG: decorative, coloured by `currentColor`. */
import { ICONS, type IconName } from './icons';

export type { IconName };

export function Icon({ name, size = 24, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className ? `icon ${className}` : 'icon'} width={size} height={size} viewBox="0 -960 960 960" aria-hidden="true" focusable="false">
      <path d={ICONS[name]} />
    </svg>
  );
}
