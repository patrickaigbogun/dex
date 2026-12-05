import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

const baseProps: IconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
};

export function DexConceptsIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <circle cx="17" cy="17" r="3.5" />
    </svg>
  );
}

export function DexCliIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M7.5 9.5 10.5 12l-3 2.5" />
      <path d="M12.5 14.5h4" />
    </svg>
  );
}

export function DexRoutingIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <circle cx="6" cy="6" r="2.25" />
      <circle cx="18" cy="6" r="2.25" />
      <circle cx="18" cy="18" r="2.25" />
      <path d="M8.25 6H15.75" />
      <path d="M6 8.25V14a4 4 0 0 0 4 4h5.75" />
    </svg>
  );
}

export function DexServerIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <rect x="3.5" y="4" width="17" height="6.5" rx="2" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="2" />
      <circle cx="7.5" cy="7.25" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="7.5" cy="16.75" r="0.8" fill="currentColor" stroke="none" />
      <path d="M11.5 7.25h5" />
      <path d="M11.5 16.75h5" />
    </svg>
  );
}

export function DexClientIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <path d="M4.5 8.5 12 4l7.5 4.5v7L12 20l-7.5-4.5v-7Z" />
      <path d="M12 12 4.5 8.5" />
      <path d="M12 12l7.5-3.5" />
      <path d="M12 12v8" />
    </svg>
  );
}

export function DexValidationIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <path d="M12 3.5 19 6.5v5.2c0 4.2-2.9 7.6-7 8.8-4.1-1.2-7-4.6-7-8.8V6.5L12 3.5Z" />
      <path d="m9 12 2.1 2.1L15.5 9.7" />
    </svg>
  );
}

export function DexDatabaseIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <ellipse cx="12" cy="6.25" rx="7.5" ry="2.75" />
      <path d="M4.5 6.25v11.5c0 1.52 3.36 2.75 7.5 2.75s7.5-1.23 7.5-2.75V6.25" />
      <path d="M4.5 12c0 1.52 3.36 2.75 7.5 2.75s7.5-1.23 7.5-2.75" />
    </svg>
  );
}

export function DexAuthIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
      <path d="M8.5 10.5V7.75a3.5 3.5 0 0 1 7 0v2.75" />
      <circle cx="12" cy="15.25" r="1.25" />
    </svg>
  );
}

export function DexStorageIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9.5Z" />
      <path d="M8.5 14h7" />
    </svg>
  );
}

export function DexMailIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2" />
      <path d="m4.5 7 7.5 5.5L19.5 7" />
    </svg>
  );
}

export function DexCacheIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <path d="M13 3.5 5.5 13h6l-0.5 7.5L18.5 11h-6L13 3.5Z" />
    </svg>
  );
}

export function DexQueueIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <rect x="3.5" y="5" width="17" height="4" rx="1.25" />
      <rect x="3.5" y="10.5" width="13" height="4" rx="1.25" />
      <rect x="3.5" y="16" width="9" height="4" rx="1.25" />
    </svg>
  );
}

export function DexLoggingIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <rect x="4" y="3.5" width="16" height="17" rx="2" />
      <path d="M8 8h8" />
      <path d="M8 12h8" />
      <path d="M8 16h5" />
    </svg>
  );
}

export function DexDevIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <path d="M4.5 12a7.5 7.5 0 0 1 13.1-5" />
      <path d="M17.6 4.5v2.6H15" />
      <path d="M19.5 12a7.5 7.5 0 0 1-13.1 5" />
      <path d="M6.4 19.5v-2.6H9" />
    </svg>
  );
}

export function DexDeployIcon(props: IconProps) {
  return (
    <svg {...baseProps} {...props}>
      <path d="M12 4v11" />
      <path d="m8 8 4-4 4 4" />
      <path d="M4.5 15.5v2.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2.5" />
    </svg>
  );
}
