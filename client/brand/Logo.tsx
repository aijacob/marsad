import { LOGO_ARABIC, LOGO_LATIN, LOGO_VIEWBOX } from './logo';

/** The Marsad lockup, coloured by CSS (.logo-latin, .logo-arabic). */
export function Logo({ className, title = 'Marsad, مرصد' }: { className?: string; title?: string }) {
  return (
    <svg className={`logo ${className ?? ''}`} viewBox={LOGO_VIEWBOX} role="img" aria-label={title} focusable="false">
      <path className="logo-latin" fillRule="evenodd" d={LOGO_LATIN} />
      <path className="logo-arabic" fillRule="evenodd" d={LOGO_ARABIC} />
    </svg>
  );
}
