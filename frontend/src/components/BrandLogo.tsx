import React from 'react';

interface BrandLogoProps {
  size?: number;
  showWordmark?: boolean;
  subtitle?: string;
  className?: string;
}

/**
 * Ultra-HD Vector Emblem & Wordmark for MASTERBRAIN IDE.
 * Designed on a precision 64x64 geometric grid so 16px, 20px, 32px, 64px, and Retina 2x/3x
 * scales render razor-sharp with zero sub-pixel blur.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 20,
  showWordmark = false,
  subtitle,
  className = '',
}) => {
  const uid = React.useId().replace(/:/g, '');
  return (
    <span
      className={`masterbrain-brand ${className}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: size >= 36 ? 12 : 7,
        userSelect: 'none',
        flexShrink: 0,
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        style={{
          display: 'block',
          flexShrink: 0,
          filter: size >= 32 ? 'drop-shadow(0 6px 16px rgba(56, 189, 248, 0.24))' : 'none',
        }}
        aria-label="MASTERBRAIN Logo"
      >
        <defs>
          <linearGradient id={`mb-bg-${uid}`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#131C38" />
            <stop offset="52%" stopColor="#0C1224" />
            <stop offset="100%" stopColor="#070B16" />
          </linearGradient>
          <linearGradient id={`mb-rim-${uid}`} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#67E8F9" stopOpacity="0.65" />
            <stop offset="50%" stopColor="#6366F1" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#A855F7" stopOpacity="0.55" />
          </linearGradient>
          <linearGradient id={`mb-left-${uid}`} x1="14" y1="16" x2="34" y2="50" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#67E8F9" />
            <stop offset="55%" stopColor="#38BDF8" />
            <stop offset="100%" stopColor="#3B82F6" />
          </linearGradient>
          <linearGradient id={`mb-right-${uid}`} x1="50" y1="16" x2="30" y2="50" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#C084FC" />
            <stop offset="50%" stopColor="#818CF8" />
            <stop offset="100%" stopColor="#4F8CFF" />
          </linearGradient>
          <linearGradient id={`mb-core-${uid}`} x1="32" y1="11" x2="32" y2="44" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#ECFEFF" />
            <stop offset="45%" stopColor="#67E8F9" />
            <stop offset="100%" stopColor="#60A5FA" />
          </linearGradient>
        </defs>

        {/* Precision Rounded Squircle Base */}
        <rect x="3" y="3" width="58" height="58" rx="15" fill={`url(#mb-bg-${uid})`} />
        <rect
          x="3.75"
          y="3.75"
          width="56.5"
          height="56.5"
          rx="14.25"
          stroke={`url(#mb-rim-${uid})`}
          strokeWidth="1.5"
        />

        {/* Subtle Inner Neural Grid Halo */}
        <circle cx="32" cy="31" r="20" stroke="#38BDF8" strokeOpacity="0.1" strokeWidth="1" />

        {/* Left Crystalline Wing of M */}
        <path
          d="M14 48V18.5C14 16.9 15.85 16.05 17.08 17.08L32 30.5L27.6 35.1L20.5 28.6V48C20.5 49.1 19.6 50 18.5 50H16C14.9 50 14 49.1 14 48Z"
          fill={`url(#mb-left-${uid})`}
        />

        {/* Right Crystalline Wing of M */}
        <path
          d="M50 48V18.5C50 16.9 48.15 16.05 46.92 17.08L32 30.5L36.4 35.1L43.5 28.6V48C43.5 49.1 44.4 50 45.5 50H48C49.1 50 50 49.1 50 48Z"
          fill={`url(#mb-right-${uid})`}
        />

        {/* Center Neural Nexus V-Bridge & Crown Diamond */}
        <path
          d="M23.2 22.6L32 31.2L40.8 22.6L43.5 26.2L33.45 36.1C32.65 36.88 31.35 36.88 30.55 36.1L20.5 26.2L23.2 22.6Z"
          fill={`url(#mb-core-${uid})`}
        />
        <path
          d="M32 11.5L36.6 16.1L32 20.7L27.4 16.1L32 11.5Z"
          fill={`url(#mb-core-${uid})`}
        />

        {/* Code Prompt Accent Bar */}
        <rect x="26" y="45.5" width="12" height="3.5" rx="1.75" fill="#67E8F9" fillOpacity="0.92" />
      </svg>

      {showWordmark && (
        <span style={{ display: 'inline-flex', flexDirection: 'column', lineHeight: 1.08 }}>
          <span
            style={{
              fontWeight: 800,
              fontSize: size >= 40 ? 22 : size >= 26 ? 15 : 11.5,
              letterSpacing: '0.07em',
              background: 'linear-gradient(92deg, #F8FAFC 0%, #93C5FD 55%, #C4B5FD 100%)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
            }}
          >
            MASTERBRAIN
          </span>
          {subtitle && (
            <span
              style={{
                fontSize: size >= 40 ? 11.5 : 9.5,
                color: 'var(--text-muted)',
                letterSpacing: '0.02em',
                marginTop: 2,
                fontWeight: 500,
              }}
            >
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
};

export default BrandLogo;
