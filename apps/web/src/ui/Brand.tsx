/**
 * The brand mark: a tree whose branches end in people and whose roots spread below, drawn
 * in the theme's colours (classes in styles.css), so it follows the seed and dark mode.
 */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg className={`brand-mark${className ? ` ${className}` : ''}`} width={size} height={size} viewBox="0 0 96 96" aria-hidden="true" focusable="false">
      <circle className="bm-leaf-a" cx="48" cy="35" r="25" />
      <circle className="bm-leaf-b" cx="27" cy="47" r="16" />
      <circle className="bm-leaf-c" cx="69" cy="47" r="16" />
      <path className="bm-wood" d="M48 80V50M48 58 35 40M48 54l13-17M48 50V32" />
      <path className="bm-root" d="M48 77c0 6-8 8-16 11M48 77c0 6 8 8 16 11M48 78v10" />
      <circle className="bm-person" cx="35" cy="38" r="6" />
      <circle className="bm-person" cx="61" cy="35" r="6" />
      <circle className="bm-person" cx="48" cy="26" r="6" />
      <circle className="bm-seed" cx="32" cy="88" r="4" />
      <circle className="bm-seed" cx="64" cy="88" r="4" />
      <circle className="bm-seed" cx="48" cy="89" r="4" />
    </svg>
  );
}

/** The welcome illustration: the brand mark on a soft ground, with a few floating leaves. */
export function WelcomeArt({ className }: { className?: string }) {
  return (
    <svg className={`welcome-art${className ? ` ${className}` : ''}`} viewBox="0 0 240 150" aria-hidden="true" focusable="false">
      <ellipse className="wa-ground" cx="120" cy="134" rx="104" ry="14" />
      <circle className="wa-sun" cx="196" cy="34" r="16" />
      <path className="wa-leaf" d="M28 58c8-10 22-10 28-2-8 10-22 10-28 2Z" />
      <path className="wa-leaf wa-leaf-2" d="M186 92c6-9 18-10 24-3-6 9-18 10-24 3Z" />
      <g transform="translate(66 18) scale(1.15)">
        <circle className="bm-leaf-a" cx="48" cy="35" r="25" />
        <circle className="bm-leaf-b" cx="27" cy="47" r="16" />
        <circle className="bm-leaf-c" cx="69" cy="47" r="16" />
        <path className="bm-wood" d="M48 80V50M48 58 35 40M48 54l13-17M48 50V32" />
        <path className="bm-root" d="M48 77c0 6-8 8-16 11M48 77c0 6 8 8 16 11M48 78v10" />
        <circle className="bm-person" cx="35" cy="38" r="6" />
        <circle className="bm-person" cx="61" cy="35" r="6" />
        <circle className="bm-person" cx="48" cy="26" r="6" />
        <circle className="bm-seed" cx="32" cy="88" r="4" />
        <circle className="bm-seed" cx="64" cy="88" r="4" />
        <circle className="bm-seed" cx="48" cy="89" r="4" />
      </g>
    </svg>
  );
}
