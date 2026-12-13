import React from 'react';

interface BrandLogoProps {
  size?: number;
  showWordmark?: boolean;
  subtitle?: string;
  className?: string;
}

/**
 * Ultra-HD Cyber-Minimalist Vector Emblem & Wordmark for MASTERBRAIN IDE.
 * Precision 64x64 geometric grid with Cyber-Cyan & Ice-Titanium dual-wing geometry.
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
          filter: size >= 32 ? 'drop-shadow(0 0 18px rgba(0, 229, 255, 0.24))' : 'none',
        }}
        aria-label="MASTERBRAIN Logo"
      >
        <defs>
          <linearGradient id={`mb-bg-${uid}`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0E1726" />
            <stop offset="52%" stopColor="#080D16" />
            <stop offset="100%" stopColor="#04070C" />
          </linearGradient>
          <linearGradient id={`mb-rim-${uid}`} x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#5CE8FF" stopOpacity="0.82" />
            <stop offset="50%" stopColor="#0EA5E9" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#19F0A0" stopOpacity="0.58" />
          </linearGradient>
          <linearGradient id={`mb-left-${uid}`} x1="14" y1="16" x2="34" y2="50" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#7CF3FF" />
            <stop offset="55%" stopColor="#00D2EE" />
            <stop offset="100%" stopColor="#0284C7" />
          </linearGradient>
          <linearGradient id={`mb-right-${uid}`} x1="50" y1="16" x2="30" y2="50" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#E2F2FF" />
            <stop offset="50%" stopColor="#38BDF8" />
            <stop offset="100%" stopColor="#0369A1" />
          </linearGradient>
          <linearGradient id={`mb-core-${uid}`} x1="32" y1="11" x2="32" y2="44" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="48%" stopColor="#7CF3FF" />
            <stop offset="100%" stopColor="#00D2EE" />
          </linearGradient>
        </defs>

        {/* Precision Carbon-Obsidian Squircle Base */}
        <rect x="3" y="3" width="58" height="58" rx="14" fill={`url(#mb-bg-${uid})`} />
        <rect
          x="3.75"
          y="3.75"
          width="56.5"
          height="56.5"
          rx="13.25"
          stroke={`url(#mb-rim-${uid})`}
          strokeWidth="1.5"
        />

        {/* Minimalist HUD Reticle Ring */}
        <circle cx="32" cy="31" r="20" stroke="#00E5FF" strokeOpacity="0.14" strokeWidth="1" strokeDasharray="4 3" />

        {/* Left Cyber-Cyan Wing of M */}
        <path
          d="M14 48V18.5C14 16.9 15.85 16.05 17.08 17.08L32 30.5L27.6 35.1L20.5 28.6V48C20.5 49.1 19.6 50 18.5 50H16C14.9 50 14 49.1 14 48Z"
          fill={`url(#mb-left-${uid})`}
        />

        {/* Right Ice-Titanium Wing of M */}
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
          fill="#19F0A0"
        />

        {/* Precision Terminal Pulse Bar */}
        <rect x="25.5" y="45.5" width="13" height="3.2" rx="1.6" fill="#5CE8FF" />
      </svg>

      {showWordmark && (
        <span style={{ display: 'inline-flex', flexDirection: 'column', lineHeight: 1.08 }}>
          <span
            style={{
              fontWeight: 800,
              fontSize: size >= 40 ? 22 : size >= 26 ? 15 : 11.5,
              letterSpacing: '0.11em',
              color: 'var(--text-primary)',
            }}
          >
            MASTERBRAIN
          </span>
          {subtitle && (
            <span
              style={{
                fontSize: size >= 40 ? 11 : 9.5,
                color: 'var(--text-muted)',
                letterSpacing: '0.04em',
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
