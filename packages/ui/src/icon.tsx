import type { SVGProps } from 'react';
const paths = {
  box: 'm3 7 9-5 9 5v10l-9 5-9-5Zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5',
  archive: 'M21 8v13H3V8M1 3h22v5H1zM10 12h4',
  receipt: 'M5 3h14v18l-3-2-4 2-4-2-3 2Zm4 5h6m-6 4h6',
  issue: 'M4 4h10v4M4 4v16h10v-4m-4-4h12m-4-4 4 4-4 4',
  home: 'm3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  card: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM4 13h16M7.5 17h9',
  list: 'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01',
  user: 'M20 21v-2a6 6 0 0 0-6-6h-4a6 6 0 0 0-6 6v2M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  settings: 'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  search: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  moon: 'M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10',
  monitor: 'M3 3h18v14H3zM8 21h8m-4-4v4',
  chevron: 'm9 5 7 7-7 7',
  collapse: 'm11 6-6 6 6 6m8-12-6 6 6 6',
  panelCollapse: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM9 3v18m7-12-3 3 3 3',
  panelExpand: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM9 3v18m4-12 3 3-3 3',
  menu: 'M4 6h16M4 12h16M4 18h16',
  x: 'm6 6 12 12M6 18 18 6',
  check: 'm5 12 4 4L19 6',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  clock: 'M12 7v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  plus: 'M12 4v16M4 12h16',
  minus: 'M4 12h16',
  rotate: 'M20 12a8 8 0 1 1-2.34-5.66L20 8.7M20 3.5v5.2h-5.2',
  move: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  shrink: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7',
  print: 'M7 9V3h10v6M7 17H4v-8h16v8h-3M7 14h10v7H7z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 21h16',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',
  external: 'M14 4h6v6m0-6-9 9m7 1v6H4V6h6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  swap: 'M7 4 3 8l4 4M3 8h14m0 12 4-4-4-4m4 4H7',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  calendar: 'M4 5h16v16H4zM8 2v6m8-6v6M4 11h16',
  filter: 'M3 4h18l-7 8v7l-4 2v-9Z',
  drawing:
    'M10 15v-3M14 15v-3M18 15v-3M2 8V4M22 6H2M22 8V4M6 15v-3M4 12h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z',
  bagFilter:
    'M14 10h2M15 22v-8M15 2v4M2 10h2M20 10h2M3 19h18M3 22v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6M3 2v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V2M8 10h2M9 22v-8M9 2v4',
  handTruck:
    'm15.614 7.108-2.115-4.53a1 1 0 0 0-1.329-.484l-2.3 1.073a1 1 0 0 0-.484 1.33l4.783 10.247a1 1 0 0 0 1.329.483l5.925-2.765a1 1 0 0 0 .483-1.329l-2.245-4.81a1 1 0 0 0-1.329-.484l-6.831 3.188M2 3.268a2 2 0 0 1 2.812.886l7 15a2 2 0 0 0 2.659.967L20 17.54M12 20a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  drawingRequest: 'M6 3h8l4 4v14H6Zm8 0v4h4M12 11v6M9 14h6',
  air: 'M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7',
  rca: 'M3 12h14m0 0 4-4m-4 4 4 4M7 6l4 6-4 6m6-12 4 6-4 6',
  cost: 'M12 3H5a2 2 0 0 0-2 2v7l9 9 9-9-9-9ZM8 8h.01',
  info: 'M12 11v6m0-10v1M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  logout: 'M10 17v4H3V3h7v4m4 1 4 4-4 4m-6-4h13',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  eyeOff:
    'M3 3l18 18M10.6 5.1Q11.3 5 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6C3.8 8.4 2 12 2 12s4 7 10 7q2.9 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  trash: 'M3 6h18m-2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m-6 5v6m4-6v6',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  bolt: 'M13 2 3 14h9l-1 8 10-12h-9Z',
  database:
    'M12 3c4.97 0 9 1.34 9 3s-4.03 3-9 3-9-1.34-9-3 4.03-3 9-3Zm9 9c0 1.66-4.03 3-9 3s-9-1.34-9-3m18-6v12c0 1.66-4.03 3-9 3s-9-1.34-9-3V6',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z',
  warning:
    'M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z',
} as const;
export type IconName = keyof typeof paths;
export function Icon({ name, ...props }: { name: IconName } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d={paths[name]} />
    </svg>
  );
}
